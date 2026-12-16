import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import Value from 'typebox/value';

const routePattern = /^\/mcp\/([0-9a-f-]{36})$/;

function toolError(text) {
  return { isError: true, content: [{ type: 'text', text }] };
}

function describeInvalid(schema, args) {
  const first = [...Value.Errors(schema, args)][0];
  return `参数不正确：${first ? `${first.instancePath || '(根)'} ${first.message}` : '格式错误'}。`;
}

function sameToken(expected, header) {
  const actual = Buffer.from(String(header ?? '').replace(/^Bearer /, ''));
  const wanted = Buffer.from(expected);
  return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}

// 每个 MCP 请求单独创建 Server（无状态），工具来自 createTools 的返回值。
function serveTools({ tools, safeErrors = false }) {
  const server = new Server({ name: 'scenix', version: '1' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map(({ name, description, parameters }) => ({ name, description, inputSchema: parameters })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const tool = tools.find(candidate => candidate.name === params.name);
    if (!tool) return toolError(safeErrors ? '工具不可用。' : `没有名为 ${params.name} 的工具。`);
    const args = params.arguments ?? {};
    if (!Value.Check(tool.parameters, args)) return toolError(safeErrors ? '工具参数不正确。' : describeInvalid(tool.parameters, args));
    try {
      const { text, sample } = await tool.execute(args);
      const content = [{ type: 'text', text }];
      // MCP 工具结果会直接发给模型，用户启用的样本只能跟在结果后面。
      if (sample) content.push({ type: 'text', text: JSON.stringify(sample) });
      return { content };
    } catch (failure) {
      return toolError(failure.message);
    }
  });
  return server;
}

// 在本机回环地址上提供 MCP（streamable HTTP）。每个会话有独立路径和令牌，其他进程拿不到。
export async function startToolServer() {
  const sessions = new Map();
  const http = createServer(async (request, response) => {
    const route = routePattern.exec(request.url ?? '');
    const session = route && sessions.get(route[1]);
    if (!session) return reply(response, 404);
    if (!sameToken(session.token, request.headers.authorization)) return reply(response, 401);
    if (request.method !== 'POST') return reply(response, 405);

    const server = serveTools(session.toolset);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    response.on('close', () => {
      // Only authenticated requests reach here. A successfully finished HTTP
      // response does not end a turn; an interrupted request revokes its tools.
      if (!response.writableFinished) session.onDisconnect?.();
      transport.close();
      server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(request, response);
  });
  await new Promise((resolve, reject) => {
    http.once('error', reject);
    http.listen(0, '127.0.0.1', resolve);
  });
  const address = `http://127.0.0.1:${http.address().port}`;

  return {
    address,
    addSession(toolset, { onDisconnect } = {}) {
      const id = randomUUID();
      const token = randomBytes(24).toString('hex');
      sessions.set(id, { token, toolset, onDisconnect });
      return {
        url: `${address}/mcp/${id}`,
        token,
        headers: { authorization: `Bearer ${token}` },
        close: () => sessions.delete(id),
      };
    },
    close: () => new Promise(resolve => {
      sessions.clear();
      http.closeAllConnections();
      http.close(resolve);
    }),
  };
}

function reply(response, status) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ error: status }));
}
