import { runJsonLines } from './process.mjs';

// codex exec --json。令牌走环境变量，不出现在命令行里。
// Codex 的内置 shell 没有关闭开关，所以固定只读沙盒；调用方应传入一个空的工作目录。
export function buildCodexArgs({ prompt, mcp, systemPrompt, model, effort, resumeSessionId }) {
  const args = ['exec'];
  if (resumeSessionId) args.push('resume', resumeSessionId);
  args.push(
    '--json',
    '--ignore-user-config',
    '--skip-git-repo-check',
    '-c', 'sandbox_mode="read-only"',
    '-c', `mcp_servers.scenix.url=${JSON.stringify(mcp.url)}`,
    '-c', 'mcp_servers.scenix.bearer_token_env_var="SCENIX_MCP_TOKEN"',
    '-c', 'shell_environment_policy.exclude=["SCENIX_MCP_TOKEN"]',
    '-c', 'mcp_servers.scenix.default_tools_approval_mode="approve"',
    '-c', `developer_instructions=${JSON.stringify(systemPrompt)}`,
  );
  if (model) args.push('--model', model);
  if (effort) args.push('-c', `model_reasoning_effort=${JSON.stringify(effort)}`);
  args.push(prompt);
  return args;
}

export function codexRuntime({ executable }) {
  return {
    id: 'codex',
    name: 'Codex',
    execute({ prompt, cwd, mcp, systemPrompt, model, effort, resumeSessionId, onText, onSession, envPath }) {
      // 没有令牌时 Codex 会静默跳过 MCP，模型转而用内置 shell 直接读数据，所以这里直接拒绝。
      if (!mcp.token) return { result: Promise.reject(new Error('缺少 MCP 令牌，无法连接 Scenix 工具。')), cancel() {} };
      let sessionId = resumeSessionId;
      let lastMessage;
      let finished = false;
      let failure;
      return runJsonLines({
        executable,
        args: buildCodexArgs({ prompt, mcp, systemPrompt, model, effort, resumeSessionId }),
        cwd,
        env: { ...process.env, ...(envPath && { PATH: envPath }), SCENIX_MCP_TOKEN: mcp.token },
        stdin: '',
        notFound: '找不到 Codex，请确认它已安装。',
        onEvent(event) {
          if (event.type === 'thread.started' && event.thread_id !== sessionId) {
            sessionId = event.thread_id;
            onSession?.(sessionId);
          } else if (event.type === 'item.completed' && event.item?.type === 'agent_message') {
            lastMessage = event.item.text;
            onText(event.item.text);
          } else if (event.type === 'turn.completed') {
            finished = true;
          } else if (event.type === 'turn.failed') {
            failure = event.error?.message;
          }
        },
        conclude({ code, stderr }) {
          if (failure) throw new Error(failure);
          if (finished) return { text: lastMessage ?? '', sessionId };
          throw new Error(stderr || `Codex 异常退出（${code}）。`);
        },
      });
    },
  };
}
