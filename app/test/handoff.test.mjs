import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPermissions } from '../src/project-runtime.mjs';
import test from 'node:test';
import { createRuntimeState } from '../src/runtime-state.mjs';
import { buildHandoff, canvasAnalysisKey, validateHandoff, createEvidence, summarySchema } from '../src/handoff.mjs';
import { createControlledRuntime } from './controlled-runtime.mjs';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { openAgent } from '../src/agent.mjs';

test('select is local, queued through settlement, revisioned and isolated', async () => {
  let saved;
  const available = new Set(['pi', 'fixture']);
  const create = (workspaceId, stored) => createRuntimeState({ workspaceId, stored,
    available: async id => available.has(id), save: async value => { saved = structuredClone(value); }, publish() {} });
  const a = create('a');
  const b = create('b');
  const lease = await a.begin('turn', 'prompt');
  assert.equal((await a.select('fixture', 0)).outcome, 'conflict');
  assert.equal((await a.select('fixture', a.snapshot().revision)).outcome, 'deferred');
  assert.equal(a.snapshot().selectedRuntimeId, 'pi');
  assert.equal(b.snapshot().selectedRuntimeId, 'pi');
  await assert.rejects(a.begin('second', 'prompt'));
  await a.finish(lease, true);
  assert.equal(a.current(lease), false);
  assert.equal(a.snapshot().selectedRuntimeId, 'fixture');
  await assert.rejects(a.begin('turn', 'prompt'));
  const reopened = create('a', saved);
  assert.equal(reopened.snapshot().handoffNeeded, true);
  assert.equal(reopened.snapshot().revision, a.snapshot().revision);
  assert.equal((await reopened.select('pi', reopened.snapshot().revision - 1)).outcome, 'conflict');
  await assert.rejects(reopened.begin('action', 'action'));
  assert.equal((await reopened.begin('next', 'prompt')).bindingEpoch, 1);
});

test('unavailable deferred target requires explicit confirmation; no implicit retry', async () => {
  let valid = true;
  const a = createRuntimeState({ workspaceId: 'a', available: async id => id === 'pi' || valid,
    save: async () => {}, publish() {} });
  const lease = await a.begin('id', 'prompt');
  await a.select('fixture', a.snapshot().revision);
  valid = false;
  await a.finish(lease, false);
  assert.equal(a.snapshot().selectedRuntimeId, 'pi');
  assert.equal(a.snapshot().recovery.runtimeId, 'fixture');
  await assert.rejects(a.begin('next', 'prompt'));
  await a.confirm(a.snapshot().revision);
  assert.equal(a.snapshot().recovery, undefined);
  assert.equal(a.snapshot().phase, 'failed');
});

test('handoff transfers verified query facts, never raw, cross-workspace or unknown values', () => {
  const query = { dimension: 'date', granularity: 'year', filterColumn: 'weather', title: 'RAW_CANARY', path: '/secret' };
  const columns = [{ name: 'date', type: 'DATE' }, { name: 'weather', type: 'VARCHAR' }];
  const current = { workspaceId: 'a', analysisKey: 'a'.repeat(64), completed: 'updated-canvas' };
  const old = { ...current, analysisKey: 'b'.repeat(64) };
  const material = buildHandoff({ workspaceId: 'a', analysisKey: current.analysisKey, panel: { query, selection: 'SAMPLE_CANARY' },
    columns, turns: [{ ...current, workspaceId: 'b' }, old, { workspaceId: 'a', completed: 'updated-canvas' }, current],
    summary: { ...old, goal: 'continue-analysis', todo: 'answer-request' } });
  assert.deepEqual(material, { version: 1, canvas: { dimension: 'date', granularity: 'year', filterColumn: 'weather' },
    turns: [{ completed: 'updated-canvas' }] });
  assert.deepEqual(validateHandoff(material), material);
  const legacy = buildHandoff({ workspaceId: 'a', analysisKey: current.analysisKey, panel: { query }, columns,
    turns: [{ workspaceId: 'a', completed: 'updated-canvas' }],
    summary: { workspaceId: 'a', completed: 'updated-canvas', goal: 'continue-analysis', todo: 'answer-request' } });
  assert.equal(legacy.turns, undefined);
  assert.equal(legacy.summary, undefined);
  const relatedSummary = { ...current, goal: 'continue-analysis', todo: 'answer-request' };
  assert.deepEqual(buildHandoff({ workspaceId: 'a', analysisKey: current.analysisKey, panel: { query },
    columns, summary: relatedSummary }).summary,
  { goal: 'continue-analysis', completed: 'updated-canvas', todo: 'answer-request' });
  assert.throws(() => validateHandoff({ ...material, canvas: { dimension: 'x'.repeat(2048) } }));
  assert.throws(() => validateHandoff({ ...material, path: '/secret' }));
});

