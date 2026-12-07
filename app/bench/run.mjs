// 无头基准：直接驱动 openAgent，不启动 Electron。用法：node bench/run.mjs [caseId ...]
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAgentDir, ModelRuntime } from '@earendil-works/pi-coding-agent';
import { instructions, openAgent } from '../src/agent.mjs';
import { dashboardQuery } from '../src/canvas-store.mjs';
import { coverageNote, dashboardTree } from '../src/catalog.mjs';
import { startToolServer } from '../src/mcp-server.mjs';
import { claudeRuntime } from '../src/runtimes/claude-code.mjs';
import { codexRuntime } from '../src/runtimes/codex.mjs';
import { createTools } from '../src/tools.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const script = join(root, 'runtime', 'csv.py');

// 与 src/csv-store.mjs 相同的协议。后者依赖 electron，这里直接调 uv。
function runCsv(request) {
  return new Promise((resolve, reject) => {
    const child = execFile('uv', ['run', '--script', script], { timeout: 45000, maxBuffer: 2 * 1024 * 1024 }, (error, output, stderr) => {
      if (error) return reject(new Error(stderr.trim() || error.message));
      resolve(JSON.parse(output));
    });
    child.stdin.end(JSON.stringify(request));
  });
}

async function createCsv(source, directory) {
  const database = join(directory, 'data.duckdb');
  const { profile } = await runCsv({ operation: 'import', database, source });
  return {
    describe: async () => profile,
    sample: () => runCsv({ operation: 'sample', database }),
    aggregate: (query, selected = null, includeOptions = false) => runCsv({ operation: 'aggregate', database, query, selected, includeOptions }),
  };
}

const cliRuntimes = {
  'claude-code': () => claudeRuntime({ executable: process.env.SCENIX_CLAUDE_PATH ?? '/opt/homebrew/bin/claude' }),
  codex: () => codexRuntime({ executable: process.env.SCENIX_CODEX_PATH ?? '/Users/kris/.local/bin/codex' }),
};

// 经本地 MCP 服务驱动 CLI runtime：工具与 Pi 路径是同一份定义。
async function runCli(handlers, directory, testCase, result) {
  const toolset = createTools(handlers);
  for (const tool of toolset.tools) {
    const execute = tool.execute;
    tool.execute = async args => {
      try {
        return await execute(args);
      } catch (failure) {
        result.toolErrors.push({ tool: tool.name, text: failure.message });
        throw failure;
      }
    };
  }
  const server = await startToolServer();
  const session = server.addSession(toolset);
  try {
    const turn = cliRuntimes[process.env.SCENIX_RUNTIME]().execute({
      prompt: testCase.prompt,
      cwd: directory,
      mcp: { url: session.url, token: session.token, headers: session.headers },
      systemPrompt: instructions,
      toolNames: toolset.tools.map(tool => tool.name),
      model: process.env.SCENIX_MODEL,
      onText: () => {},
    });
    result.answer = (await turn.result).text;
  } catch (failure) {
    result.error = failure.message;
  } finally {
    session.close();
    await server.close();
  }
}

async function runCase(binding, testCase) {
  const directory = await mkdtemp(join(tmpdir(), 'scenix-bench-'));
  const result = { id: testCase.id, queries: [], renders: 0, toolErrors: [], error: null };
  let session;
  try {
    const csv = await createCsv(join(root, 'bench', 'datasets', testCase.dataset), directory);
    const handlers = {
      csv,
      render: messages => {
        result.renders++;
        (result.rendered ??= []).push(messages);
      },
      dashboard: async input => {
        const query = dashboardQuery.parse(input);
        const { rows, options, total } = await csv.aggregate(query, null, true);
        // 存下真实产出的组件树和数据，报告里按 App 同一份 spec 重绘图表。
        result.queries.push({
          query, rows: rows.length, total, options, data: rows, note: coverageNote(query, rows.length, total),
          tree: dashboardTree(query, options, query.title),
        });
        return rows.length;
      },
      sampleEnabled: () => true,
    };
    if (process.env.SCENIX_RUNTIME) {
      await runCli(handlers, directory, testCase, result);
      return score(result, testCase.expect);
    }
    session = await openAgent({
      cwd: directory,
      binding,
      sessionPath: join(directory, 'session.jsonl'),
      ...handlers,
      onText: () => {},
      onPayload: () => {},
      onResponse: () => {},
    });
    await session.prompt(testCase.prompt);
    for (const message of session.messages) {
      if (message.role === 'toolResult' && message.isError) {
        result.toolErrors.push({ tool: message.toolName, text: message.content?.[0]?.text });
      }
    }
    const last = session.messages.at(-1);
    if (last?.role === 'assistant' && last.stopReason === 'error') result.error = last.errorMessage;
    result.answer = last?.role === 'assistant' ? last.content?.filter(part => part.type === 'text').map(part => part.text).join('') : undefined;
  } catch (error) {
    result.error = error.message;
  } finally {
    session?.dispose();
    await rm(directory, { recursive: true, force: true });
  }
  return score(result, testCase.expect);
}

