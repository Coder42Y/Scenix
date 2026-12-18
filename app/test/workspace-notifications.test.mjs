import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createPermissions, createRunQueue } from '../src/project-runtime.mjs';
import { notifyWorkspacePhase } from '../src/workspace-notifications.mjs';

function fixture({ supported = true, fail = false } = {}) {
  const project = { id: 'alpha', label: 'Alpha' };
  const shown = [];
  const effects = [];
  let destroyed = false;
  class Notification extends EventEmitter {
    static isSupported() { return supported; }
    constructor(options) {
      super();
      this.options = options;
    }
    show() {
      if (fail) throw new Error('system notification unavailable');
      shown.push(this);
    }
  }
  const window = {
    isDestroyed: () => destroyed,
    show: () => effects.push('show'),
    focus: () => effects.push('focus'),
  };
  return {
    shown,
    effects,
    destroy: () => { destroyed = true; },
    emit: (active, event) => notifyWorkspacePhase({ Notification, window, active, project, event, send: message => effects.push(message) }),
  };
}

const awaiting = { type: 'phase', phase: 'awaiting' };

test('a background approval notification click only shows and activates the originating workspace', () => {
  const { emit, effects, shown } = fixture();
  emit('beta', awaiting);
  assert.equal(shown.length, 1);
  assert.deepEqual(shown[0].options, { title: 'Scenix · Alpha', body: '有一项操作等待审批' });
  assert.deepEqual(effects, []);
  shown[0].emit('click');
  assert.deepEqual(effects, ['show', 'focus', { type: 'activate', workspaceId: 'alpha' }]);
});

test('foreground approvals, unrelated events and unavailable notifications do not navigate', () => {
  const { emit, effects, shown } = fixture();
  emit('alpha', awaiting);
  emit('beta', { type: 'approval' });
  emit('beta', { type: 'phase', phase: 'running' });
  assert.deepEqual(shown, []);
  assert.deepEqual(effects, []);
  const unavailable = fixture({ supported: false });
  unavailable.emit('beta', awaiting);
  assert.deepEqual(unavailable.shown, []);
  assert.deepEqual(unavailable.effects, []);
});

test('a synchronously failed system delivery does not throw into the approval publisher', () => {
  const { emit, effects } = fixture({ fail: true });
  assert.doesNotThrow(() => emit('beta', awaiting));
  assert.deepEqual(effects, []);
});

test('a notification click cannot release a workflow waiting for explicit approval', { timeout: 2000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'scenix-notification-'));
  t.after(() => rm(dir, { recursive: true }));
  const { emit, shown, effects } = fixture();
  const queue = createRunQueue(3);
  let ready = Promise.withResolvers();
  const alpha = createPermissions({ path: join(dir, 'alpha-policy'), publish(event) {
    emit('beta', event);
    if (event.type === 'approval' && event.approval) ready.resolve(event.approval.id);
  } });
  const beta = createPermissions({ path: join(dir, 'beta-policy'), publish() {} });
  const exportFile = name => queue.run(async () => {
    await alpha.request('导出仪表盘');
    await writeFile(join(dir, name), 'count\n1\n');
  });
  t.after(() => alpha.close());

  const denied = exportFile('denied.csv');
  const denial = assert.rejects(denied, /拒绝/);
  const first = await ready.promise;
  assert.equal(await queue.run(async () => 'B completed'), 'B completed');
  shown[0].emit('click');
  assert.deepEqual(effects.at(-1), { type: 'activate', workspaceId: 'alpha' });
  assert.deepEqual(await readdir(dir), []);
  await assert.rejects(beta.decide({ id: first, choice: 'once' }), /已结束/);
  await alpha.decide({ id: first, choice: 'deny' });
  await denial;
  assert.deepEqual(await readdir(dir), []);

  ready = Promise.withResolvers();
  const allowed = exportFile('allowed.csv');
  await alpha.decide({ id: await ready.promise, choice: 'once' });
  await allowed;
  assert.deepEqual(await readdir(dir), ['allowed.csv']);
  assert.equal(await alpha.trusted(), false);
  assert.equal(await beta.trusted(), false);
});

test('dismissing a notification or clicking after the workspace window is destroyed does not navigate', () => {
  const { emit, destroy, shown, effects } = fixture();
  emit('beta', awaiting);
  shown[0].emit('close');
  assert.deepEqual(effects, []);
  emit('beta', awaiting);
  destroy();
  shown[1].emit('click');
  assert.deepEqual(effects, []);
});