test('analysis provenance changes with the data revision or query and never appears on the wire', () => {
  const query = { dimension: 'date', granularity: 'year' };
  const first = canvasAnalysisKey({ stamp: 'original' }, query);
  assert.notEqual(first, canvasAnalysisKey({ stamp: 'replacement' }, query));
  assert.notEqual(first, canvasAnalysisKey({ stamp: 'original' }, { ...query, granularity: 'month' }));
  assert.equal(canvasAnalysisKey({}, query), undefined);
  const material = buildHandoff({ workspaceId: 'a', analysisKey: first, panel: { query }, columns: [{ name: 'date', type: 'DATE' }],
    turns: [{ workspaceId: 'a', analysisKey: first, completed: 'updated-canvas' }] });
  assert.doesNotMatch(JSON.stringify(material), /analysisKey|stamp/);
  assert.deepEqual(material.turns, [{ completed: 'updated-canvas' }]);
});

test('incompatible Canvas schema omits the entire query rather than replacing SUM with COUNT', () => {
  const query = { dimension: 'month', granularity: 'month', metric: 'orders', aggregation: 'sum', filterColumn: 'region' };
  const typed = (name, type) => ({ name, type });
  const month = typed('month', 'DATE');
  const orders = typed('orders', 'DECIMAL(12,2)');
  const region = typed('region', 'VARCHAR');
  const build = columns => buildHandoff({ workspaceId: 'a', panel: { query }, columns });
  for (const columns of [
    [month, region],
    [month, typed('orders', 'VARCHAR'), region],
    [typed('month', 'VARCHAR'), orders, region],
    [month, orders],
    [month, orders, typed('region', 'VARCHAR[]')],
  ]) assert.deepEqual(build(columns), { version: 1 });
  assert.deepEqual(build([month, orders, region]).canvas, query);
  assert.deepEqual(buildHandoff({ workspaceId: 'a', panel: { query: { dimension: 'month' } }, columns: [month] }).canvas,
    { dimension: 'month' });
  assert.deepEqual(buildHandoff({ workspaceId: 'a', panel: { query: { dimension: 'month', aggregation: 'avg' } }, columns: [month] }),
    { version: 1 });
});

test('controlled binding records only received CLI input and orders summary before tools', async () => {
  const fixture = createControlledRuntime();
  const operations = [];
  const handoff = { version: 1, canvas: { dimension: 'date' } };
  const agent = fixture.cli.open({ current: () => true, handoff,
    onCliInput: input => operations.push(['cli', input]), acceptSummary: input => operations.push(['summary', input]),
    dashboard: input => operations.push(['dashboard', input]), onText: text => operations.push(['answer', text]),
  });
  assert.equal(fixture.controls.count(), 0);
  await agent.prompt('next');
  assert.equal(fixture.controls.count(), 1);
  assert.deepEqual(operations.map(([phase]) => phase), ['cli', 'summary', 'dashboard', 'answer']);
  assert.deepEqual(operations[0][1], { text: 'next', handoff });
});

