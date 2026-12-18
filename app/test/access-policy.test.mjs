import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApprovalLifetime, createPermissions, writeApprovedExport } from '../src/project-runtime.mjs';
import { accessPolicies, defaultAccessPolicy, supportedPolicies, resolvePolicy } from '../src/access-policy.mjs';
import { runJsonLines } from '../src/runtimes/process.mjs';
import { observedCodexChild } from './fixtures/observed-codex-child.mjs';

test('three policies exist and the default is the safest one', () => {
  assert.deepEqual(accessPolicies.map(policy => policy.id), ['ask', 'allow', 'deny']);
  assert.equal(defaultAccessPolicy, 'ask');
  assert.ok(accessPolicies.every(policy => policy.label && policy.description));
});

test('each runtime declares which policies it can really enforce', () => {
  assert.deepEqual(supportedPolicies('claude-code'), ['ask', 'allow', 'deny']);
  assert.deepEqual(supportedPolicies('pi'), ['ask', 'allow', 'deny']);
  assert.deepEqual(supportedPolicies('codex'), ['allow']);
  assert.deepEqual(supportedPolicies('unknown'), []);
});

test('an unsupported choice falls back to the closest supported one, never to a looser one silently', () => {
  assert.deepEqual(resolvePolicy('claude-code', 'deny'), { policy: 'deny', downgraded: false });
  assert.deepEqual(resolvePolicy('codex', 'allow'), { policy: 'allow', downgraded: false });
  // Codex 做不到询问或拒绝：必须明确告诉调用方它被放宽了。
  assert.deepEqual(resolvePolicy('codex', 'deny'), { policy: 'allow', downgraded: true });
  assert.deepEqual(resolvePolicy('codex', 'ask'), { policy: 'allow', downgraded: true });
  assert.throws(() => resolvePolicy('unknown', 'ask'), /不支持/);
  assert.throws(() => resolvePolicy('claude-code', 'sometimes'), /磁盘访问/);
});

test('isolated approval deadline is enforced at the boundary even before its timer runs', () => {
  let now = 0;
  let stops = 0;
  const scope = createApprovalLifetime({ now: () => now, timeoutMs: 100,
    schedule: () => () => {}, onStop: () => { stops++; } });
  scope.start();
  now = 99;
  scope.check();
  scope.start();
  now = 100;
  assert.throws(scope.check, /结束/);
  scope.stop();
  assert.equal(stops, 1);
});

test('the independent process assertion rejects approval revocation observed only after exit', { timeout: 6000 }, async t => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'scenix-child-observer-test-'));
  const child = await observedCodexChild(dir);
  t.after(async () => {
    try { await child.release(); } finally { await rm(dir, { recursive: true, force: true }); }
  });
  const ready = Promise.withResolvers();
  const { result } = runJsonLines({ executable: process.execPath, args: [child.launcher], cwd: dir, stdin: '',
    onEvent(event) { child.identify(event.item.text); ready.resolve(); },
    conclude({ code }) { assert.equal(code, 0); },
  });
  void result.catch(() => {});
  await Promise.race([ready.promise, result.then(() => assert.fail('child exited before readiness'))]);
  const beforeExit = child.alive();
  child.requireAlive(beforeExit);
  await child.release();
  await child.waitForExit();
  // Simulate recording revocation after exit; the same guard used by the
  // integration cases must fail even if a workspace promise has not settled.
  const afterExit = child.alive();
  assert.throws(() => child.requireAlive(afterExit), /not revoked while the child was alive/);
  assert.throws(() => child.requireAlive(beforeExit), /exited before the late decision was rejected/);
  await result;
});

async function approvalFixture(t) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'scenix-approval-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'trust');
  const events = [];
  let pending;
  const permissions = createPermissions({ path, publish(event) {
    events.push(event);
    if (event.type === 'approval' && event.approval) pending.resolve(event.approval.id);
  } });
  let now = 0;
  let timer;
  let stops = 0;
  function turn() {
    pending = Promise.withResolvers();
    return createApprovalLifetime({ now: () => now, timeoutMs: 100,
      schedule(callback) { timer = callback; return () => {}; }, onStop() { stops++; } });
  }
  function exportCsv(lifetime, { resolveFolder, contents = () => 'group,total\na,2\n' } = {}) {
    lifetime.start();
    return writeApprovedExport({ permissions, project: { folder: dir, label: 'Synthetic' }, filename: 'synthetic.csv',
      contents, signal: lifetime.signal, checkActive: lifetime.check, resolveFolder });
  }
  return { dir, path, permissions, events, turn, exportCsv, pending: () => pending.promise,
    advance: ms => { now += ms; }, timer: () => timer(), stops: () => stops };
}

for (const at of [100, 101]) {
  for (const choice of ['once', 'always']) {
    test(`isolated ${choice} is rejected at ${at}ms with timer and runtime teardown both delayed`, async t => {
      const f = await approvalFixture(t);
      const lifetime = f.turn();
      const rejected = assert.rejects(f.exportCsv(lifetime), /结束|作废/);
      const id = await f.pending();
      f.advance(at);
      await assert.rejects(f.permissions.decide({ id, choice }), /结束|作废/);
      await rejected;
      f.timer();
      lifetime.stop();
      assert.equal(f.stops(), 1);
      assert.equal(f.events.filter(event => event.type === 'approval' && event.approval === null).length, 1);
      assert.equal(f.events.at(-1).phase, 'running');
      assert.deepEqual(await readdir(f.dir), []);
    });
  }
}

