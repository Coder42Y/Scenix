import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildClaudeArgs, claudeRuntime } from '../src/runtimes/claude-code.mjs';
import { testExecutable } from './fixtures/runtime-cli.mjs';

const mcp = { url: 'http://127.0.0.1:1/mcp/x', headers: { authorization: 'Bearer t' } };

// 假的 claude：把收到的参数和 stdin 写到文件，再按脚本输出事件。
async function fakeClaude(t, behaviour) {
  const directory = await mkdtemp(join(tmpdir(), 'scenix-claude-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'claude');
  await writeFile(path, `#!/usr/bin/env node
const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(join(directory, 'argv.json'))}, JSON.stringify(process.argv.slice(2)));
let input = '';
process.stdin.on('data', chunk => { input += chunk; });
const emit = event => process.stdout.write(JSON.stringify(event) + '\\n');
const delta = text => emit({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });
${behaviour}
`);
  await chmod(path, 0o755);
  return { path: testExecutable(path), argv: async () => JSON.parse(await readFile(join(directory, 'argv.json'), 'utf8')) };
}

test('arguments disable built-in tools, isolate MCP and settings, and allow only Scenix tools', () => {
  const args = buildClaudeArgs({ mcp, systemPrompt: 'sys', toolNames: ['csv_describe', 'csv_dashboard'] });
  const at = flag => args[args.indexOf(flag) + 1];
  assert.ok(args.includes('--strict-mcp-config'));
  assert.equal(at('--tools'), '');
  assert.equal(at('--allowedTools'), 'mcp__scenix__csv_describe,mcp__scenix__csv_dashboard');
  assert.equal(at('--permission-mode'), 'dontAsk');
  assert.equal(at('--setting-sources'), '');
  assert.equal(at('--append-system-prompt'), 'sys');
  assert.deepEqual(JSON.parse(at('--mcp-config')), { mcpServers: { scenix: { type: 'http', url: mcp.url, headers: mcp.headers } } });
  assert.equal(args.includes('--resume'), false);
  assert.equal(args.includes('--model'), false);

  const later = buildClaudeArgs({ mcp, systemPrompt: 's', toolNames: [], model: 'sonnet', effort: 'high', resumeSessionId: 'abc' });
  assert.equal(later[later.indexOf('--resume') + 1], 'abc');
  assert.equal(later[later.indexOf('--model') + 1], 'sonnet');
  assert.equal(later[later.indexOf('--effort') + 1], 'high');
});

test('disk access: deny keeps no built-in tools, allow adds read-only tools, ask leaves them to be approved', () => {
  const at = (args, flag) => args[args.indexOf(flag) + 1];
  const common = { mcp, systemPrompt: 's', toolNames: ['csv_describe'] };

  const deny = buildClaudeArgs({ ...common, diskAccess: 'deny' });
  assert.equal(at(deny, '--tools'), '');
  assert.equal(at(deny, '--allowedTools'), 'mcp__scenix__csv_describe');
  assert.equal(at(deny, '--permission-mode'), 'dontAsk');
  assert.equal(deny.includes('--permission-prompts'), false, 'older CLIs do not know this flag');

  const allow = buildClaudeArgs({ ...common, diskAccess: 'allow' });
  assert.equal(at(allow, '--tools'), 'Read,Glob,Grep');
  assert.equal(at(allow, '--allowedTools'), 'mcp__scenix__csv_describe,Read,Glob,Grep');
  assert.equal(at(allow, '--permission-mode'), 'dontAsk');

  const ask = buildClaudeArgs({ ...common, diskAccess: 'ask' });
  assert.equal(at(ask, '--tools'), 'Read,Glob,Grep');
  assert.equal(at(ask, '--allowedTools'), 'mcp__scenix__csv_describe');
  assert.equal(at(ask, '--permission-mode'), 'default');
  assert.equal(ask.includes('--dangerously-skip-permissions'), false);
  assert.equal(at(ask, '--permission-prompt-tool'), 'stdio');
  assert.equal(deny.includes('--permission-prompt-tool'), false);
  assert.equal(allow.includes('--permission-prompt-tool'), false);

  assert.equal(at(buildClaudeArgs(common), '--tools'), '', 'deny is the default');
});

test('a turn streams text, reports the session and resolves with the final text', async t => {
  const fake = await fakeClaude(t, `
    emit({ type: 'system', subtype: 'init', session_id: 'sess-1' });
    delta('你');
    delta('好');
    emit({ type: 'assistant', message: { content: [{ type: 'text', text: '你好' }] } });
    emit({ type: 'result', subtype: 'success', is_error: false, result: '你好', session_id: 'sess-1' });
  `);
  const chunks = [];
  const sessions = [];
  const turn = claudeRuntime({ executable: fake.path }).execute({
    prompt: '嗨', cwd: tmpdir(), mcp, systemPrompt: 's', toolNames: ['csv_describe'],
    onText: chunk => chunks.push(chunk), onSession: id => sessions.push(id),
  });
  const result = await turn.result;
  assert.deepEqual(chunks, ['你', '好']);
  assert.deepEqual(sessions, ['sess-1']);
  assert.deepEqual(result, { text: '你好', sessionId: 'sess-1' });
  assert.ok((await fake.argv()).includes('--strict-mcp-config'));
});

// 假 claude：先发一个读取项目外文件的审批请求，等收到回答后把回答原样放进结果。
const approvalScript = `
  emit({ type: 'system', subtype: 'init', session_id: 's' });
  emit({ type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', tool_name: 'Read', input: { file_path: '/etc/hosts' }, description: '/etc/hosts' } });
  let buffer = '';
  process.stdin.on('data', chunk => {
    buffer += chunk;
    for (const line of buffer.split('\\n')) {
      if (!line) continue;
      const message = JSON.parse(line);
      if (message.type !== 'control_response') continue;
      emit({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(message.response), session_id: 's' });
      process.exit(0);
    }
  });
`;

test('ask mode forwards an approval request and returns the user answer to the CLI', async t => {
  const fake = await fakeClaude(t, approvalScript);
  const asked = [];
  const run = answer => claudeRuntime({ executable: fake.path }).execute({
    prompt: 'x', cwd: tmpdir(), mcp, systemPrompt: 's', toolNames: [], diskAccess: 'ask', onText() {},
    onApproval: async request => { asked.push(request); return answer; },
  }).result;

  const allowed = JSON.parse((await run(true)).text);
  assert.equal(allowed.request_id, 'r1');
  assert.deepEqual(allowed.response, { behavior: 'allow', updatedInput: { file_path: '/etc/hosts' } });
  assert.deepEqual(asked[0], { tool: 'Read', input: { file_path: '/etc/hosts' }, description: '/etc/hosts' });

  const denied = JSON.parse((await run(false)).text);
  assert.equal(denied.response.behavior, 'deny');
  assert.match(denied.response.message, /用户/);
});

test('ask mode without an approval handler denies instead of reading', async t => {
  const fake = await fakeClaude(t, approvalScript);
  const turn = claudeRuntime({ executable: fake.path }).execute({
    prompt: 'x', cwd: tmpdir(), mcp, systemPrompt: 's', toolNames: [], diskAccess: 'ask', onText() {},
  });
  assert.equal(JSON.parse((await turn.result).text).response.behavior, 'deny');
});

test('an error result rejects with the reason in plain words', async t => {
  const fake = await fakeClaude(t, `
    emit({ type: 'system', subtype: 'init', session_id: 's' });
    emit({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Credit balance is too low', session_id: 's' });
  `);
  const turn = claudeRuntime({ executable: fake.path }).execute({ prompt: 'x', cwd: tmpdir(), mcp, systemPrompt: 's', toolNames: [], onText() {} });
  await assert.rejects(turn.result, /Credit balance is too low/);
});

test('a process that dies without a result is reported with its stderr tail', async t => {
  const fake = await fakeClaude(t, `process.stderr.write('Invalid API key\\n'); process.exit(1);`);
  const turn = claudeRuntime({ executable: fake.path }).execute({ prompt: 'x', cwd: tmpdir(), mcp, systemPrompt: 's', toolNames: [], onText() {} });
  await assert.rejects(turn.result, /Invalid API key/);
});

test('cancel stops the process and rejects as cancelled', async t => {
  const fake = await fakeClaude(t, `emit({ type: 'system', subtype: 'init', session_id: 's' }); setInterval(() => {}, 1000);`);
  const turn = claudeRuntime({ executable: fake.path }).execute({ prompt: 'x', cwd: tmpdir(), mcp, systemPrompt: 's', toolNames: [], onText() {} });
  setTimeout(() => turn.cancel(), 150);
  await assert.rejects(turn.result, error => error.name === 'TurnCancelled');
});

test('a missing executable is reported as not installed', async () => {
  const turn = claudeRuntime({ executable: '/nonexistent/claude' }).execute({ prompt: 'x', cwd: tmpdir(), mcp, systemPrompt: 's', toolNames: [], onText() {} });
  await assert.rejects(turn.result, /找不到 Claude Code/);
});
