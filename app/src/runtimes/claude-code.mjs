import { runJsonLines } from './process.mjs';

export { TurnCancelled } from './process.mjs';

const readTools = ['Read', 'Glob', 'Grep'];

// 只放行 Scenix 自己的工具，不读用户本机的 MCP 和 settings。内置工具按磁盘访问策略：
// deny 全关；allow 只开 Read、Glob、Grep；底层 ask 可转发 CLI 发出的权限请求。
// 桌面工作台的「询问」使用 deny + Scenix 中介读取，避免 CLI 跳过项目内读取审批。
export function buildClaudeArgs({ mcp, systemPrompt, toolNames, model, effort, resumeSessionId, diskAccess = 'deny', mcpConfigPath }) {
  const builtin = diskAccess === 'deny' ? [] : readTools;
  const preApproved = [...toolNames.map(name => `mcp__scenix__${name}`), ...(diskAccess === 'allow' ? readTools : [])];
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--input-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--strict-mcp-config',
    '--mcp-config', mcpConfigPath ?? JSON.stringify({ mcpServers: { scenix: { type: 'http', url: mcp.url, headers: mcp.headers } } }),
    '--tools', builtin.join(','),
    '--allowedTools', preApproved.join(','),
    '--permission-mode', diskAccess === 'ask' ? 'default' : 'dontAsk',
    '--setting-sources', '',
    '--append-system-prompt', systemPrompt,
  ];
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  if (resumeSessionId) args.push('--resume', resumeSessionId);
  // 询问档：权限请求经标准输出发给我们，由用户逐次决定。
  if (diskAccess === 'ask') args.push('--permission-prompt-tool', 'stdio');
  return args;
}

// 每一轮起一个 claude 进程，多轮靠 --resume 接上。
export function claudeRuntime({ executable }) {
  return {
    id: 'claude-code',
    name: 'Claude Code',
    execute({ prompt, cwd, mcp, systemPrompt, toolNames, model, effort, resumeSessionId, diskAccess = 'deny', onText, onSession, onApproval, envPath, mcpConfigPath }) {
      let sessionId = resumeSessionId;
      let final;
      const respond = (io, requestId, answer) => io.write(JSON.stringify({
        type: 'control_response',
        response: { subtype: 'success', request_id: requestId, response: answer },
      }) + '\n');
      return runJsonLines({
        executable,
        args: buildClaudeArgs({ mcp, systemPrompt, toolNames, model, effort, resumeSessionId, diskAccess, mcpConfigPath }),
        cwd,
        env: envPath ? { ...process.env, PATH: envPath } : process.env,
        stdin: JSON.stringify({ type: 'user', message: { role: 'user', content: prompt } }) + '\n',
        interactive: diskAccess === 'ask',
        notFound: '找不到 Claude Code，请确认它已安装。',
        onEvent(event, io) {
          if (event.type === 'control_request' && event.request?.subtype === 'can_use_tool') {
            const { tool_name: tool, input, description } = event.request;
            // 没人能回答时一律拒绝，不能因为没有界面就放行。
            Promise.resolve(onApproval ? onApproval({ tool, input, description }) : false)
              .catch(() => false)
              .then(approved => respond(io, event.request_id, approved
                ? { behavior: 'allow', updatedInput: input }
                : { behavior: 'deny', message: '用户没有允许这次读取。' }));
            return;
          }
          if (event.session_id && event.session_id !== sessionId) {
            sessionId = event.session_id;
            onSession?.(sessionId);
          }
          if (event.type === 'stream_event' && event.event?.type === 'content_block_delta' && event.event.delta?.type === 'text_delta') {
            onText(event.event.delta.text);
          } else if (event.type === 'result') {
            final = event;
            io.end();
          }
        },
        conclude({ code, stderr }) {
          if (final?.is_error) throw new Error(String(final.result || '运行失败。'));
          if (final) return { text: String(final.result ?? ''), sessionId };
          throw new Error(stderr || `Claude Code 异常退出（${code}）。`);
        },
      });
    },
  };
}
