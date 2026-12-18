import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { instructions } from './agent.mjs';
import { claudeRuntime } from './runtimes/claude-code.mjs';
import { codexRuntime } from './runtimes/codex.mjs';
import { prepareCodexTurn, probeHandoffLauncher } from './runtimes/codex-handoff.mjs';
import { createTools } from './tools.mjs';
import { textReadTool } from './read-policy.mjs';
import { createApprovalLifetime } from './project-runtime.mjs';

// Host authorization budget, starting at the first authenticated export tool.
// The pinned launcher's watchdog is independent process cleanup, not the
// source of this deadline. A candidate must verify that contract separately;
// a watchdog that can cut off earlier is not synchronized by this budget.
const isolatedApprovalTimeoutMs = 30_000;

export function openCliWorkspace({ binding, project, profile, getServer, toolOptions, requestRead, onText, isolatedCodex, codexAllowed }) {
  const { id, diskAccess, executable, envPath, isolatedProfileId } = binding;
  if ((id !== 'claude-code' && (id !== 'codex' || codexAllowed !== true)) ||
      (isolatedCodex && (id !== 'codex' || executable !== isolatedCodex.executable || !isolatedProfileId)) ||
      (isolatedProfileId && !isolatedCodex)) throw new Error('本机 Codex Runtime 不可用。');
  const runtime = (id === 'claude-code' ? claudeRuntime : codexRuntime)({ executable });
  const mediated = id === 'claude-code' && diskAccess === 'ask';
  let resumeSessionId;
  let cancelActive;
  let closed = false;
  return {
    async prompt(prompt, selection, handoff) {
      let temp;
      let mcp;
      let active;
      let acceptsTools = false;
      const lifetime = new AbortController();
      const approval = isolatedCodex ? createApprovalLifetime({ timeoutMs: isolatedApprovalTimeoutMs,
        onStop(cancelRuntime) {
          acceptsTools = false;
          mcp?.close();
          if (cancelRuntime) active?.cancel();
        },
      }) : undefined;
      const signal = approval ? approval.signal : lifetime.signal;
      if (approval) cancelActive = () => approval.stop();
      const work = new Set();
      const scopedTools = { ...toolOptions, exportDashboard: toolOptions.exportDashboard && (() => {
        approval?.start();
        return toolOptions.exportDashboard(signal, approval?.check, Boolean(approval), approval && (() => approval.stop()));
      }) };
      const tools = createTools(scopedTools);
      if (mediated) tools.tools.push(textReadTool({ cwd: project.folder ?? profile, policy: 'ask', ask: summary => requestRead(summary, signal) }));
      let handoffTurn;
      try {
        if (handoff && !isolatedCodex) throw new Error('交接需要已验证的隔离 Runtime。');
        temp = await mkdtemp(join(profile, 'cli-turn-'));
        const server = await getServer();
        // Keep the pin and identity check immediately before isolated session
        // registration and spawn, after the asynchronous temp/server setup.
        if (isolatedCodex) {
          if (closed || (await probeHandoffLauncher(isolatedCodex, { signal }))?.profileId !== isolatedProfileId) {
            throw new Error('隔离 Codex 身份不可用。');
          }
          handoffTurn = prepareCodexTurn({ handoff, toolOptions: scopedTools, current: () => !closed && acceptsTools });
        }
        const toolset = handoffTurn?.toolset ?? tools;
        signal.throwIfAborted();
        mcp = server.addSession({ ...toolset, tools: toolset.tools.map(tool => ({ ...tool, async execute(args) {
          if (closed || !acceptsTools) throw new Error('这条请求已结束。');
          const task = Promise.resolve().then(() => {
            approval?.check();
            signal.throwIfAborted();
            return tool.execute(args);
          });
          work.add(task);
          try { return await task; } finally { work.delete(task); }
        } })) }, approval ? { onDisconnect: () => approval.stop() } : undefined);
        let mcpConfigPath;
        if (id === 'claude-code') {
          mcpConfigPath = join(temp, 'mcp.json');
          await writeFile(mcpConfigPath, JSON.stringify({ mcpServers: { scenix: { type: 'http', url: mcp.url, headers: mcp.headers } } }), { mode: 0o600, flag: 'wx' });
        }
        if (closed) throw new Error();
        signal.throwIfAborted();
        let streamed = false;
        acceptsTools = true;
        active = runtime.execute({
          prompt: handoffTurn ? handoffTurn.prompt(prompt) : prompt,
          cwd: id === 'claude-code' && project.folder ? project.folder : temp,
          // Native Read/Glob/Grep may be allowed within the CLI working directory.
          // On ask, only expose Scenix's mediated read tool, never native reads.
          mcp, mcpConfigPath, envPath, diskAccess: mediated ? 'deny' : diskAccess, systemPrompt: instructions,
          toolNames: tools.tools.map(tool => tool.name),
          model: selection.model === 'default' ? undefined : selection.model,
          effort: selection.effort === 'default' ? undefined : selection.effort,
          resumeSessionId: handoffTurn ? undefined : resumeSessionId,
          handoffOnly: Boolean(handoffTurn), isolatedProfileId,
          onText: text => { if (!closed && !signal.aborted) { streamed = true; onText(text); } },
        });
        if (!approval) cancelActive = () => active.cancel();
        const output = await active.result;
        approval?.check();
        const summary = handoffTurn?.finish();
        if (!handoffTurn) resumeSessionId = output.sessionId;
        if (!closed && !streamed && output.text) onText(output.text);
        if (!closed) return summary;
      } catch {
        // CLI stdout/stderr can include auth or MCP details; never send raw failures to the UI.
        throw new Error('本机 Runtime 未完成请求。请检查登录、网络或工具权限后重试。');
      } finally {
        acceptsTools = false;
        cancelActive = undefined;
        // An accepted write settles through its waiting tool; no rollback.
        if (approval) approval.stop(false);
        else {
          mcp?.close();
          lifetime.abort(new Error('所属请求已结束。'));
        }
        await Promise.allSettled(work);
        (handoffTurn?.toolset ?? tools).endTurn();
        if (temp) await rm(temp, { recursive: true, force: true }).catch(() => {});
      }
    },
    revoke() { if (isolatedCodex) cancelActive?.(); },
    dispose() { closed = true; cancelActive?.(); },
  };
}
