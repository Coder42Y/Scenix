import assert from 'node:assert/strict';
import test from 'node:test';

async function setup(discover) {
  const { createRuntimeDiscoveryHandler } = await import('../src/runtime-discovery.mjs');
  const mainFrame = { url: 'file:///Scenix/index.html' };
  const sender = { mainFrame };
  const handler = createRuntimeDiscoveryHandler({ webContents: sender, pageUrl: mainFrame.url, discover });
  return { sender, mainFrame, handler };
}

test('runtime discovery rejects foreign windows, subframes and navigation before probing', async () => {
  let calls = 0;
  const { sender, mainFrame, handler } = await setup(async () => { calls++; return []; });
  await assert.rejects(async () => handler({ sender: { mainFrame }, senderFrame: mainFrame }));
  await assert.rejects(async () => handler({ sender, senderFrame: { url: mainFrame.url } }));
  await assert.rejects(async () => handler({ sender, senderFrame: null }));
  mainFrame.url = 'file:///different.html';
  await assert.rejects(async () => handler({ sender, senderFrame: mainFrame }));
  assert.equal(calls, 0);
});

test('trusted discovery returns only public fields and shares concurrent probes', async () => {
  const probe = Promise.withResolvers();
  let calls = 0;
  const { sender, mainFrame, handler } = await setup(() => { calls++; return probe.promise; });
  const first = handler({ sender, senderFrame: mainFrame });
  const second = handler({ sender, senderFrame: mainFrame });
  probe.resolve([{ id: 'codex', label: 'Codex', version: '0.173.0', status: 'ready', executable: '/private/bin/codex' }]);
  for (const request of [first, second]) {
    assert.deepEqual(await request, [{ id: 'codex', label: 'Codex', version: '0.173.0', status: 'ready' }]);
  }
  assert.equal(calls, 1);
});