test('evidence keeps request association and does not infer provider delivery from CLI', () => {
  const evidence = createEvidence(() => {});
  const lease = { workspaceId: 'a', turnId: 'id', bindingEpoch: 1, runtimeId: 'fixture' };
  evidence.record(lease, 'cli', { handoff: { version: 1 } });
  assert.equal(evidence.snapshot().requests[0].status, null);
  const id = evidence.record(lease, 'provider', { model: 'test', headers: { authorization: 'SECRET' }, session_id: 'INTERNAL' });
  evidence.response(lease, id, 200);
  assert.equal(evidence.snapshot().requests[1].status, 200);
  assert.doesNotMatch(JSON.stringify(evidence.snapshot()), /SECRET|INTERNAL/);
  assert.equal(evidence.snapshot().requests.length, 2);
  const next = { ...lease, turnId: 'next', bindingEpoch: 2, runtimeId: 'pi' };
  evidence.record(next, 'provider', { model: 'test' });
  evidence.response(lease, id, 500);
  assert.equal(evidence.snapshot().requests[0].status, null);
  assert.equal(evidence.snapshot().requests.length, 1);
});

for (const choice of ['once', 'deny', 'always']) {
  test(`approval ${choice} keeps the old binding through tool and local settlement`, async t => {
    const folder = await mkdtemp(join(tmpdir(), 'scenix-handoff-'));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const old = join(folder, 'legacy');
    await writeFile(old, 'allow-all');
    let approval;
    let requests = 0;
    const a = createRuntimeState({ workspaceId: 'a', available: async () => true, save: async () => {}, publish() {} });
    const gate = createPermissions({ path: join(folder, 'new-binding'), current: a.current, publish(event) {
      if (event.type === 'approval' && event.approval) approval = event.approval;
      if (event.phase) a.setPhase(lease, event.phase);
    } });
    const lease = await a.begin('approval-turn', 'prompt');
    assert.equal(a.snapshot().phase, 'queued');
    a.setPhase(lease, 'running');
    const started = gate.request('fixture', lease).then(() => true, () => false);
    while (!approval) await new Promise(resolve => setImmediate(resolve));
    assert.equal(a.snapshot().phase, 'awaiting');
    await a.select('fixture', a.snapshot().revision);
    // The current option cancels the deferred intent without answering approval.
    await a.select('pi', a.snapshot().revision);
    assert.equal(a.snapshot().pendingRuntimeId, undefined);
    await a.select('fixture', a.snapshot().revision);
    await assert.rejects(gate.decide({ id: 'another-workspace', choice }));
    assert.equal(gate.pending, 1);
    assert.equal(a.snapshot().selectedRuntimeId, 'pi');
    await gate.decide({ id: approval.id, choice });
    await assert.rejects(gate.decide({ id: approval.id, choice }));
    assert.equal(await started, choice !== 'deny');
    assert.equal(await gate.trusted(), choice === 'always');
    assert.equal(a.snapshot().selectedRuntimeId, 'pi');
    assert.equal(requests, 0);
    await a.finish(lease, true);
    assert.equal(a.snapshot().selectedRuntimeId, 'fixture');
    assert.equal(await readFile(old, 'utf8'), 'allow-all');
    const next = await a.begin('new-turn', 'prompt');
    if (a.current(next)) requests++;
    a.setPhase(lease, 'failed');
    await a.finish(lease, false);
    assert.equal(a.current(next), true);
    assert.equal(requests, 1);
  });
}

