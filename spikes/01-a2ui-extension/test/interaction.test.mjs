import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { basicCatalog } from '@a2ui/web_core/v0_9/basic_catalog';
import { _electron as electron } from 'playwright-core';

const appDir = fileURLToPath(new URL('../', import.meta.url));
const initialSurface = [
  { version: 'v0.9', createSurface: { surfaceId: 'demo', catalogId: basicCatalog.id } },
  {
    version: 'v0.9',
    updateComponents: {
      surfaceId: 'demo',
      components: [
        { id: 'root', component: 'Column', children: ['title', 'button'] },
        { id: 'title', component: 'Text', text: { path: '/title' } },
        { id: 'button', component: 'Button', child: 'label', action: { event: { name: 'suggest_title' } } },
        { id: 'label', component: 'Text', text: '为这组数据想个标题' },
      ],
    },
  },
  { version: 'v0.9', updateDataModel: { surfaceId: 'demo', path: '/title', value: '待命名仪表盘' } },
];

function respond(response, id, messages) {
  const delta = messages
    ? { role: 'assistant', tool_calls: [{
      index: 0,
      id: 'call_' + id,
      type: 'function',
      function: { name: 'a2ui_render', arguments: JSON.stringify({ messages }) },
    }] }
    : { role: 'assistant', content: '界面已更新。' };
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const choice of [
    { index: 0, delta, finish_reason: null },
    { index: 0, delta: {}, finish_reason: messages ? 'tool_calls' : 'stop' },
  ]) {
    response.write('data: ' + JSON.stringify({
      id: 'chatcmpl-' + id,
      object: 'chat.completion.chunk',
      created: 1,
      model: 'fixture',
      choices: [choice],
    }) + '\n\n');
  }
  response.end('data: [DONE]\n\n');
}

test('Pi shows a surface during the turn and updates it after an action in the same session', { timeout: 30000 }, async (t) => {
  const agentDir = await mkdtemp(join(tmpdir(), 'scenix-spike-'));
  const requests = [];
  const firstTurn = Promise.withResolvers();
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks)));
    const id = requests.length;
    if (id === 2) await firstTurn.promise;
    const update = [{
      version: 'v0.9',
      updateDataModel: { surfaceId: 'demo', path: '/title', value: '周度销售走势' },
    }];
    respond(response, id, [initialSurface, undefined, update][id - 1]);
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let app;
  t.after(async () => {
    firstTurn.resolve();
    try {
      if (app) await app.close();
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      await rm(agentDir, { recursive: true });
    }
  });

  await writeFile(join(agentDir, 'models.json'), JSON.stringify({
    providers: {
      fixture: {
        baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
        api: 'openai-completions',
        apiKey: 'fixture-key',
        models: [{ id: 'fixture' }],
      },
    },
  }));
  app = await electron.launch({
    cwd: appDir,
    args: [appDir, '--user-data-dir=' + join(agentDir, 'electron')],
    env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, SCENIX_PROVIDER: 'fixture', SCENIX_MODEL: 'fixture' },
    timeout: 10000,
  });
  const page = await app.firstWindow();
  await page.getByRole('button', { name: '生成演示面板' }).click();
  const initial = page.getByText('待命名仪表盘', { exact: true });
  await initial.waitFor({ timeout: 8000 });
  await page.getByText('执行中', { exact: true }).waitFor({ timeout: 2000 });
  const originalSurface = await initial.evaluateHandle(node => node.closest('[data-surface-id]'));
  firstTurn.resolve();

  await page.getByRole('button', { name: '为这组数据想个标题' }).click();
  const updated = page.getByText('周度销售走势', { exact: true });
  await updated.waitFor({ timeout: 8000 });
  assert.equal(await updated.evaluate((node, surface) => node.closest('[data-surface-id]') === surface, originalSurface), true);
  const forwarded = requests[2].messages;
  assert.equal(forwarded.some(message => message.role === 'assistant' && message.tool_calls?.[0]?.id === 'call_1'), true);
  assert.match(JSON.stringify(forwarded.at(-1).content), /suggest_title/);
  assert.match(JSON.stringify(forwarded.at(-1).content), /demo/);
});
