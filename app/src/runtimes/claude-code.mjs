import { spawn } from 'node:child_process';

const stderrLimit = 2000;
const killGraceMs = 3000;

export class TurnCancelled extends Error {
  constructor() {
    super('已取消。');
    this.name = 'TurnCancelled';
  }
}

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
      const child = spawn(executable, buildClaudeArgs({ mcp, systemPrompt, toolNames, model, effort, resumeSessionId }), {
        cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let cancelled = false;
      let killTimer;

      const result = new Promise((resolve, reject) => {
        let sessionId = resumeSessionId;
        let final;
        let stderr = '';
        let buffer = '';

        child.on('error', failure => {
          reject(failure.code === 'ENOENT' ? new Error('找不到 Claude Code，请确认它已安装。') : failure);
        });
        child.stderr.on('data', chunk => {
          stderr = (stderr + chunk).slice(-stderrLimit);
        });
        child.stdout.on('data', chunk => {
          buffer += chunk;
          const lines = buffer.split('\n');
          buffer = lines.pop();
          for (const line of lines) {
            let event;
            try {
              event = JSON.parse(line);
            } catch {
              continue;
            }
            if (event.session_id && event.session_id !== sessionId) {
              sessionId = event.session_id;
              onSession?.(sessionId);
            }
            if (event.type === 'stream_event' && event.event?.type === 'content_block_delta' && event.event.delta?.type === 'text_delta') {
              onText(event.event.delta.text);
            } else if (event.type === 'result') {
              final = event;
            }
          }
        });
        child.on('close', code => {
          clearTimeout(killTimer);
          if (cancelled) return reject(new TurnCancelled());
          if (final?.is_error) return reject(new Error(String(final.result || '运行失败。')));
          if (final) return resolve({ text: String(final.result ?? ''), sessionId });
          reject(new Error(stderr.trim() || `Claude Code 异常退出（${code}）。`));
        });
      });

      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content: prompt } }) + '\n');

      return {
        result,
        cancel() {
          cancelled = true;
          child.kill('SIGTERM');
          killTimer = setTimeout(() => child.kill('SIGKILL'), killGraceMs);
        },
      };
    },
  };
}