// expect 里缺省的键不检查；null 表示必须缺省（如 metric 为 null 即计数）；数组表示任一即可。
function matches(actual, wanted) {
  if (wanted === null) return actual === undefined;
  return Array.isArray(wanted) ? wanted.includes(actual) : actual === wanted;
}

function score(result, expect) {
  const final = result.queries.at(-1);
  const columns = final && Object.entries(expect).every(([key, wanted]) => matches(final.query[key], wanted));
  return { ...result, columnsMatch: Boolean(columns), nonEmpty: Boolean(final && final.rows > 0), pass: Boolean(columns && final.rows > 0 && !result.error) };
}

// The headless benchmark intentionally uses its own existing Pi CLI profile;
// the Electron entry point never invokes this loader or reads that profile.
async function loadBenchmarkBinding() {
  const { SCENIX_PROVIDER: provider, SCENIX_MODEL: modelId } = process.env;
  if (Boolean(provider) !== Boolean(modelId)) throw new Error('SCENIX_PROVIDER 和 SCENIX_MODEL 需要同时设置。');
  const agentDir = getAgentDir();
  const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, 'auth.json'), modelsPath: join(agentDir, 'models.json') });
  const providerId = provider ?? 'openai-codex';
  const auth = modelRuntime.getProvider(providerId)?.auth;
  const oauth = !provider || (auth?.oauth && !auth.apiKey);
  if (oauth ? !modelRuntime.isUsingOAuth(providerId) : auth?.apiKey && !modelRuntime.hasConfiguredAuth(providerId)) {
    throw new Error('Benchmark 的 Pi profile 未配置所选厂商的凭据。');
  }
  const model = modelRuntime.getModel(providerId, modelId ?? 'gpt-6.2-sol');
  if (!model) throw new Error('Benchmark 找不到所选模型。');
  return { agentDir, modelRuntime, model };
}

const only = process.argv.slice(2);
if (only.includes('--help') || only.includes('-h')) {
  console.log('用法：node bench/run.mjs [caseId ...]\nSCENIX_RUNTIME=claude-code|codex 用于 CLI；Pi 用 SCENIX_PROVIDER 和 SCENIX_MODEL 选择模型。');
  process.exit(0);
}
if (process.env.SCENIX_RUNTIME && !Object.hasOwn(cliRuntimes, process.env.SCENIX_RUNTIME)) throw new Error('未知的 SCENIX_RUNTIME。');
const cases = JSON.parse(await readFile(join(root, 'bench', 'cases.json'), 'utf8'));
const selected = only.length ? cases.filter(testCase => only.includes(testCase.id)) : cases;
const binding = process.env.SCENIX_RUNTIME ? null : await loadBenchmarkBinding();
const results = [];
for (const testCase of selected) {
  const outcome = await runCase(binding, testCase);
  results.push(outcome);
  const { queries, ...summary } = outcome;
  console.log(`${outcome.pass ? 'PASS' : 'FAIL'} ${outcome.id}`, JSON.stringify({ ...summary, queries: queries.map(({ query, rows }) => ({ query, rows })) }));
}
// 默认模型的结果放在 results/ 顶层，report.mjs 只读这里；显式指定模型时放进各自的子目录。
const resultsDir = process.env.SCENIX_RUNTIME
  ? join(root, 'bench', 'results', `${process.env.SCENIX_RUNTIME}-${process.env.SCENIX_MODEL ?? 'default'}`)
  : process.env.SCENIX_MODEL
    ? join(root, 'bench', 'results', `${process.env.SCENIX_PROVIDER}-${process.env.SCENIX_MODEL}`)
    : join(root, 'bench', 'results');
const outPath = join(resultsDir, `${new Date().toISOString().replaceAll(':', '-')}.json`);
await mkdir(resultsDir, { recursive: true });
await writeFile(outPath, JSON.stringify(results, null, 2));
console.log(`${results.filter(item => item.pass).length}/${results.length} passed → ${outPath}`);
