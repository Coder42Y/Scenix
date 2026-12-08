import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openAgent } from '../src/agent.mjs';
import { createBuiltinOnboarding } from '../src/builtin-onboarding.mjs';
import { createCredentialStore } from '../src/credential-store.mjs';
import { createOnboarding } from '../src/onboarding.mjs';

test('API-key verification uses authenticated model listing without sending a prompt or following redirects', async () => {
  const captured = [];
  const signal = new AbortController().signal;
  const builtin = createBuiltinOnboarding({ fetchImpl: async (url, options) => {
    captured.push({ url, options });
    return Response.json({ data: [{ id: 'gpt-4.1-mini' }, { id: 'not-in-sdk-catalog' }] });
  } });
  const credential = await builtin.authenticate({ type: 'api_key', provider: 'openai', key: 'test-only' }, signal);
  assert.deepEqual(credential.modelIds, ['gpt-4.1-mini']);
  assert.deepEqual((await builtin.models('openai', credential)).map(({ id, levels }) => [id, levels]), [['gpt-4.1-mini', ['off']]]);
  assert.deepEqual(captured, [{ url: 'https://api.openai.com/v1/models', options: {
    signal, redirect: 'error', headers: { Authorization: 'Bearer test-only' },
  } }]);
});

test('API-key rejection never returns a credential or surfaces an upstream body', async () => {
  const builtin = createBuiltinOnboarding({ fetchImpl: async () => new Response('upstream echo test-only', { status: 401 }) });
  await assert.rejects(builtin.authenticate({ type: 'api_key', provider: 'openai', key: 'test-only' }, new AbortController().signal),
    failure => !failure.message.includes('test-only'));
});

test('restored API key, model and thinking reach the actual Pi request and response handlers', async t => {
  const agentDir = await mkdtemp(join(tmpdir(), 'scenix-builtin-flow-'));
  t.after(() => rm(agentDir, { recursive: true, force: true }));
  const credential = 'scenix-unit-credential';
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const request = new Request(input, init);
    assert.equal(new URL(request.url).origin, 'https://api.openai.com');
    requests.push({ path: new URL(request.url).pathname, auth: request.headers.get('authorization'),
      body: request.body ? await request.json() : undefined });
    if (request.method === 'GET') return Response.json({ data: [{ id: 'gpt-5-mini' }] });
    const item = { id: 'msg_1', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '收到', annotations: [] }] };
    const events = [
      { type: 'response.created', response: { id: 'resp_1' } },
      { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } },
      { type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: '收到' },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id: 'resp_1', status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 1, total_tokens: 11 } } },
    ];
    return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  });
  const builtin = createBuiltinOnboarding({ agentDir });
  const credentials = createCredentialStore({ path: join(agentDir, 'credentials.json'), cipher: {
    encrypt: text => Buffer.from(text).reverse(), decrypt: data => Buffer.from(data).reverse().toString(),
  } });
  const setup = () => createOnboarding({ path: join(agentDir, 'setup.json'), credentials, builtin, discover: async () => [] });
  const wizard = await setup();
  await wizard.authenticate({ type: 'api_key', provider: 'openai', key: credential });
  await wizard.finish({ runtimes: [{ id: 'builtin', model: 'gpt-5-mini', effort: 'high' }], diskAccess: 'deny' });
  const restored = await setup();
  assert.equal((await restored.status()).ready, true);
  const sessionPath = join(agentDir, 'session.jsonl');
  const chunks = [];
  const payloads = [];
  const session = await openAgent({ cwd: agentDir, binding: await builtin.bind(restored.binding('builtin')), sessionPath,
    onText: delta => chunks.push(delta), onPayload: body => payloads.push(body), onResponse: () => {} });
  t.after(() => session.dispose());
  await session.prompt('回复一句确认');
  assert.equal(chunks.join(''), '收到');
  assert.deepEqual(requests.map(item => [item.path, item.auth]), [['/v1/models', `Bearer ${credential}`], ['/v1/responses', `Bearer ${credential}`]]);
  assert.equal(requests[1].body.model, 'gpt-5-mini');
  assert.equal(requests[1].body.reasoning.effort, 'high');
  assert.ok(payloads.length > 0);
  assert.ok(!payloads.join('').includes(credential));
  assert.ok(!(await readFile(sessionPath, 'utf8')).includes(credential));
});
