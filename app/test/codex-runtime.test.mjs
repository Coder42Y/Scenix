import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildCodexArgs, codexRuntime } from '../src/runtimes/codex.mjs';
import { buildDashboardHandoff, canvasAnalysisKey, createHandoffSummaryStore, locateHandoffLauncher, prepareCodexTurn } from '../src/runtimes/codex-handoff.mjs';
import { startToolServer } from '../src/mcp-server.mjs';
import { openCliWorkspace } from '../src/workspace-runtime.mjs';
import { createPermissions, writeApprovedExport } from '../src/project-runtime.mjs';
import { observedCodexChild } from './fixtures/observed-codex-child.mjs';
import { testExecutable } from './fixtures/runtime-cli.mjs';

const schema = [{ name: 'region', type: 'VARCHAR' }, { name: 'orders', type: 'BIGINT' }];
const handoff = buildDashboardHandoff({ columns: schema, query: { title: '标题', dimension: 'region', metric: 'orders', aggregation: 'sum' } });
const summary = { goal: 'continue-analysis', completed: 'updated-canvas', todo: 'answer-request' };

test('handoff without scoped context is query-only and an incompatible metric does not become a count', () => {
  const query = { ...handoff.canvas, source: '/synthetic/orders.csv', results: ['RAW_ROW'], title: 'private title' };
  assert.deepEqual(buildDashboardHandoff({ query, columns: schema }), {
    version: 1, canvas: { dimension: 'region', metric: 'orders', aggregation: 'sum' },
  });
  assert.deepEqual(buildDashboardHandoff({ query, columns: [schema[0]] }), { version: 1 });
  assert.deepEqual(buildDashboardHandoff({ query: { ...query, granularity: 'month' }, columns: schema }), { version: 1 });
});

test('Codex same-turn schema gate allows approved tools, suppresses samples and sanitizes failures', async () => {
  let active = true;
  let changes = 0;
  const gate = Promise.withResolvers();
  const turn = prepareCodexTurn({ handoff, current: () => active, toolOptions: {
    csv: { describe: () => ({ columns: schema, rowCount: 4, path: '/synthetic/orders.csv' }), sample: () => assert.fail('sample') },
    dashboard: () => ++changes,
    exportDashboard: async () => { await gate.promise; throw new Error('/synthetic/orders.csv'); },
  } });
  const invoke = (name, args = {}) => turn.toolset.tools.find(tool => tool.name === name).execute(args);
  await assert.rejects(invoke('csv_dashboard'), /prepare_handoff/);
  await assert.rejects(invoke('prepare_handoff', { ...summary, path: '/synthetic/orders.csv' }), /摘要无效/);
  await invoke('prepare_handoff', summary);
  await assert.rejects(invoke('prepare_handoff', summary), /摘要无效/);
  assert.match(turn.prompt('请修改图表'), /"dimension":"region"/);
  assert.deepEqual(JSON.parse((await invoke('csv_describe')).text), { rowCount: 4, columns: schema });
  await invoke('csv_dashboard');
  assert.equal(changes, 1);
  const exportCall = invoke('export_dashboard_csv');
  await assert.rejects(invoke('csv_dashboard'), /工具正在结算/);
  gate.resolve();
  await assert.rejects(exportCall, { message: 'Scenix 工具未完成。' });
  active = false;
  await assert.rejects(invoke('csv_dashboard'), /请求已结束/);
  assert.equal(changes, 1);
});

test('an isolated export that has committed settles successfully even if the turn is stopped', async () => {
  let active = true;
  const turn = prepareCodexTurn({ current: () => active, toolOptions: {
    exportDashboard: async () => { active = false; return 'synthetic.csv'; },
  } });
  const invoke = () => turn.toolset.tools.find(tool => tool.name === 'export_dashboard_csv').execute({});
  assert.deepEqual(await invoke(), { text: '已导出仪表盘。' });
  await assert.rejects(invoke(), /请求已结束/);
});

