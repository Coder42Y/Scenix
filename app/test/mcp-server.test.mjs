import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startToolServer } from '../src/mcp-server.mjs';
import { createTools } from '../src/tools.mjs';
import { CsvError } from '../src/csv-runtime.mjs';

function fakeHandlers(log = []) {
  return {
    csv: {
      describe: async () => ({ rowCount: 3, columns: [{ name: 'city', type: 'VARCHAR' }] }),
      sample: async () => [{ city: 'a' }],
    },
    render: messages => log.push(['render', messages.length]),
    dashboard: async query => {
      log.push(['dashboard', query.dimension]);
      return 3;
    },
    exportDashboard: async () => 'out.csv',
    sampleEnabled: () => false,
  };
}

async function connect(url, headers) {
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  return client;
}

test('a runtime connects with its session token and uses the shared tools', async t => {
  const log = [];
  const server = await startToolServer();
  t.after(() => server.close());
  const session = server.addSession(createTools(fakeHandlers(log)));

  const client = await connect(session.url, session.headers);
  t.after(() => client.close());

  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['a2ui_render', 'csv_dashboard', 'csv_describe', 'export_dashboard_csv']);
  assert.ok(tools.find(tool => tool.name === 'csv_dashboard').inputSchema.required.includes('dimension'));

  const described = await client.callTool({ name: 'csv_describe', arguments: {} });
  assert.match(described.content[0].text, /"rowCount":3/);

  const shown = await client.callTool({ name: 'csv_dashboard', arguments: { title: 't', dimension: 'city' } });
  assert.match(shown.content[0].text, /共 3 个分组/);
  assert.deepEqual(log, [['dashboard', 'city']]);
});

test('a tool error comes back as a repairable error result, not a crash', async t => {
  const handlers = fakeHandlers();
  handlers.dashboard = async () => { throw new CsvError('列 x 不存在', 'CSV 没有指定的列。请查看数据结构后重试。'); };
  const server = await startToolServer();
  t.after(() => server.close());
  const session = server.addSession(createTools(handlers));
  const client = await connect(session.url, session.headers);
  t.after(() => client.close());

  const result = await client.callTool({ name: 'csv_dashboard', arguments: { title: 't', dimension: 'x' } });
  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, 'CSV 没有指定的列。请查看数据结构后重试。');

  const invalid = await client.callTool({ name: 'csv_dashboard', arguments: { title: 't' } });
  assert.equal(invalid.isError, true);
});

test('the dashboard-shown guard holds until the turn ends', async t => {
  const tools = createTools(fakeHandlers());
  const server = await startToolServer();
  t.after(() => server.close());
  const session = server.addSession(tools);
  const client = await connect(session.url, session.headers);
  t.after(() => client.close());

  await client.callTool({ name: 'csv_dashboard', arguments: { title: 't', dimension: 'city' } });
  const repeated = await client.callTool({ name: 'a2ui_render', arguments: { messages: [{}] } });
  assert.equal(repeated.isError, true);
  assert.match(repeated.content[0].text, /仪表盘已经显示/);

  tools.endTurn();
  const next = await client.callTool({ name: 'a2ui_render', arguments: { messages: [{}] } });
  assert.notEqual(next.isError, true);
});

test('requests without the right token, or for a closed session, are refused', async t => {
  const server = await startToolServer();
  t.after(() => server.close());
  const session = server.addSession(createTools(fakeHandlers()));

  const post = (url, headers) => fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal((await post(session.url, {})).status, 401);
  assert.equal((await post(session.url, { authorization: 'Bearer wrong' })).status, 401);
  assert.equal((await post(session.url.replace(/\/mcp\/[^/]+$/, '/mcp/unknown'), session.headers)).status, 404);
  assert.equal((await post(session.url, session.headers)).status, 200);

  session.close();
  assert.equal((await post(session.url, session.headers)).status, 404);
});

test('the server only listens on the loopback interface', async t => {
  const server = await startToolServer();
  t.after(() => server.close());
  assert.match(server.address, /^http:\/\/127\.0\.0\.1:\d+$/);
});