test('Pi SDK observes the real loopback requests, gates tools and never attaches disabled samples', { timeout: 12000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'scenix-handoff-pi-'));
  const requests = [];
  const plan = [
    ['csv_describe', {}],
    ['prepare_handoff', { goal: 'continue-analysis', completed: 'no-verified-result', todo: 'answer-request' }],
    ['csv_describe', {}],
  ];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const index = requests.push(JSON.parse(Buffer.concat(chunks))) - 1;
    const call = plan[index];
    const delta = call ? { role: 'assistant', tool_calls: [{ index: 0, id: `call${index}`, type: 'function',
      function: { name: call[0], arguments: JSON.stringify(call[1]) } }] } : { role: 'assistant', content: 'Analysis complete.' };
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const choice of [{ index: 0, delta, finish_reason: null }, { index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }]) {
      response.write(`data: ${JSON.stringify({ id: 'test', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [choice] })}\n\n`);
    }
    response.end('data: [DONE]\n\n');
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const modelsPath = join(directory, 'models.json');
  await writeFile(modelsPath, JSON.stringify({ providers: { fixture: { baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    api: 'openai-completions', apiKey: 'fixture-key', models: [{ id: 'fixture' }] } } }));
  const modelRuntime = await ModelRuntime.create({ modelsPath, authPath: join(directory, 'auth.json') });
  const binding = { agentDir: directory, modelRuntime, model: modelRuntime.getModel('fixture', 'fixture') };
  const evidence = createEvidence(() => {});
  const lease = { workspaceId: 'test', turnId: 'test', runtimeId: 'pi', bindingEpoch: 1 };
  let descriptions = 0;
  let summary;
  let answer = '';
  const agent = await openAgent({ cwd: directory, binding, sessionPath: join(directory, 'session.jsonl'),
    handoff: { version: 1, canvas: { dimension: 'date' } }, acceptSummary: value => { summary = summarySchema.parse(value); },
    csv: { describe: () => { descriptions++; return { columns: [{ name: 'date', type: 'DATE' }] }; },
      sample: () => assert.fail('samples are disabled') }, sampleEnabled: () => false,
    onText: delta => { answer += delta; }, onPayload: payload => evidence.record(lease, 'provider', payload),
    onResponse: (id, code) => evidence.response(lease, id, code),
  });
  try { await agent.prompt('USER_CANARY'); }
  finally { agent.dispose(); }
  assert.equal(answer, 'Analysis complete.');
  assert.equal(descriptions, 1);
  assert.equal(summary.completed, 'no-verified-result');
  assert.equal(requests.length, 4);
  assert.match(JSON.stringify(requests[1].messages.at(-1)), /先调用 prepare_handoff/);
  assert.match(JSON.stringify(requests[0].messages.at(-1)), /USER_CANARY/);
  const observed = evidence.snapshot().requests;
  assert.deepEqual(observed.map(item => item.status), [200, 200, 200, 200]);
  assert.deepEqual(JSON.parse(observed[0].body).messages, requests[0].messages);
  assert.doesNotMatch(JSON.stringify(observed), /fixture-key|sampleRows/);
});

test('approval storage failure keeps the request unresolved until an explicit decision', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'scenix-approval-error-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  let approval;
  const gate = createPermissions({ path: join(folder, 'missing-parent', 'policy'), publish(event) {
    if (event.type === 'approval') approval = event.approval;
  } });
  const result = gate.request('test').then(() => 'allowed', () => 'denied');
  while (!approval) await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(gate.decide({ id: approval.id, choice: 'always' }), { code: 'ENOENT' });
  assert.equal(gate.pending, 1);
  await gate.decide({ id: approval.id, choice: 'deny' });
  assert.equal(await result, 'denied');
  assert.equal(gate.pending, 0);
});

test('an unconfirmed external process after restart fails closed', async () => {
  const a = createRuntimeState({ workspaceId: 'a', stored: { selectedRuntimeId: 'fixture', bindingEpoch: 1,
    revision: 9, inFlight: true }, available: async () => true, save: async () => {}, publish() {} });
  assert.equal(a.snapshot().blocked, true);
  assert.equal((await a.select('pi', 9)).outcome, 'unavailable');
  await assert.rejects(a.begin('next', 'prompt'));
});

test('local writes defer selection and a failed switch does not change the binding', async () => {
  let reject = true;
  const a = createRuntimeState({ workspaceId: 'a', available: async () => true, save: async value => {
    if (value.selectedRuntimeId === 'fixture' && reject) throw new Error('synthetic write error');
  }, publish() {} });
  await a.beginLocal();
  assert.equal((await a.select('fixture', a.snapshot().revision)).outcome, 'deferred');
  assert.equal(a.snapshot().selectedRuntimeId, 'pi');
  await a.finishLocal();
  assert.equal(a.snapshot().recovery.reason, 'failed');
  reject = false;
  assert.equal((await a.select('fixture', a.snapshot().revision)).outcome, 'applied');
});