test('a gated summary persists locally and only strictly scoped facts from the last two turns are reused', async t => {
  const profile = await mkdtemp(join(tmpdir(), 'scenix-summary-test-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const path = join(profile, 'handoff-local.json');
  const turn = prepareCodexTurn({ handoff, current: () => true, toolOptions: {} });
  const prepare = turn.toolset.tools.find(tool => tool.name === 'prepare_handoff');
  assert.throws(() => turn.finish(), /未完成本轮交接/);
  for (const extra of [{ sessionId: 'PROVIDER_ID' }, { approval: 'OLD_APPROVAL' }, { rows: ['RAW_ROW'] }]) {
    await assert.rejects(prepare.execute({ ...summary, ...extra }), /摘要无效/);
  }
  await prepare.execute(summary);
  const stamp = 'a'.repeat(64);
  const analysisKey = canvasAnalysisKey(stamp, handoff.canvas);
  await createHandoffSummaryStore(path).save(turn.finish(), analysisKey);
  // Windows exposes a synthesized mode, not the effective NTFS ACL.
  if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600);
  const saved = await createHandoffSummaryStore(path).load();
  assert.deepEqual(saved, { ...summary, analysisKey });
  const query = { ...handoff.canvas, title: 'PRIVATE_TITLE', rows: ['RAW_ROW'], password: 'PRIVATE_KEY' };
  const fact = { analysisKey, completed: 'updated-canvas' };
  const build = turns => buildDashboardHandoff({ query, columns: schema, stamp, saved, turns });
  assert.deepEqual(build([
    { fact, question: 'TOO_OLD' }, { fact, answer: 'RAW_ROW', approval: 'OLD_APPROVAL' }, { fact, sessionId: 'PROVIDER_ID' },
  ]), { ...handoff, summary, turns: [{ completed: 'updated-canvas' }, { completed: 'updated-canvas' }] });
  const material = build([{ fact }, { question: 'PRIVATE_CHAT' }, { fact }]);
  assert.deepEqual(material.turns, [{ completed: 'updated-canvas' }]);
  const next = prepareCodexTurn({ handoff: material, current: () => true, toolOptions: {} });
  assert.match(next.prompt('继续'), /"summary":\{"goal":"continue-analysis","completed":"updated-canvas","todo":"answer-request"\}/);
  assert.doesNotMatch(next.prompt('继续'), new RegExp(`${analysisKey}|PRIVATE_|RAW_ROW|OLD_APPROVAL|PROVIDER_ID`));
  assert.deepEqual(buildDashboardHandoff({ query, columns: schema, stamp: 'b'.repeat(64), saved, turns: [{ fact }] }), handoff);
  assert.deepEqual(buildDashboardHandoff({ query, columns: [], stamp, saved, turns: [{ fact }] }), { version: 1 });
  assert.throws(() => prepareCodexTurn({ handoff: { ...material, turns: Array(3).fill(material.turns[0]) }, current: () => true, toolOptions: {} }));
  await writeFile(path, JSON.stringify({ ...saved, sessionId: 'PROVIDER_ID' }));
  assert.equal(await createHandoffSummaryStore(path).load(), undefined);
});

test('missing verified canvas requires clarification and never opens a chart write', async () => {
  const turn = prepareCodexTurn({ handoff: { version: 1 }, current: () => true, toolOptions: {
    dashboard: () => assert.fail('unverified chart cannot be changed'),
  } });
  const invoke = (name, args) => turn.toolset.tools.find(tool => tool.name === name).execute(args);
  await assert.rejects(invoke('prepare_handoff', summary), /摘要无效/);
  await invoke('prepare_handoff', { ...summary, completed: 'no-verified-result', todo: 'clarify-request' });
  await assert.rejects(invoke('csv_dashboard', {}), /没有可验证/);
  assert.match(turn.prompt('继续'), /澄清/);
});

// The isolated handoff launcher is Linux ARM64-only. Its integration fixtures
// require executable shebang scripts and POSIX signal handling.
const isolatedLauncherSkip = process.platform === 'win32' && 'Requires a POSIX launcher and SIGTERM';

test('isolated workspace CLI receives only the local handoff via stdin and can change the chart through MCP', { skip: isolatedLauncherSkip }, async t => {
  const profile = await mkdtemp(join(tmpdir(), 'scenix-handoff-test-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const launcher = join(profile, 'launcher');
  const legacy = join(profile, 'legacy-codex');
  const identity = join(profile, 'fixture-identity');
  await writeFile(identity, 'qa-codex');
  const script = `#!${process.execPath}
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const profileId = readFileSync(${JSON.stringify(identity)}, 'utf8');
(async () => {
  const args = process.argv.slice(2);
  if (args[0] === 'scenix-readiness') {
    assert.equal(process.env.SCENIX_MCP_TOKEN, undefined);
    console.log(JSON.stringify({version:'0.177.4', auth:'chatgpt', profileId}));
    return;
  }
  assert.equal(process.env.SCENIX_CODEX_PROFILE_ID, profileId);
  assert.equal(process.env.HOME, undefined);
  assert.equal(process.env.CODEX_HOME, undefined);
  const mcp = args.find(arg => arg.startsWith('mcp_servers.scenix.url='));
  assert.ok(args.includes('--ephemeral') && args.includes('mcp_servers.scenix.required=true'));
  assert.ok(!args.includes('resume') && !args.join(' ').includes('Synthetic user prompt'));
  let prompt = '';
  for await (const chunk of process.stdin) prompt += chunk;
  assert.match(prompt, /"canvas":\\{"dimension":"region","metric":"orders"/);
  assert.match(prompt, /Synthetic user prompt/);
  async function call(name, args) {
    const response = await fetch(JSON.parse(mcp.split('=')[1]), {method: 'POST', headers: {
      authorization: 'Bearer ' + process.env.SCENIX_MCP_TOKEN,
      'content-type': 'application/json', accept: 'application/json, text/event-stream',
    }, body: JSON.stringify({jsonrpc:'2.0', id:1, method:'tools/call', params:{name, arguments:args}})});
    return (await response.json()).result;
  }
  const query = {title:'Monthly', dimension:'month', metric:'orders', aggregation:'sum'};
  assert.equal((await call('csv_dashboard', query)).isError, true);
  assert.match((await call('/synthetic/private.csv', {})).content[0].text, /^工具不可用。$/);
  assert.equal((await call('prepare_handoff', ${JSON.stringify(summary)})).isError, undefined);
  assert.equal((await call('csv_dashboard', query)).isError, undefined);
  console.log(JSON.stringify({type:'turn.completed'}));
})().catch(error => { console.error(error.message); process.exitCode = 1; });
`;
  await writeFile(launcher, script, { mode: 0o700 });
  await writeFile(legacy, 'unexpected legacy executable', { mode: 0o700 });
  const pin = createHash('sha256').update(script).digest('hex');
  assert.equal(await locateHandoffLauncher(launcher, '0'.repeat(64)), undefined);
  const pinned = await locateHandoffLauncher(launcher, pin);
  assert.ok(pinned);
  const isolatedCodex = { ...pinned, profileId: 'qa-codex' };
  const server = await startToolServer();
  t.after(() => server.close());
  const charts = [];
  const { discoverRuntimes } = await import('../src/runtime-discovery.mjs');
  const binding = (await discoverRuntimes({ directories: [profile], cwd: profile, isolatedCodex })).find(item => item.id === 'codex');
  assert.equal(binding.executable, await realpath(launcher));
  const workspace = openCliWorkspace({ binding, project: {}, profile,
    codexAllowed: true, isolatedCodex, getServer: () => server, onText() {}, toolOptions: { dashboard(query) { charts.push(query); return 2; } } });
  t.after(() => workspace.dispose());
  assert.deepEqual(charts, []);
  assert.deepEqual(await workspace.prompt('Synthetic user prompt', { model: 'default', effort: 'default' }, handoff), summary);
  assert.deepEqual(charts, [{ title: 'Monthly', dimension: 'month', metric: 'orders', aggregation: 'sum' }]);
  await writeFile(identity, 'another-profile');
  await assert.rejects(workspace.prompt('Synthetic user prompt', { model: 'default', effort: 'default' }, handoff), /本机 Runtime 未完成/);
  await writeFile(identity, 'qa-codex');
  await writeFile(launcher, '# modified after selection', { mode: 0o700 });
  await assert.rejects(workspace.prompt('Synthetic user prompt', { model: 'default', effort: 'default' }, handoff), /本机 Runtime 未完成/);
  assert.equal(charts.length, 1);
});

for (const ending of ['deny', 'disconnect', 'dispose', 'deadline', 'revoke', 'revoke-before-write', 'revoke-after-write-start']) {
  // Exercise the actual host timer, not a launcher timeout or a test abort.
  test(`isolated workspace ${ending} revokes the pending export before the child exits`, { skip: isolatedLauncherSkip, timeout: ending === 'deadline' ? 45_000 : 8000 }, async t => {
    const profile = await mkdtemp(join(await realpath(tmpdir()), 'scenix-approval-cli-test-'));
    const child = await observedCodexChild(profile);
    t.after(async () => {
      try { await child.release(); } finally { await rm(profile, { recursive: true, force: true }); }
    });
    const legacy = join(profile, 'legacy-codex');
    await writeFile(legacy, 'unused', { mode: 0o700 });
    const isolatedCodex = { executable: child.launcher, sha256: createHash('sha256').update(child.script).digest('hex'), profileId: 'qa-codex' };
    const server = await startToolServer();
    t.after(() => server.close());
    let session;
    const ready = Promise.withResolvers();
    const ask = Promise.withResolvers();
    const cleared = Promise.withResolvers();
    const checking = Promise.withResolvers();
    const folder = Promise.withResolvers();
    const exportResult = Promise.withResolvers();
    void exportResult.promise.catch(() => {});
    const project = { folder: profile, label: 'Synthetic' };
    const permissions = createPermissions({ path: join(profile, 'trust'), publish(event) {
      if (event.type === 'approval') {
        if (event.approval) ask.resolve(event.approval.id);
        else cleared.resolve(child.alive());
      }
    } });
    const workspace = openCliWorkspace({ binding: { id: 'codex', executable: child.launcher, isolatedProfileId: 'qa-codex' }, project, profile, codexAllowed: true,
      isolatedCodex, onText(text) { child.identify(text); ready.resolve(); }, getServer: () => ({
        addSession(...args) { return session = server.addSession(...args); },
      }), toolOptions: {
        exportDashboard: async (signal, checkActive, onceOnly, onDeny) => {
          try {
            const result = await writeApprovedExport({ permissions, project, filename: 'synthetic.csv', onceOnly,
              contents: () => {
                if (ending === 'revoke-after-write-start') queueMicrotask(() => workspace.revoke());
                return 'group,total\na,2\n';
              }, signal, checkActive, onDeny, resolveFolder: ending === 'revoke-before-write' ? () => {
                checking.resolve();
                return folder.promise;
              } : undefined,
            });
            exportResult.resolve(result);
            return result;
          } catch (error) {
            exportResult.reject(error);
            throw error;
          }
        },
      } });
    t.after(() => workspace.dispose());
    const turn = assert.rejects(workspace.prompt('Synthetic request', { model: 'default', effort: 'default' }), /本机 Runtime 未完成/);
    // If a readiness assertion fails, avoid leaving a rejected assertion unobserved.
    void turn.catch(() => {});
    await Promise.race([ready.promise, turn.then(() => assert.fail('child ended before readiness'))]);
    const headers = { ...session.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    const list = () => fetch(session.url, { method: 'POST', headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    assert.ok((await (await list()).json()).result.tools.some(tool => tool.name === 'export_dashboard_csv'));
    const client = request(session.url, { method: 'POST', headers }, response => response.resume());
    client.on('error', () => {});
    t.after(() => client.destroy());
    client.end(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'export_dashboard_csv' } }));
    const id = await Promise.race([ask.promise, turn.then(() => assert.fail('child ended before approval'))]);
    if (ending === 'deny') await permissions.decide({ id, choice: 'deny' });
    if (ending === 'disconnect') client.destroy();
    if (ending === 'dispose') workspace.dispose();
    if (ending === 'revoke') workspace.revoke();
    if (ending === 'revoke-before-write' || ending === 'revoke-after-write-start') {
      await permissions.decide({ id, choice: 'once' });
      if (ending === 'revoke-before-write') {
        await checking.promise;
        workspace.revoke();
        folder.resolve(profile);
      }
    }
    const aliveAtRevocation = await cleared.promise;
    await assert.rejects(permissions.decide({ id, choice: 'always' }), /结束/);
    await assert.rejects(permissions.decide({ id, choice: 'once' }), /结束/);
    child.requireAlive(aliveAtRevocation);
    assert.equal((await list()).status, 404, 'old route must already be closed');
    child.requireAlive(aliveAtRevocation);
    await child.waitForTerm();
    await child.release();
    await child.waitForExit();
    assert.equal((await list()).status, 404);
    await turn; // Only synchronizes workspace cleanup; exit was observed independently.
    const committed = ending === 'revoke-after-write-start';
    if (committed) assert.equal(await exportResult.promise, 'synthetic.csv');
    else await assert.rejects(exportResult.promise, /结束|作废|拒绝/);
    assert.deepEqual((await readdir(profile)).sort(), ['exit-gate', 'launcher', 'legacy-codex', ...(committed ? ['synthetic.csv'] : []), 'term-seen']);
  });
}

test('only Windows packages allow ordinary Codex and only Linux ARM64 source supports isolated handoff', async t => {
  const { resolveCodexPolicy } = await import('../src/runtimes/codex-handoff.mjs');
  const profile = await mkdtemp(join(tmpdir(), 'scenix-codex-policy-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const launcher = join(profile, 'launcher');
  const script = '#!/bin/sh\nexit 0\n';
  await writeFile(launcher, script, { mode: 0o700 });
  const pin = createHash('sha256').update(script).digest('hex');
  const env = { SCENIX_CODEX_HANDOFF_ACCEPTANCE: '1', SCENIX_CODEX_HANDOFF_LAUNCHER: launcher,
    SCENIX_CODEX_HANDOFF_LAUNCHER_SHA256: pin, SCENIX_CODEX_HANDOFF_PROFILE_ID: 'qa-codex' };
  const source = { isPackaged: false, platform: 'linux', arch: 'arm64', env };
  for (const platform of ['darwin', 'linux', 'win32']) {
    for (const settings of [{ arch: 'x64', env: {} }, { arch: 'arm64', env }]) {
      const policy = await resolveCodexPolicy({ isPackaged: true, platform, ...settings });
      assert.deepEqual(policy, { codexAllowed: platform === 'win32' }, `${platform} ${settings.arch} package`);
    }
  }
  assert.deepEqual(await resolveCodexPolicy(source), { codexAllowed: true,
    isolatedCodex: { executable: await realpath(launcher), sha256: pin, profileId: 'qa-codex' } });
  assert.deepEqual(await resolveCodexPolicy({ ...source, env: { ...env, SCENIX_CODEX_HANDOFF_PROFILE_ID: '' } }), { codexAllowed: false });
  assert.deepEqual(await resolveCodexPolicy({ ...source, env: { ...env, SCENIX_CODEX_HANDOFF_LAUNCHER_SHA256: '0'.repeat(64) } }),
    { codexAllowed: false });
  for (const options of [{ env: {} }, { arch: 'x64' }, { platform: 'darwin' }, { platform: 'win32' }]) {
    assert.deepEqual(await resolveCodexPolicy({ ...source, ...options }), { codexAllowed: true });
  }
});

test('a disabled Codex workspace rejects an existing binding before starting tools or a process', async t => {
  const fake = await fakeCodex(t, `emit({type:'turn.completed'});`);
  let requests = 0;
  assert.throws(() => openCliWorkspace({ binding: { id: 'codex', executable: fake.path }, project: {},
    codexAllowed: false, toolOptions: {}, onText() {}, getServer() { requests++; } }), /Codex.*不可用/);
  assert.equal(requests, 0);
  await assert.rejects(fake.run(), { code: 'ENOENT' });
});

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
  return { path: testExecutable(path), run: async () => JSON.parse(await readFile(join(directory, 'run.json'), 'utf8')) };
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
