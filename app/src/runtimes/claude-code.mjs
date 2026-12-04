import { runJsonLines } from './process.mjs';

export { TurnCancelled } from './process.mjs';

// 只放行 Scenix 自己的工具：内置的 Bash、Edit 等全部关掉，不读用户本机的 MCP 和 settings。
export function buildClaudeArgs({ mcp, systemPrompt, toolNames, model, effort, resumeSessionId }) {
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--input-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--strict-mcp-config',
    '--mcp-config', JSON.stringify({ mcpServers: { scenix: { type: 'http', url: mcp.url, headers: mcp.headers } } }),
    '--tools', '',
    '--allowedTools', toolNames.map(name => `mcp__scenix__${name}`).join(','),
    '--permission-mode', 'dontAsk',
    '--setting-sources', '',
    '--append-system-prompt', systemPrompt,
  ];
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  if (resumeSessionId) args.push('--resume', resumeSessionId);
  return args;
}

// 每一轮起一个 claude 进程，多轮靠 --resume 接上。
export function claudeRuntime({ executable }) {
  return {
    id: 'claude-code',
    name: 'Claude Code',
    execute({ prompt, cwd, mcp, systemPrompt, toolNames, model, effort, resumeSessionId, onText, onSession }) {
      let sessionId = resumeSessionId;
      let final;
      return runJsonLines({
        executable,
        args: buildClaudeArgs({ mcp, systemPrompt, toolNames, model, effort, resumeSessionId }),
        cwd,
        env: process.env,
        stdin: JSON.stringify({ type: 'user', message: { role: 'user', content: prompt } }) + '\n',
        notFound: '找不到 Claude Code，请确认它已安装。',
        onEvent(event) {
          if (event.session_id && event.session_id !== sessionId) {
            sessionId = event.session_id;
            onSession?.(sessionId);
          }
          if (event.type === 'stream_event' && event.event?.type === 'content_block_delta' && event.event.delta?.type === 'text_delta') {
            onText(event.event.delta.text);
          } else if (event.type === 'result') {
            final = event;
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
