import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { instructions } from './agent.mjs';
import { claudeRuntime } from './runtimes/claude-code.mjs';
import { codexRuntime } from './runtimes/codex.mjs';
import { createTools } from './tools.mjs';
import { textReadTool } from './read-policy.mjs';

export function openCliWorkspace({ binding, project, profile, getServer, toolOptions, requestRead, onText }) {
  const { id, diskAccess, executable, envPath } = binding;
  const runtime = (id === 'claude-code' ? claudeRuntime : codexRuntime)({ executable });
  const tools = createTools(toolOptions);
  const mediated = id === 'claude-code' && diskAccess === 'ask';
  if (mediated) tools.tools.push(textReadTool({ cwd: project.folder ?? profile, policy: 'ask', ask: requestRead }));
  let resumeSessionId;
  let active;
  let closed = false;
  return {
    async prompt(prompt, selection) {
      let temp;
      let mcp;
      try {
        temp = await mkdtemp(join(profile, 'cli-turn-'));
        mcp = (await getServer()).addSession(tools);
        let mcpConfigPath;
        if (id === 'claude-code') {
          mcpConfigPath = join(temp, 'mcp.json');
          await writeFile(mcpConfigPath, JSON.stringify({ mcpServers: { scenix: { type: 'http', url: mcp.url, headers: mcp.headers } } }), { mode: 0o600, flag: 'wx' });
        }
        if (closed) throw new Error();
        let streamed = false;
        active = runtime.execute({
          prompt, cwd: id === 'claude-code' && project.folder ? project.folder : temp,
          // Native Read/Glob/Grep may be allowed within the CLI working directory.
          // On ask, only expose Scenix's mediated read tool, never native reads.
          mcp, mcpConfigPath, envPath, diskAccess: mediated ? 'deny' : diskAccess, systemPrompt: instructions,
          toolNames: tools.tools.map(tool => tool.name),
          model: selection.model === 'default' ? undefined : selection.model,
          effort: selection.effort === 'default' ? undefined : selection.effort,
          resumeSessionId,
          onText: text => { streamed = true; onText(text); },
        });
        const output = await active.result;
        resumeSessionId = output.sessionId;
        if (!streamed && output.text) onText(output.text);
      } catch {
        // CLI stdout/stderr can include auth or MCP details; never send raw failures to the UI.
        throw new Error('本机 Runtime 未完成请求。请检查登录、网络或工具权限后重试。');
      } finally {
        active = undefined;
        mcp?.close();
        tools.endTurn();
        if (temp) await rm(temp, { recursive: true, force: true }).catch(() => {});
      }
    },
    dispose() { closed = true; active?.cancel(); },
  };
}
