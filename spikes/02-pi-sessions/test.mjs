import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';

const projects = ['alpha', 'beta', 'gamma'];

function reply(response, project, toolCall) {
  const delta = toolCall
    ? {
      role: 'assistant',
      tool_calls: [{
        index: 0,
        id: 'read_' + project,
        type: 'function',
        function: { name: 'project_marker', arguments: '{}' },
      }],
    }
    : { role: 'assistant', content: 'completed:' + project };
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const choice of [
    { index: 0, delta, finish_reason: null },
    { index: 0, delta: {}, finish_reason: toolCall ? 'tool_calls' : 'stop' },
  ]) {
    response.write('data: ' + JSON.stringify({
      id: 'completion-' + project,
      object: 'chat.completion.chunk',
      created: 1,
      model: 'fixture',
      choices: [choice],
    }) + '\n\n');
  }
  response.end('data: [DONE]\n\n');
}

function memory() {
  const { rss, heapUsed } = process.memoryUsage();
  return { rssMiB: Number((rss / 2 ** 20).toFixed(1)), heapMiB: Number((heapUsed / 2 ** 20).toFixed(1)) };
}

test('three Pi sessions overlap, retain their own working context, and cancel independently', { timeout: 20000 }, async t => {
  const { openSession } = await import('./session.mjs');
  const base = await mkdtemp(join(tmpdir(), 'scenix-sessions-'));
  const sessions = [];
  const traces = new Map(projects.map(project => [project, {
    requests: [],
    secondRequest: Promise.withResolvers(),
    finish: Promise.withResolvers(),
  }]));
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const { messages } = JSON.parse(Buffer.concat(chunks));
    const project = JSON.stringify(messages.find(message => message.role === 'user').content)
      .match(/project:(alpha|beta|gamma)/)[1];
    const trace = traces.get(project);
    trace.requests.push(messages);
    const isFirst = trace.requests.length === 1;
    if (!isFirst) {
      trace.secondRequest.resolve();
      await trace.finish.promise;
    }
    if (!response.destroyed) reply(response, project, isFirst);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(async () => {
    for (const session of sessions) session.dispose();
    for (const trace of traces.values()) trace.finish.resolve();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(base, { recursive: true });
  });

  const agentDir = join(base, 'agent');
  await mkdir(agentDir);
  const modelsPath = join(agentDir, 'models.json');
  await writeFile(modelsPath, JSON.stringify({
    providers: {
      fixture: {
        baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
        api: 'openai-completions',
        apiKey: 'fixture-key',
        models: [{ id: 'fixture' }],
      },
    },
  }));
  const beforeRuntime = memory();
  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, 'auth.json'),
    modelsPath,
  });
  const model = modelRuntime.getModel('fixture', 'fixture');
  assert.ok(model);
  const beforeSessions = memory();

  for (const project of projects) {
    const cwd = join(base, project);
    await mkdir(cwd);
    await writeFile(join(cwd, 'marker.txt'), 'marker:' + project);
    sessions.push(await openSession({ cwd, agentDir, modelRuntime, model }));
  }
  assert.equal(new Set(sessions.map(session => session.sessionId)).size, 3);
  const idle = memory();
  const startedAt = performance.now();
  const turns = sessions.map((session, index) => session.prompt('project:' + projects[index]));
  await Promise.all(projects.map((project, index) => Promise.race([
    traces.get(project).secondRequest.promise,
    turns[index].then(() => {
      const last = sessions[index].messages.at(-1);
      throw new Error(`Session ${project} ended before the second request: ${last.errorMessage ?? last.stopReason}`);
    }),
  ])));
  const overlappingMs = Math.round(performance.now() - startedAt);
  const threeActive = memory();

  for (const [index, project] of projects.entries()) {
    assert.equal(sessions[index].isStreaming, true);
    const sent = traces.get(project).requests[1];
    const toolResults = sent.filter(message => message.role === 'tool');
    assert.equal(toolResults.length, 1);
    assert.match(JSON.stringify(toolResults[0].content), new RegExp('marker:' + project));
    assert.equal(toolResults[0].tool_call_id, 'read_' + project);
    for (const other of projects.filter(name => name !== project)) {
      assert.doesNotMatch(JSON.stringify(sent), new RegExp('(project|marker):' + other));
    }
  }

  await sessions[0].abort();
  await turns[0];
  assert.equal(sessions[0].messages.at(-1).stopReason, 'aborted');
  for (const [index, project] of [[1, 'beta'], [2, 'gamma']]) {
    assert.equal(sessions[index].isStreaming, true);
    traces.get(project).finish.resolve();
  }
  await Promise.all(turns.slice(1));
  assert.equal(sessions[1].getLastAssistantText(), 'completed:beta');
  assert.equal(sessions[2].getLastAssistantText(), 'completed:gamma');
  t.diagnostic(JSON.stringify({
    pid: process.pid,
    node: process.version,
    platform: process.platform + '-' + process.arch,
    overlappingMs,
    beforeRuntime,
    beforeSessions,
    idle,
    threeActive,
    settled: memory(),
  }));
});
