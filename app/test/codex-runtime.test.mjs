import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildCodexArgs, codexRuntime } from '../src/runtimes/codex.mjs';

const mcp = { url: 'http://127.0.0.1:1/mcp/x', token: 'secret-token', headers: { authorization: 'Bearer secret-token' } };

async function fakeCodex(t, behaviour) {
  const directory = await mkdtemp(join(tmpdir(), 'scenix-codex-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'codex');
  await writeFile(path, `#!/usr/bin/env node
const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(join(directory, 'run.json'))}, JSON.stringify({ argv: process.argv.slice(2), token: process.env.SCENIX_MCP_TOKEN }));
const emit = event => process.stdout.write(JSON.stringify(event) + '\\n');
${behaviour}
`);
  await chmod(path, 0o755);
  return { path, run: async () => JSON.parse(await readFile(join(directory, 'run.json'), 'utf8')) };
}

const base = { prompt: '嗨', cwd: tmpdir(), mcp, systemPrompt: 'sys', toolNames: [], onText() {} };

test('arguments ignore user config, pre-approve only the Scenix server and keep the sandbox read-only', () => {
  const args = buildCodexArgs({ prompt: 'p', mcp, systemPrompt: 'sys' });
  assert.deepEqual(args.slice(0, 2), ['exec', '--json']);
  assert.ok(args.includes('--ignore-user-config'));
  assert.ok(args.includes('--skip-git-repo-check'));
  assert.equal(args.at(-1), 'p');
  assert.ok(args.includes(`mcp_servers.scenix.url="${mcp.url}"`));
  assert.ok(args.includes('mcp_servers.scenix.bearer_token_env_var="SCENIX_MCP_TOKEN"'));
  assert.ok(args.includes('mcp_servers.scenix.default_tools_approval_mode="approve"'));
  assert.ok(args.includes('sandbox_mode="read-only"'));
  assert.ok(args.includes('developer_instructions="sys"'));
  assert.equal(args.join(' ').includes('secret-token'), false, 'the token never appears in argv');
  assert.equal(args.includes('resume'), false);

  const later = buildCodexArgs({ prompt: 'p', mcp, systemPrompt: 's', model: 'gpt-x', effort: 'high', resumeSessionId: 'abc' });
  assert.deepEqual(later.slice(0, 3), ['exec', 'resume', 'abc']);
  assert.ok(later.includes('--model'));
  assert.ok(later.includes('model_reasoning_effort="high"'));
  assert.equal(later.at(-1), 'p');
});

test('a turn reports the thread, streams each message and resolves with the last one', async t => {
  const fake = await fakeCodex(t, `
    emit({ type: 'thread.started', thread_id: 'thr-1' });
    emit({ type: 'turn.started' });
    emit({ type: 'item.completed', item: { type: 'agent_message', text: '先看结构。' } });
    emit({ type: 'item.completed', item: { type: 'mcp_tool_call', status: 'completed' } });
    emit({ type: 'item.completed', item: { type: 'agent_message', text: '图表已生成。' } });
    emit({ type: 'turn.completed', usage: {} });
  `);
  const chunks = [];
  const sessions = [];
  const turn = codexRuntime({ executable: fake.path }).execute({ ...base, onText: text => chunks.push(text), onSession: id => sessions.push(id) });
  assert.deepEqual(await turn.result, { text: '图表已生成。', sessionId: 'thr-1' });
  assert.deepEqual(chunks, ['先看结构。', '图表已生成。']);
  assert.deepEqual(sessions, ['thr-1']);
  const run = await fake.run();
  assert.equal(run.token, 'secret-token');
});

test('a failed turn rejects with the model service message', async t => {
  const fake = await fakeCodex(t, `
    emit({ type: 'thread.started', thread_id: 't' });
    emit({ type: 'error', message: 'reconnecting' });
    emit({ type: 'turn.failed', error: { message: 'Our servers are currently overloaded' } });
  `);
  await assert.rejects(codexRuntime({ executable: fake.path }).execute(base).result, /currently overloaded/);
});

test('a process that dies without finishing is reported with its stderr tail', async t => {
  const fake = await fakeCodex(t, `process.stderr.write('Not logged in\\n'); process.exit(1);`);
  await assert.rejects(codexRuntime({ executable: fake.path }).execute(base).result, /Not logged in/);
});

test('cancel stops the process and rejects as cancelled', async t => {
  const fake = await fakeCodex(t, `emit({ type: 'thread.started', thread_id: 't' }); setInterval(() => {}, 1000);`);
  const turn = codexRuntime({ executable: fake.path }).execute(base);
  setTimeout(() => turn.cancel(), 150);
  await assert.rejects(turn.result, error => error.name === 'TurnCancelled');
});

test('a session without an MCP token is refused instead of silently running without Scenix tools', async t => {
  const fake = await fakeCodex(t, `emit({ type: 'turn.completed' });`);
  await assert.rejects(codexRuntime({ executable: fake.path }).execute({ ...base, mcp: { url: mcp.url } }).result, /缺少 MCP 令牌/);
});

test('a missing executable is reported as not installed', async () => {
  await assert.rejects(codexRuntime({ executable: '/nonexistent/codex' }).execute(base).result, /找不到 Codex/);
});