test('slow approval writes once; the next turn asks again and only its decision can deny it', async t => {
  const f = await approvalFixture(t);
  const first = f.turn();
  const exportOnce = f.exportCsv(first);
  const old = await f.pending();
  f.advance(99);
  await f.permissions.decide({ id: old, choice: 'once' });
  assert.equal(await exportOnce, 'synthetic.csv');
  first.stop(false);
  const next = f.turn();
  const denied = assert.rejects(f.exportCsv(next), /拒绝/);
  const id = await f.pending();
  assert.notEqual(id, old);
  await assert.rejects(f.permissions.decide({ id: old, choice: 'always' }), /结束/);
  await f.permissions.decide({ id, choice: 'deny' });
  await denied;
  assert.deepEqual(await readdir(f.dir), ['synthetic.csv']);
  assert.equal(await readFile(join(f.dir, 'synthetic.csv'), 'utf8'), 'group,total\na,2\n');
});

for (const ending of ['explicit cancel', 'host timer']) {
  test(`${ending} clears the pending decision before runtime teardown`, async t => {
    const f = await approvalFixture(t);
    const lifetime = f.turn();
    const rejected = assert.rejects(f.exportCsv(lifetime), /作废/);
    const id = await f.pending();
    if (ending === 'host timer') { f.advance(100); f.timer(); }
    else lifetime.stop();
    await rejected;
    await assert.rejects(f.permissions.decide({ id, choice: 'always' }), /结束/);
    assert.equal(f.stops(), 1);
    assert.deepEqual(await readdir(f.dir), []);
  });
}

test('host deadline blocks an approved export that is still checking its destination', async t => {
  const f = await approvalFixture(t);
  const lifetime = f.turn();
  const folder = Promise.withResolvers();
  const checking = Promise.withResolvers();
  const resolveFolder = () => { checking.resolve(); return folder.promise; };
  const denied = assert.rejects(f.exportCsv(lifetime, { resolveFolder }), /结束/);
  await f.permissions.decide({ id: await f.pending(), choice: 'once' });
  await checking.promise;
  f.advance(100);
  folder.resolve(f.dir);
  await denied;
  assert.deepEqual(await readdir(f.dir), []);
});

for (const policy of ['ask', 'allow-all']) {
  test(`isolated export requires fresh, one-time host approval under ${policy}`, async t => {
    const f = await approvalFixture(t);
    await writeFile(f.path, policy);
    const project = { folder: f.dir, label: 'Synthetic' };
    let writes = 0;
    const start = filename => writeApprovedExport({ permissions: f.permissions, project, filename, onceOnly: true,
      contents: () => { writes++; return 'group,total\na,2\n'; } });
    f.turn();
    const first = start('first.csv');
    void first.catch(() => {});
    await assert.rejects(Promise.race([f.pending().then(() => { throw new Error('waiting for approval'); }), first]), /waiting for approval/);
    const id = await f.pending();
    assert.equal(writes, 0);
    assert.deepEqual(await readdir(f.dir), ['trust']);
    assert.equal(f.events.find(event => event.approval?.id === id).approval.onceOnly, true);
    await assert.rejects(f.permissions.decide({ id, choice: 'always' }), /单次批准/);
    await f.permissions.decide({ id, choice: 'once' });
    assert.equal(await first, 'first.csv');
    await assert.rejects(f.permissions.decide({ id, choice: 'once' }), /结束/);
    f.turn();
    const denied = assert.rejects(start('second.csv'), /拒绝/);
    const next = await f.pending();
    assert.notEqual(next, id);
    assert.equal(writes, 1);
    await assert.rejects(f.permissions.decide({ id, choice: 'once' }), /结束/);
    await f.permissions.decide({ id: next, choice: 'deny' });
    await denied;
    assert.deepEqual((await readdir(f.dir)).sort(), ['first.csv', 'trust']);
    assert.equal(await readFile(f.path, 'utf8'), policy);
    assert.equal(f.events.some(event => event.type === 'trust'), false);
  });
}

test('an admitted export still rejects a changed directory and never overwrites existing output', async t => {
  const f = await approvalFixture(t);
  const changed = assert.rejects(f.exportCsv(f.turn(), { resolveFolder: async () => join(f.dir, 'other') }), /文件夹已经变更/);
  await f.permissions.decide({ id: await f.pending(), choice: 'once' });
  await changed;
  const existing = join(f.dir, 'synthetic.csv');
  await writeFile(existing, 'existing');
  const collision = assert.rejects(f.exportCsv(f.turn()), { code: 'EEXIST' });
  await f.permissions.decide({ id: await f.pending(), choice: 'once' });
  await collision;
  assert.equal(await readFile(existing, 'utf8'), 'existing');
});

test('an export and a persistent decision already committing settle once, without rollback', async t => {
  const f = await approvalFixture(t);
  const first = f.turn();
  const exportOnce = f.exportCsv(first, { contents() {
    queueMicrotask(() => { f.advance(1); f.timer(); });
    return 'group,total\na,2\n';
  } });
  f.advance(99);
  await f.permissions.decide({ id: await f.pending(), choice: 'once' });
  assert.equal(await exportOnce, 'synthetic.csv');
  assert.equal(first.signal.aborted, true);

  const next = f.turn();
  const denied = assert.rejects(f.exportCsv(next), /结束/);
  const id = await f.pending();
  f.advance(99);
  const saving = f.permissions.decide({ id, choice: 'always' });
  f.advance(1);
  f.timer();
  next.stop();
  await saving;
  await denied;
  await assert.rejects(f.permissions.decide({ id, choice: 'always' }), /结束/);
  assert.deepEqual((await readdir(f.dir)).sort(), ['synthetic.csv', 'trust']);
  assert.equal(await readFile(f.path, 'utf8'), 'allow-all');
  assert.equal(f.events.filter(event => event.type === 'trust').length, 1);
});
