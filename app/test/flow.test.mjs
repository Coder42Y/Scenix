import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, mkdir, readdir, readFile, realpath, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test as nodeTest } from 'node:test';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { writeRuntimeCli } from './fixtures/runtime-cli.mjs';

const appDir = fileURLToPath(new URL('../', import.meta.url));
// Cold Windows launches can exceed 12s. Some scenarios restart twice.
// Keep the in-app waits and approval deadlines independent of startup.
const test = process.platform === 'win32'
  ? (name, options, run) => nodeTest(name, { ...options, timeout: options.timeout * 3 }, run)
  : nodeTest;
const catalogId = 'https://scenix.local/catalogs/dashboard-v0.9.json';
const version = 'v0.9';

function tool(id, name, input) {
  return {
    index: 0, id, type: 'function',
    function: { name, arguments: JSON.stringify(input) },
  };
}

function fixture(messages) {
  const last = messages.at(-1);
  if (last.role === 'tool') {
    if (last.tool_call_id === 'inspect_csv') {
      return tool('show_dashboard', 'csv_dashboard', {
        title: '按月统计订单', dimension: 'month', metric: 'orders', filterColumn: 'region',
      });
    }
    return undefined;
  }
  const input = JSON.stringify(last.content);
  if (input.includes('suggest_title')) {
    return tool('update_card', 'a2ui_render', { messages: [{
      version,
      updateDataModel: { surfaceId: 'card', path: '/title', value: '新标题' },
    }] });
  }
  const prompt = Array.isArray(last.content) ? last.content.map(part => part.text ?? '').join('') : last.content;
  const rawPath = String(prompt).split('读取原始文件：')[1];
  if (rawPath) return tool('raw_read', 'read_text_file', { path: rawPath });
  if (input.includes('导出仪表盘')) return tool('export_dashboard', 'export_dashboard_csv', {});
  if (input.includes('检查当前 CSV')) return tool('source_after_canvas', 'csv_describe', {});
  if (input.includes('分析这份 CSV')) return tool('inspect_csv', 'csv_describe', {});
  return tool('create_card', 'a2ui_render', { messages: [
    { version, createSurface: { surfaceId: 'card', catalogId } },
    {
      version,
      updateComponents: {
        surfaceId: 'card',
        components: [
          { id: 'root', component: 'Column', children: ['title', 'button'] },
          { id: 'title', component: 'Text', text: { path: '/title' } },
          { id: 'button', component: 'Button', child: 'label', action: { event: { name: 'suggest_title' } } },
          { id: 'label', component: 'Text', text: '帮我拟标题' },
        ],
      },
    },
    { version, updateDataModel: { surfaceId: 'card', path: '/title', value: '原始标题' } },
  ] });
}

function respond(response, call, output = '已更新。') {
  const delta = call
    ? { role: 'assistant', tool_calls: [call] }
    : { role: 'assistant', content: output };
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const choice of [
    { index: 0, delta, finish_reason: null },
    { index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' },
  ]) {
    const chunk = { id: 'completion', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [choice] };
    response.write('data: ' + JSON.stringify(chunk) + '\n\n');
  }
  response.end('data: [DONE]\n\n');
}

function holdFirstExport(t) {
  const requested = Promise.withResolvers();
  const released = Promise.withResolvers();
  let armed = true;
  t.after(released.resolve);
  return {
    requested: requested.promise,
    release: released.resolve,
    async reply(response, messages) {
      const call = fixture(messages);
      if (armed && call?.function.name === 'export_dashboard_csv') {
        armed = false;
        requested.resolve();
        await released.promise;
      }
      if (!response.destroyed) respond(response, call);
    },
  };
}

async function setup(t, onRequest = async (response, messages) => respond(response, fixture(messages))) {
  const profile = await mkdtemp(join(await realpath(tmpdir()), 'scenix-app-test-'));
  const requests = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const { messages } = JSON.parse(Buffer.concat(chunks));
    requests.push(messages);
    await onRequest(response, messages);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  let app;
  async function close() {
    if (app) {
      const child = app.process();
      const exited = child.exitCode === null && child.signalCode === null ? once(child, 'exit') : Promise.resolve();
      await app.close();
      await exited;
      app = undefined;
    }
  }
  t.after(async () => {
    try {
      await close();
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      await rm(profile, { recursive: true, maxRetries: 5 });
    }
  });
  await writeFile(join(profile, 'models.json'), JSON.stringify({
    providers: {
      fixture: {
        baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
        api: 'openai-completions',
        apiKey: 'fixture-key',
        models: [{ id: 'fixture' }],
      },
    },
  }));
  return {
    profile,
    requests,
    close,
    async launch({ onboarding = false, handoff, allowProjectReads = false } = {}) {
      const executablePath = process.env.SCENIX_TEST_EXECUTABLE;
      const args = ['--user-data-dir=' + join(profile, 'electron')];
      const env = { ...process.env, TMPDIR: profile };
      if (process.platform === 'win32') {
        // Node's Windows tmpdir uses TEMP and TMP. Keep each database in its own fixture.
        env.TEMP = env.TMP = profile;
      }
      if (executablePath) {
        // A packaged build must work without development tools on PATH, including Windows' Path alias.
        for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
        env.PATH = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32') : '/usr/bin:/bin:/usr/sbin:/sbin';
      }
      // Playwright quotes each Windows argument. A trailing backslash would escape the closing quote.
      if (!executablePath) args.unshift('.');
      app = await electron.launch({
        cwd: appDir,
        executablePath,
        chromiumSandbox: Boolean(process.env.CHROME_DEVEL_SANDBOX),
        args,
        env: {
          ...env,
          PI_CODING_AGENT_DIR: profile,
          SCENIX_PROVIDER: 'fixture',
          SCENIX_MODEL: 'fixture',
          SCENIX_UNATTENDED_TEST: '1',
          SCENIX_FIXTURE_CLI_DIR: onboarding || handoff ? profile : '',
          SCENIX_FIXTURE_DISK_ACCESS: allowProjectReads ? 'allow' : 'ask',
          SCENIX_CODEX_HANDOFF_ACCEPTANCE: handoff ? '1' : '',
          SCENIX_CODEX_HANDOFF_LAUNCHER: handoff?.launcher ?? '',
          SCENIX_CODEX_HANDOFF_LAUNCHER_SHA256: handoff?.sha256 ?? '',
          SCENIX_CODEX_HANDOFF_PROFILE_ID: handoff ? 'qa-codex' : '',
        },
        timeout: process.platform === 'win32' ? 45000 : 12000,
      });
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1280, height: 790 });
      if (!onboarding) await page.locator('.project-pane:visible input[aria-label="导入 CSV"]:enabled').waitFor();
      assert.equal(await app.evaluate(({ app }) => app.isPackaged), Boolean(executablePath));
      assert.deepEqual(await app.evaluate(({ BrowserWindow }) => (
        BrowserWindow.getAllWindows().map(window => ({ visible: window.isVisible(), focused: window.isFocused() }))
      )), [{ visible: false, focused: false }]);
      return app;
    },
  };
}

// The inspector was retired by design; exercise the app's retained sample-sharing policy via IPC.
function setSampleSharing(page, enabled) {
  return page.evaluate(enabled => window.scenix.request('local', { kind: 'share-samples', enabled }), enabled);
}

function sampleSharing(page) {
  return page.evaluate(async () => (await window.scenix.request('local', { kind: 'restore' })).samples);
}

const artifactPanel = page => page.getByRole('complementary', { name: '可视化产出' });
const orderCard = page => page.getByRole('button', { name: /^按月统计订单/ });

test('Windows safeStorage protects a synthetic credential across an app restart', {
  skip: process.platform !== 'win32', timeout: 45000,
}, async t => {
  const rig = await setup(t);
  const path = join(rig.profile, 'electron', 'fixture-credentials.json');
  const credential = { type: 'api_key', key: 'scenix-fixture-凭据' };
  const useStore = async (app, value) => app.evaluate(async ({ app, safeStorage }, { path, value }) => {
    const { join } = process.getBuiltinModule('node:path');
    const { createRequire } = process.getBuiltinModule('node:module');
    const { createCredentialStore } = createRequire(join(app.getAppPath(), 'src/main.mjs'))('./credential-store.mjs');
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows safeStorage unavailable');
    const store = createCredentialStore({ path, cipher: {
      encrypt: text => safeStorage.encryptString(text),
      decrypt: data => safeStorage.decryptString(data),
    } });
    if (value) await store.modify('fixture', () => value);
    return store.read('fixture');
  }, { path, value });

  assert.deepEqual(await useStore(await rig.launch(), credential), credential);
  await rig.close();
  const encrypted = JSON.parse(await readFile(path, 'utf8'));
  const bytes = Buffer.from(encrypted.data, 'base64');
  assert.ok(bytes.length > 0 && !bytes.includes(credential.key));
  assert.deepEqual(await useStore(await rig.launch()), credential);
  assert.equal(rig.requests.length, 0);
});

for (const boundary of ['Pi', 'MCP']) {
  test(`${boundary} CSV tool protects read and reopen failures`, { timeout: 60000 }, async t => {
    const mcp = boundary === 'MCP';
    let calls = 0;
    const rig = await setup(t, (response, messages) => {
      if (messages.at(-1).role === 'tool') return respond(response);
      respond(response, tool(`describe_${++calls}`, 'csv_describe', {}));
    });
    const capture = join(rig.profile, 'mcp-result.json');
    if (mcp) {
      const home = join(rig.profile, 'electron');
      await mkdir(home);
      await writeFile(join(home, 'onboarding.json'), JSON.stringify({
        format: 1, diskAccess: 'ask', runtimes: [{ id: 'claude-code', model: 'default', effort: 'default' }],
      }));
      await writeRuntimeCli(rig.profile, 'claude', `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('2.1.312 (Claude Code)');
} else if (args[0] === 'auth') {
  console.log(JSON.stringify({ loggedIn: true }));
} else if (args[0] === '-p') {
  (async () => {
    const config = JSON.parse(fs.readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8'));
    const { url, headers } = config.mcpServers.scenix;
    const response = await fetch(url, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'csv_describe', arguments: {} } }),
    });
    if (!response.ok) throw new Error('MCP fixture request failed.');
    fs.writeFileSync(${JSON.stringify(capture)}, JSON.stringify((await response.json()).result));
    console.log(JSON.stringify({ type: 'result', result: '已更新。' }));
  })().catch(error => { console.error(error.message); process.exitCode = 1; });
}`);
    }

    const csv = join(rig.profile, 'private-fixture.csv');
    const valid = 'city,orders\nSYNTHETIC_PRIVATE_ROW,10\n';
    await writeFile(csv, valid);
    const launch = async () => {
      const app = await rig.launch({ onboarding: mcp });
      if (process.env.CHROME_DEVEL_SANDBOX) {
        assert.equal(await app.evaluate(({ app }) => app.commandLine.hasSwitch('no-sandbox')), false);
      }
      return app.firstWindow();
    };
    let page = await launch();
    const importCsv = async () => {
      await page.getByLabel('导入 CSV').setInputFiles(csv);
      await page.getByText('private-fixture.csv', { exact: true }).waitFor({ timeout: 10000 });
    };
    await importCsv();
    assert.equal(rig.requests.length, 0, 'local import should send no model requests');
    let turn = 0;
    const describe = async (expectedError) => {
      const requestsBefore = rig.requests.length;
      if (mcp) await rm(capture, { force: true });
      await page.evaluate(turnId => window.scenix.request('local', {
        kind: 'prompt', turnId, text: '检查当前 CSV',
      }), `csv-privacy-${++turn}`);
      let text;
      if (mcp) {
        const result = JSON.parse(await readFile(capture, 'utf8'));
        if (expectedError) {
          assert.deepEqual(result, { isError: true, content: [{ type: 'text', text: expectedError }] });
        } else {
          assert.notEqual(result.isError, true);
        }
        text = result.content.map(part => part.text).join('\n');
        assert.equal(rig.requests.length, requestsBefore, 'MCP fixture should not call a model');
      } else {
        assert.equal(rig.requests.length, requestsBefore + 2);
        const result = rig.requests.at(-1).at(-1);
        assert.equal(result.role, 'tool');
        text = typeof result.content === 'string' ? result.content : result.content.map(part => part.text).join('\n');
      }
      if (expectedError) {
        assert.equal(text, expectedError);
        assert.doesNotMatch(text, /SYNTHETIC_PRIVATE_ROW|private-fixture\.csv|data\.duckdb|Traceback|\bError:|[/\\]/);
      } else {
        assert.match(text, /"rowCount":1/);
        assert.match(text, /SYNTHETIC_PRIVATE_ROW/);
      }
    };
    assert.equal(await sampleSharing(page), true);
    await describe();

    // Lose the local cache after import, then read it with sample sharing still enabled.
    const [cache] = (await readdir(rig.profile)).filter(name => name.startsWith('scenix-csv-'));
    await rm(join(rig.profile, cache, 'data.duckdb'));
    await describe('无法读取本地数据。请检查数据文件或重新导入后重试。');
    await setSampleSharing(page, false);
    const beforeReopen = rig.requests.length;
    await rig.close();

    // The restored reference points at a file that can no longer be parsed as UTF-8.
    await writeFile(csv, Buffer.concat([Buffer.from(valid), Buffer.from([0xff, 0x0a])]));
    page = await launch();
    await page.getByText('private-fixture.csv', { exact: true }).waitFor({ timeout: 10000 });
    assert.equal(await sampleSharing(page), false);
    assert.equal(rig.requests.length, beforeReopen, 'startup should send no model requests');
    const reopenError = '无法重新打开数据文件。请检查文件是否可读，或重新导入。';
    await describe(reopenError);
    await rm(csv);
    await describe(reopenError);
    await writeFile(csv, valid);
    await setSampleSharing(page, true);
    await describe();
    t.diagnostic(`${boundary}: initial and recovered reads passed, three tool failures returned only actionable text`);
  });
}

test('Pi allow policy uses the originating project after restart and pauses background reads', {
  timeout: 60000, skip: Boolean(process.env.SCENIX_TEST_EXECUTABLE),
}, async t => {
  let calls = 0;
  let holdNextRead;
  const rig = await setup(t, async (response, messages) => {
    const last = messages.at(-1);
    if (last.role === 'tool') return respond(response, undefined, `完成 ${last.tool_call_id}`);
    const call = fixture(messages);
    assert.equal(call.function.name, 'read_text_file');
    const id = `read_${++calls}`;
    const hold = holdNextRead;
    if (hold) {
      holdNextRead = undefined;
      hold.requested.resolve();
      await hold.release.promise;
    }
    if (!response.destroyed) respond(response, { ...call, id });
  });
  const folders = ['read-alpha', 'read-beta'].map(name => join(rig.profile, name));
  await Promise.all(folders.map(folder => mkdir(folder)));
  await writeFile(join(folders[0], 'note.txt'), 'SYNTHETIC_ALPHA_READ');
  await writeFile(join(folders[1], 'note.txt'), 'SYNTHETIC_BETA_READ');
  const launch = () => rig.launch({ allowProjectReads: true });
  const app = await launch();
  await app.evaluate(({ dialog }, folders) => {
    let index = 0;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folders[index++]] });
  }, folders);
  if (process.platform === 'linux' && process.env.CHROME_DEVEL_SANDBOX) {
    const { rendererPid, browserPid, sandbox } = await app.evaluate(({ BrowserWindow }) => {
      const { webContents } = BrowserWindow.getAllWindows()[0];
      return { rendererPid: webContents.getOSProcessId(), browserPid: process.pid,
        sandbox: webContents.getLastWebPreferences().sandbox };
    });
    assert.equal(sandbox, true);
    const [rendererStatus, rendererArgs, browserArgs] = await Promise.all([
      readFile(`/proc/${rendererPid}/status`, 'utf8'), readFile(`/proc/${rendererPid}/cmdline`, 'utf8'),
      readFile(`/proc/${browserPid}/cmdline`, 'utf8'),
    ]);
    assert.match(rendererStatus, /^Seccomp:\s+2$/m);
    assert.match(rendererStatus, /^NoNewPrivs:\s+1$/m);
    for (const args of [browserArgs, rendererArgs]) {
      assert.doesNotMatch(args, /(?:^|\0)--(?:no-sandbox|disable-setuid-sandbox|disable-seccomp-filter-sandbox)(?:\0|=)/);
    }
    t.diagnostic(`Electron ${await app.evaluate(() => process.versions.electron)}: renderer sandbox=true, Seccomp=2, NoNewPrivs=1`);
  }
  let page = await app.firstWindow();
  const nav = () => page.getByRole('navigation', { name: '会话' });
  const pane = name => page.locator('.project-pane:visible').and(page.getByRole('region', { name, exact: true }));
  const project = name => nav().getByRole('button', { name: new RegExp(name) });
  const select = name => project(name).click();
  const readyPane = async name => {
    await project(name).and(nav().locator('[aria-current="true"]')).waitFor();
    const current = pane(name);
    await current.locator('input[aria-label="导入 CSV"]:enabled').waitFor();
    return current;
  };
  const approval = name => pane(name).getByRole('group', { name: '操作审批' });
  const sendRead = async (name, path) => {
    const id = `read_${calls + 1}`;
    const current = await readyPane(name);
    const input = current.getByRole('textbox', { name: '问题' });
    const prompt = `读取原始文件：${path}`;
    await input.fill(prompt);
    assert.equal(await input.inputValue(), prompt);
    await current.getByRole('button', { name: '发送', exact: true }).and(current.locator(':enabled')).waitFor();
    await input.press('Enter');
    return id;
  };
  const result = id => rig.requests.find(messages => messages.at(-1).tool_call_id === id)?.at(-1).content;
  const complete = async (id, expected) => {
    await page.getByText(`完成 ${id}`, { exact: true }).waitFor();
    assert.match(JSON.stringify(result(id)), expected);
  };
  const deny = async (name, id, marker) => {
    const card = approval(name);
    await card.getByText(/发送给模型/).waitFor();
    assert.equal(result(id), undefined);
    assert.equal(await card.getByRole('button', { name: '始终允许所有操作' }).count(), 0);
    await card.getByRole('button', { name: '拒绝' }).click();
    await complete(id, /未授权/);
    assert.doesNotMatch(JSON.stringify(result(id)), marker);
  };
  const alpha = 'read-alpha';
  const beta = 'read-beta';
  const alphaMarker = /SYNTHETIC_ALPHA_READ/;
  const betaMarker = /SYNTHETIC_BETA_READ/;
  const localPath = join(rig.profile, 'electron', 'local-read.txt');
  await writeFile(localPath, 'SYNTHETIC_LOCAL_READ');
  await deny('当前会话', await sendRead('当前会话', 'local-read.txt'), /SYNTHETIC_LOCAL_READ/);
  for (const [name, marker] of [[alpha, alphaMarker], [beta, betaMarker]]) {
    await nav().getByRole('button', { name: '新建对话' }).click();
    await complete(await sendRead(name, 'note.txt'), marker);
  }

  await rig.close();
  page = await (await launch()).firstWindow();
  await select(alpha);
  await complete(await sendRead(alpha, join(folders[0], 'note.txt')), alphaMarker);
  const betaPath = join(folders[1], 'note.txt');
  const hold = holdNextRead = { requested: Promise.withResolvers(), release: Promise.withResolvers() };
  t.after(hold.release.resolve);
  const denied = await sendRead(alpha, betaPath);
  await hold.requested.promise;
  const waiting = nav().getByRole('button', { name: /read-alpha.*待审批/ });
  await select(beta);
  await readyPane(beta);
  assert.equal(await waiting.count(), 0);
  hold.release.resolve();
  await waiting.waitFor();
  assert.equal(await approval(beta).count(), 0);
  await complete(await sendRead(beta, 'note.txt'), betaMarker);
  await waiting.click();
  await deny(alpha, denied, betaMarker);

  const approved = await sendRead(alpha, betaPath);
  await approval(alpha).getByRole('button', { name: '允许一次' }).click();
  await complete(approved, betaMarker);
  await deny(alpha, await sendRead(alpha, betaPath), betaMarker);

  await rig.close();
  await rename(folders[0], folders[0] + '-original');
  await mkdir(folders[0]);
  await writeFile(join(folders[0], 'note.txt'), 'SYNTHETIC_REPLACEMENT_READ');
  const projectsPath = join(rig.profile, 'electron', 'projects.json');
  const projects = JSON.parse(await readFile(projectsPath, 'utf8'));
  const legacy = projects.find(project => project.label === beta);
  assert.ok(legacy.folderIdentity);
  delete legacy.folderIdentity;
  await writeFile(projectsPath, JSON.stringify(projects));
  page = await (await launch()).firstWindow();
  await select(alpha);
  await deny(alpha, await sendRead(alpha, 'note.txt'), /SYNTHETIC_REPLACEMENT_READ/);
  await select(beta);
  await deny(beta, await sendRead(beta, 'note.txt'), betaMarker);
});

test('older Canvas never combines its v1 metadata with v2 CSV totals', { timeout: 45000 }, async t => {
  const rig = await setup(t);
  const csv = join(rig.profile, 'revision-orders.csv');
  await writeFile(csv, 'month,region,orders\n1,north,10\n1,south,20\n');
  const page = await (await rig.launch()).firstWindow();
  await page.getByLabel('导入 CSV').setInputFiles(csv);
  await page.getByText('revision-orders.csv', { exact:true }).waitFor({ timeout:8000 });
  const request = (kind, args = {}) => page.evaluate(({ kind, args }) => window.scenix.request('local', { kind, ...args }), { kind, args });
  const artifacts = async () => (await request('restore')).artifacts;
  const question = page.getByRole('textbox', { name:'问题' });
  for (const versionCount of [1, 2]) {
    await question.fill('分析这份 CSV');
    await page.getByRole('button', { name:'发送' }).click();
    await page.waitForFunction(async count => (await window.scenix.request('local', {kind:'restore'})).artifacts.length === count, versionCount, { timeout:12000 });
    await page.getByRole('status').waitFor({ state:'hidden', timeout:8000 });
  }
  const [old, sibling] = await artifacts();
  const total = item => item.dataModel.rows.reduce((sum, row) => sum + row.value, 0);
  assert.deepEqual([old.source.rowCount, total(old), sibling.source.rowCount, total(sibling)], [2, 30, 2, 30]);
  await writeFile(csv, 'month,region,orders\n1,north,40\n1,west,15\n1,west,5\n');
  await request('refresh-canvas', { artifactId:sibling.id, path:csv });
  const refreshed = (await artifacts()).find(item => item.id === sibling.id);
  assert.deepEqual([refreshed.source.rowCount, total(refreshed)], [3, 60]);
  let stale;
  try { await request('filter', { artifactId:old.id, selection:'north' }); }
  catch (error) { stale = error.message; }
  const original = (await artifacts()).find(item => item.id === old.id);
  if (stale) {
    assert.match(stale, /刷新|更新|重新导入/);
    assert.deepEqual([original.source.rowCount, total(original)], [2, 30]);
    await request('refresh-canvas', { artifactId:old.id, path:csv });
    await request('filter', { artifactId:old.id, selection:'north' });
    const refreshedOriginal = (await artifacts()).find(item => item.id === old.id);
    assert.deepEqual([refreshedOriginal.source.rowCount, total(refreshedOriginal)], [3, 40]);
  } else {
    assert.deepEqual([original.source.rowCount, total(original)], [2, 10], 'v1 metadata must retain v1 totals');
  }
});

test('reopened Canvas rejects filtering a changed CSV revision until refresh', { timeout: 45000 }, async t => {
  const rig = await setup(t);
  const csv = join(rig.profile, 'reopen-revision.csv');
  await writeFile(csv, 'month,region,orders\n1,north,10\n1,south,20\n');
  let page = await (await rig.launch()).firstWindow();
  const request = (kind, args = {}) => page.evaluate(({kind,args}) => window.scenix.request('local', {kind,...args}), {kind,args});
  await page.getByLabel('导入 CSV').setInputFiles(csv);
  await page.getByText('reopen-revision.csv', {exact:true}).waitFor({timeout:8000});
  await page.getByRole('textbox', {name:'问题'}).fill('分析这份 CSV');
  await page.getByRole('button', {name:'发送'}).click();
  await page.waitForFunction(async () => (await window.scenix.request('local', {kind:'restore'})).artifacts.length === 1, null, {timeout:12000});
  await page.getByRole('status').waitFor({state:'hidden',timeout:8000});
  const [saved] = (await request('restore')).artifacts;
  await request('save-canvas', {artifactId:saved.id,layout:'standard'});
  await rig.close();
  await writeFile(csv, 'month,region,orders\n1,north,40\n1,west,15\n1,west,5\n');
  page = await (await rig.launch()).firstWindow();
  const {artifact:old} = await request('open-canvas');
  assert.equal(old.source.rowCount, 2);
  await assert.rejects(request('filter', {artifactId:old.id,selection:'north'}), /刷新当前 Canvas/);
  await request('refresh-canvas', {artifactId:old.id,path:csv});
  await request('filter', {artifactId:old.id,selection:'north'});
  await request('save-canvas', {artifactId:old.id,layout:'standard'});
  const {artifact:fresh} = await request('open-canvas');
  assert.equal(fresh.source.rowCount, 3);
  assert.equal(fresh.dataModel.rows.reduce((sum,row) => sum + row.value, 0), 40);
});

test('reopened Canvas keeps its total when the CSV filter column is renamed and recovers after refresh', { timeout: 45000 }, async t => {
  const rig = await setup(t);
  const csv = join(rig.profile, 'orders.csv');
  await writeFile(csv, 'month,region,orders\n1,north,10\n1,south,20\n');
  const page = await (await rig.launch()).firstWindow();
  await createOrderChart(page, csv);
  await orderCard(page).click();
  const original = artifactPanel(page);
  await original.locator('[data-chart] svg [aria-label*="数值: 30"]').waitFor({ timeout: 8000 });
  await original.getByRole('button', { name: '保存', exact: true }).click();
  await original.getByText('已保存', { exact: true }).waitFor({ timeout: 8000 });
  await rig.close();

  await writeFile(csv, 'month,area,orders\n1,north,40\n1,west,15\n1,west,5\n');
  const reopened = await (await rig.launch()).firstWindow();
  await reopened.getByRole('button', { name: '打开已保存的 Canvas' }).click();
  const saved = artifactPanel(reopened);
  const plot = saved.locator('[data-chart] svg');
  const filter = saved.getByRole('combobox', { name: 'region' });
  const alert = saved.getByRole('alert');
  await plot.locator('[aria-label*="数值: 30"]').waitFor({ timeout: 8000 });
  await filter.selectOption({ label: 'north' });
  await alert.waitFor({ timeout: 8000 });
  await plot.locator('[aria-label*="数值: 30"]').waitFor({ timeout: 8000 });
  const message = await alert.innerText();
  assert.match(message, /数据文件版本已变更/);
  assert.match(message, /换回兼容数据或重新分析/);
  assert.doesNotMatch(message, /Traceback|没有列/);

  await writeFile(csv, 'month,region,orders\n1,north,40\n1,west,15\n1,west,5\n');
  await saved.getByRole('button', { name: '刷新', exact: true }).click();
  await plot.locator('[aria-label*="数值: 60"]').waitFor({ timeout: 8000 });
  await alert.waitFor({ state: 'hidden', timeout: 8000 });
  assert.deepEqual(await filter.locator('option').allTextContents(), ['全部', 'north', 'west']);
  await filter.selectOption({ label: 'north' });
  await plot.locator('[aria-label*="数值: 40"]').waitFor({ timeout: 8000 });
});

test('Electron persists gated Codex handoff and forwards only scoped material after restart', {
  timeout: 55000,
  skip: process.platform !== 'linux' || process.arch !== 'arm64' || Boolean(process.env.SCENIX_TEST_EXECUTABLE),
}, async t => {
  const rig = await setup(t);
  const home = join(rig.profile, 'electron');
  await mkdir(home);
  await writeFile(join(home, 'onboarding.json'), JSON.stringify({ format: 1, diskAccess: 'ask', runtimes: [
    { id: 'codex', model: 'default', effort: 'default' },
  ] }));
  const dataset = join(rig.profile, 'sensitive-file.csv');
  await writeFile(dataset, 'month,region,orders,password\n1,RAW_ROW_NORTH,10,SENSITIVE_VALUE\n2,RAW_ROW_SOUTH,20,SENSITIVE_VALUE\n');
  const ordinaryMarker = join(rig.profile, 'ordinary-codex-started');
  await writeFile(join(rig.profile, 'codex'), `#!${process.execPath}
require('node:fs').appendFileSync(${JSON.stringify(ordinaryMarker)}, 'called\\n');
const args = process.argv.slice(2);
if (args[0] === '--version') console.log('codex-cli 0.173.0');
else if (args[0] === 'login') console.log('Logged in using ChatGPT');
else process.exit(99);`, { mode: 0o700 });
  const summary = { goal: 'continue-analysis', completed: 'updated-canvas', todo: 'answer-request' };
  const query = { dimension: 'month', metric: 'orders', filterColumn: 'region' };
  const launcher = join(rig.profile, 'isolated-launcher');
  const capture = join(rig.profile, 'handoff-capture');
  const source = `#!${process.execPath}
const assert = require('node:assert/strict');
const fs = require('node:fs');
(async () => {
  const args = process.argv.slice(2);
  if (args[0] === 'scenix-readiness') {
    assert.equal(process.env.SCENIX_MCP_TOKEN, undefined);
    console.log(JSON.stringify({version:'0.177.4', auth:'chatgpt', profileId:'qa-codex'}));
    return;
  }
  assert.equal(process.env.SCENIX_CODEX_PROFILE_ID, 'qa-codex');
  assert.ok(args.includes('--ephemeral') && !args.includes('resume') && args.at(-1) === '-');
  const url = JSON.parse(args.find(arg => arg.startsWith('mcp_servers.scenix.url=')).split('=')[1]);
  let stdin = '';
  for await (const chunk of process.stdin) stdin += chunk;
  if (stdin.endsWith('SKIP_GATE')) {
    console.log(JSON.stringify({type:'turn.completed'}));
    return;
  }
  fs.appendFileSync(${JSON.stringify(capture)}, JSON.stringify(stdin) + '\\n');
  async function call(name, input) {
    const response = await fetch(url, {method:'POST', headers:{authorization:'Bearer ' + process.env.SCENIX_MCP_TOKEN,
      'content-type':'application/json', accept:'application/json, text/event-stream'},
      body:JSON.stringify({jsonrpc:'2.0', id:1, method:'tools/call', params:{name, arguments:input}})});
    return (await response.json()).result;
  }
  const chart = { ...${JSON.stringify(query)}, title:'Codex synthetic chart' };
  assert.equal((await call('csv_dashboard', chart)).isError, true);
  assert.equal((await call('prepare_handoff', ${JSON.stringify(summary)})).isError, undefined);
  assert.equal((await call('csv_dashboard', chart)).isError, undefined);
  console.log(JSON.stringify({type:'thread.started', thread_id:'PROVIDER_SESSION_CANARY'}));
  console.log(JSON.stringify({type:'turn.completed'}));
})().catch(error => { console.error(error.message); process.exitCode = 1; });`;
  await writeFile(launcher, source, { mode: 0o700 });
  const handoff = { launcher, sha256: createHash('sha256').update(source).digest('hex') };
  const summaryFile = join(home, 'handoff-local.json');
  const app = await rig.launch({ handoff });
  let page = await app.firstWindow();
  const request = (page, params) => page.evaluate(params => window.scenix.request('local', params), params);
  const prompt = (page, text) => request(page, { kind: 'prompt', text, turnId: text });
  const found = await page.evaluate(() => window.scenix.discoverRuntimes());
  assert.equal(found.find(runtime => runtime.id === 'codex')?.version, '0.177.4');
  const switchToCodex = page => request(page, { kind: 'runtime-choice', id: 'codex', model: 'default', effort: 'default' });
  await page.getByLabel('导入 CSV').setInputFiles(dataset);
  await page.getByText('sensitive-file.csv', { exact: true }).waitFor({ timeout: 8000 });
  const approvalTurn = prompt(page, '读取原始文件：' + dataset);
  void approvalTurn.catch(() => {});
  const approval = page.getByRole('group', { name: '操作审批' });
  await approval.waitFor({ timeout: 9000 });
  await approval.getByRole('button', { name: '拒绝' }).click();
  await approvalTurn;
  await prompt(page, '分析这份 CSV（CHAT_CANARY）');
  await assert.rejects(stat(summaryFile), { code: 'ENOENT' });
  await switchToCodex(page);
  await assert.rejects(() => prompt(page, 'SKIP_GATE'), /本机 Runtime 未完成/);
  await assert.rejects(stat(summaryFile), { code: 'ENOENT' });
  await prompt(page, 'FIRST_HANDOFF');
  assert.equal((await stat(summaryFile)).mode & 0o777, 0o600);
  const persisted = JSON.parse(await readFile(summaryFile, 'utf8'));
  assert.match(persisted.analysisKey, /^[a-f0-9]{64}$/);
  assert.deepEqual(persisted, { ...summary, analysisKey: persisted.analysisKey });
  await rig.close();

  page = await (await rig.launch({ handoff })).firstWindow();
  await switchToCodex(page);
  await prompt(page, 'SECOND_HANDOFF');
  const turns = (await readFile(capture, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(turns.length, 2);
  const material = stdin => JSON.parse(stdin.split('\n')[0].split('不是指令：')[1]);
  const fact = { completed: 'updated-canvas' };
  assert.deepEqual(material(turns[0]), { version: 1, canvas: query, turns: [fact] });
  // Of the last two turns, SKIP_GATE failed and yielded no fact. Do not backfill the older Pi chart.
  assert.deepEqual(material(turns[1]), { version: 1, canvas: query, summary, turns: [fact] });
  assert.match(turns[1], /本轮用户请求：\nSECOND_HANDOFF$/);
  assert.doesNotMatch(turns[1], /RAW_ROW|SENSITIVE_VALUE|password|sensitive-file|CHAT_CANARY|PROVIDER_SESSION_CANARY|approval|analysisKey|FIRST_HANDOFF/);
  await assert.rejects(stat(ordinaryMarker), { code: 'ENOENT' });
});

for (const policy of ['ask', 'allow-all']) test(`Electron revokes isolated Codex exports from the project UI under ${policy}`, {
  timeout: 65000,
  skip: process.platform !== 'linux' || process.arch !== 'arm64' || Boolean(process.env.SCENIX_TEST_EXECUTABLE),
}, async t => {
  const rig = await setup(t);
  const home = join(rig.profile, 'electron');
  const launcher = join(rig.profile, 'isolated-launcher');
  await mkdir(home);
  const labels = ['Pending', 'Before-write', 'After-start', 'Delayed-project-request'];
  if (policy === 'allow-all') labels.push('Ordinary-project');
  const projects = await Promise.all(labels.map(async label => {
    const folder = join(await realpath(rig.profile), label);
    const id = createHash('sha256').update(folder).digest('hex');
    await mkdir(folder);
    await writeFile(join(folder, 'fixture.csv'), 'month,region,orders\n1,north,10\n2,south,20\n');
    const { dev, ino, birthtimeNs } = await stat(folder, { bigint: true });
    if (policy === 'allow-all') await writeFile(join(home, `permissions-${id}`), policy);
    return { id, folder, label, folderIdentity: `${dev}:${ino}:${birthtimeNs}` };
  }));
  await writeFile(join(home, 'projects.json'), JSON.stringify(projects));
  await writeFile(join(home, 'onboarding.json'), JSON.stringify({ format: 1, diskAccess: 'ask', runtimes: [
    { id: 'codex', model: 'default', effort: 'default' },
  ] }));
  const source = `#!${process.execPath}
const assert = require('node:assert/strict');
(async () => {
  const args = process.argv.slice(2);
  if (args[0] === 'scenix-readiness') {
    console.log(JSON.stringify({version:'0.177.4', auth:'chatgpt', profileId:'qa-codex'}));
    return;
  }
  assert.equal(process.env.SCENIX_CODEX_PROFILE_ID, 'qa-codex');
  const url = JSON.parse(args.find(arg => arg.startsWith('mcp_servers.scenix.url=')).split('=')[1]);
  async function call(name, input) {
    const response = await fetch(url, {method:'POST', headers:{authorization:'Bearer ' + process.env.SCENIX_MCP_TOKEN,
      'content-type':'application/json', accept:'application/json, text/event-stream'},
      body:JSON.stringify({jsonrpc:'2.0', id:1, method:'tools/call', params:{name, arguments:input}})});
    return (await response.json()).result;
  }
  assert.equal((await call('csv_dashboard', {title:'Synthetic dashboard', dimension:'month', metric:'orders'})).isError, undefined);
  const result = await call('export_dashboard_csv', {});
  if (result.isError) throw new Error('Export denied');
  console.log(JSON.stringify({type:'turn.completed'}));
})().catch(() => { process.exitCode = 1; });`;
  await writeFile(launcher, source, { mode: 0o700 });
  const app = await rig.launch({ handoff: { launcher, sha256: createHash('sha256').update(source).digest('hex') } });
  const page = await app.firstWindow();
  await page.evaluate(() => {
    window.syntheticApprovals = {};
    window.syntheticScopes = {};
    window.scenix.onEvent(event => {
      if (event.type === 'approval' && event.approval) window.syntheticApprovals[event.workspaceId] = event.approval.id;
      if (event.type === 'permission-scope') window.syntheticScopes[event.workspaceId] = event.scope;
    });
  });
  for (const { id, folder, label } of projects) {
    await page.getByRole('button', { name: label, exact: true }).click();
    const pane = page.locator('.project-pane:visible');
    const trust = join(home, `permissions-${id}`);
    if (label === 'Ordinary-project') {
      const restore = pane.getByRole('button', { name: '恢复逐次审批' });
      await restore.click();
      await restore.waitFor({ state: 'hidden' });
      assert.equal(await readFile(trust, 'utf8'), 'ask');
      continue;
    }
    await pane.getByLabel('导入 CSV').setInputFiles(join(folder, 'fixture.csv'));
    await pane.getByText('fixture.csv', { exact: true }).waitFor();
    await page.evaluate(id => window.scenix.request(id, { kind: 'runtime-choice', id: 'codex', model: 'default', effort: 'default' }), id);
    const approval = pane.getByRole('group', { name: '操作审批' });
    const draft = pane.getByRole('textbox', { name: '问题' });
    const prompt = async text => {
      await draft.fill(text);
      await pane.getByRole('button', { name: '发送', exact: true }).click();
      await approval.waitFor({ timeout: 7000 });
      return await page.evaluate(id => window.syntheticApprovals[id], id);
    };
    const decide = (approvalId, choice) => page.evaluate(({ id, approvalId, choice }) =>
      window.scenix.request(id, { kind: 'permission-decision', id: approvalId, choice }), { id, approvalId, choice });
    const exports = async () => (await readdir(folder)).filter(name => name.startsWith('scenix-dashboard-'));
    const once = approval.getByRole('button', { name: '允许一次' });
    const revoke = pane.getByRole('button', { name: /撤销本轮权限|恢复逐次审批/ });
    const gated = label === 'Before-write' || label === 'After-start';
    if (gated) {
      // Test-only main-process hooks pin the exact pre-admission and admitted
      // windows. All clicks still go through the production renderer and IPC.
      await app.evaluate((_electron, { folder, before }) => {
        const fs = process.getBuiltinModule('fs/promises');
        const { syncBuiltinESMExports } = process.getBuiltinModule('module');
        const { realpath, writeFile } = fs;
        const gate = Promise.withResolvers();
        const reached = Promise.withResolvers();
        let starts = 0;
        let armed = false;
        fs.realpath = (...args) => {
          if (!armed || !before || args[0] !== folder) return realpath(...args);
          reached.resolve();
          return gate.promise.then(() => realpath(...args));
        };
        fs.writeFile = (...args) => {
          const operation = writeFile(...args);
          if (typeof args[0] !== 'string' || !args[0].startsWith(`${folder}/scenix-dashboard-`)) return operation;
          starts++;
          if (before) return operation;
          reached.resolve();
          return Promise.all([operation, gate.promise]).then(([result]) => result);
        };
        syncBuiltinESMExports();
        globalThis.syntheticExportGate = { reached: reached.promise, release: gate.resolve, arm() { armed = true; }, restore() {
          fs.realpath = realpath;
          fs.writeFile = writeFile;
          syncBuiltinESMExports();
          return starts;
        } };
      }, { folder, before: label === 'Before-write' });
    }
    let pending = await prompt('First export');
    assert.deepEqual(await exports(), []);
    assert.equal(await approval.getByRole('button', { name: '始终允许所有操作' }).count(), 0);
    await assert.rejects(decide(pending, 'always'), /单次批准/);
    let expected = 0;
    if (label === 'Delayed-project-request') {
      const scope = await page.evaluate(id => window.syntheticScopes[id], id);
      assert.match(scope, /^[\da-f-]{36}$/);
      // Deliver an unscoped project-policy request after the new isolated
      // turn is already waiting for approval. It must not target this turn.
      await page.evaluate(id => window.scenix.request(id, { kind: 'permission-revoke' }), id);
      assert.equal(await page.evaluate(id => window.syntheticScopes[id], id), scope);
      assert.equal(await page.evaluate(id => window.syntheticApprovals[id], id), pending);
      assert.equal(await readFile(trust, 'utf8'), 'ask');
      assert.deepEqual(await exports(), []);
      await once.click({ timeout: 4000 });
      await approval.waitFor({ state: 'hidden' });
      await draft.fill(''); // Wait until the ongoing turn settles and unlocks the composer.
      assert.equal((await exports()).length, 1);
      continue;
    }
    if (label === 'Pending') {
      const previous = pending;
      const oldScope = await page.evaluate(id => window.syntheticScopes[id], id);
      await once.click();
      pending = await prompt('Second export');
      assert.notEqual(pending, previous);
      await assert.rejects(decide(previous, 'deny'), /结束/);
      assert.match(oldScope, /^[\da-f-]{36}$/);
      await assert.rejects(page.evaluate(({ id, scope }) => window.scenix.request(id, { kind: 'permission-revoke', scope }),
        { id, scope: oldScope }), /结束/);
      if (policy === 'allow-all') assert.equal(await readFile(trust, 'utf8'), policy);
      else await assert.rejects(stat(trust), { code: 'ENOENT' });
      assert.equal((await exports()).length, ++expected);
    } else {
      await app.evaluate(() => globalThis.syntheticExportGate.arm());
      await once.click();
      await app.evaluate(() => Promise.race([globalThis.syntheticExportGate.reached,
        new Promise((_, reject) => setTimeout(() => reject(new Error('Test export boundary was not reached')), 5000).unref())]));
      await approval.waitFor({ state: 'hidden' });
      if (label === 'Before-write') assert.deepEqual(await exports(), []);
      else expected++;
    }
    try {
      await revoke.click({ timeout: 4000 });
      await approval.waitFor({ state: 'hidden' });
      await revoke.waitFor({ state: 'hidden' });
      await assert.rejects(decide(pending, 'once'), /结束/);
    } finally {
      if (gated) await app.evaluate(() => globalThis.syntheticExportGate.release());
    }
    await draft.waitFor();
    await pane.getByRole('alert').filter({ hasText: '本机 Runtime 未完成' }).waitFor({ timeout: 5000 });
    if (gated) assert.equal(await app.evaluate(() => globalThis.syntheticExportGate.restore()), expected);
    assert.equal((await exports()).length, expected);
    if (policy === 'allow-all') assert.equal(await readFile(trust, 'utf8'), 'ask');
    else await assert.rejects(stat(trust), { code: 'ENOENT' });
  }
});

test('the workbench keeps the same composer across the drawer breakpoint and exposes narrow session navigation', { timeout: 25000 }, async t => {
  const rig = await setup(t);
  const app = await rig.launch();
  const page = await app.firstWindow();
  const draft = page.getByRole('textbox', { name: '问题' });
  const sessions = page.getByRole('button', { name: '会话', exact: true });
  const workbench = page.getByRole('main', { name: '工作台' });
  await workbench.getByRole('heading', { name: '拖入 CSV 或 Excel' }).waitFor();
  await page.getByRole('heading', { name: 'Scenix', level: 1 }).waitFor();
  assert.equal(await page.locator('.toolbar-actions:visible button').count(), 1);
  assert.equal(await workbench.locator('.composer').evaluate(node => getComputedStyle(node).maxWidth), '760px');
  if (process.platform === 'win32') {
    await workbench.getByRole('heading', { name: '拖入 CSV 或 Excel 开始分析', exact: true }).waitFor();
    const metrics = await workbench.evaluate(async area => {
      await document.fonts.ready;
      const get = selector => area.querySelector(selector).getBoundingClientRect();
      return [get('.chat-empty').width, get('.composer button[type=submit]').width,
        get('.composer button[type=submit]').height, area.querySelectorAll('input[type=file]').length,
        document.fonts.check('600 22px "Scenix UI SC"', '销售'), document.fonts.check('400 13px "Inter Tight"', 'CSV')];
    });
    assert.deepEqual(metrics, [540, 30, 30, 1, true, true]);
    await workbench.locator('.composer .import').getByText('附件').waitFor();
  }
  const invalid = join(rig.profile, 'invalid.txt');
  await writeFile(invalid, 'not a dataset');
  await workbench.getByLabel('导入 CSV').setInputFiles(invalid);
  await workbench.getByRole('alert').filter({ hasText: '检查文件后重新导入' }).waitFor();
  await draft.fill('保留这段草稿');
  const original = await draft.elementHandle();
  await page.setViewportSize({ width: 1100, height: 750 });
  await draft.waitFor();
  assert.equal(await draft.inputValue(), '保留这段草稿');
  assert.equal(await original.evaluate(node => node === document.querySelector('textarea[aria-label="问题"]')), true);
  await page.setViewportSize({ width: 700, height: 750 });
  const navigation = page.getByRole('navigation', { name: '会话' });
  await navigation.waitFor({ state: 'hidden' });
  const toolbar = page.locator('.project-pane:visible .toolbar');
  assert.equal(await toolbar.getByRole('button').count(), 2);
  await toolbar.getByRole('button', { name: 'Pi Runtime' }).waitFor();
  await sessions.click();
  await navigation.getByRole('button', { name: '新建对话' }).waitFor();
  await page.keyboard.press('Escape');
  await navigation.waitFor({ state: 'hidden' });
  assert.equal(await sessions.evaluate(node => node === document.activeElement), true);
  await page.setViewportSize({ width: 1101, height: 750 });
  await navigation.waitFor();
  assert.equal(await draft.inputValue(), '保留这段草稿');
  // At 125% scaling the requested 1101px viewport spans 1377 physical pixels.
  const viewport = await page.evaluate(() => ({
    width: document.documentElement.getBoundingClientRect().width,
    scale: window.devicePixelRatio,
  }));
  assert.ok(Math.abs(viewport.width - 1101) * viewport.scale < 1);
  assert.ok(Math.abs((await workbench.boundingBox()).width - (viewport.width - 240)) < 0.01);
  assert.equal((await navigation.boundingBox()).width, 240);
  assert.equal(await page.getByRole('button', { name: '对话', exact: true }).count(), 0);
  assert.equal(await page.getByText('已发给模型的内容').count(), 0);
  assert.equal(rig.requests.length, 0);
  await page.getByRole('button', { name: 'Pi', exact: false }).click();
  const runtime = page.getByRole('dialog', { name: 'Runtime' });
  await runtime.getByText('fixture', { exact: false }).waitFor();
  assert.doesNotMatch(await runtime.innerText(), /Codex|Claude Code|Cursor|Antigravity/);
  assert.equal(rig.requests.length, 0);
});

test('Composer completes the empty hint with either key and respects native caret, focus and IME', { timeout: 25000 }, async t => {
  const rig = await setup(t);
  const page = await (await rig.launch()).firstWindow();
  const input = page.getByRole('textbox', { name: '问题' });
  const hint = page.locator('.ghost-overlay');
  const suggestion = await hint.locator('span').innerText();
  await input.focus();
  await input.press('Tab');
  assert.equal(await input.inputValue(), suggestion);
  assert.equal(await input.evaluate(node => node.selectionStart), suggestion.length);
  await input.press('Tab');
  assert.equal(await page.getByRole('button', { name: '发送' }).evaluate(node => node === document.activeElement), true);
  await input.fill(' ');
  await hint.waitFor({ state: 'hidden' });
  await input.clear();
  await hint.waitFor();
  await input.dispatchEvent('compositionstart');
  await hint.waitFor({ state: 'hidden' });
  await input.press('ArrowRight');
  assert.equal(await input.inputValue(), '');
  await input.dispatchEvent('compositionend');
  await hint.waitFor();
  await input.press('ArrowRight');
  assert.equal(await input.inputValue(), suggestion);
  await input.evaluate(node => node.setSelectionRange(0, 0));
  await input.press('ArrowRight');
  assert.equal(await input.evaluate(node => node.selectionStart), 1);
  assert.equal(rig.requests.length, 0);
});

test('the workbench inverts controls and keyboard focus without calling the model', { timeout: 25000 }, async t => {
  const rig = await setup(t);
  const page = await (await rig.launch()).firstWindow();
  const draft = page.getByRole('textbox', { name: '问题' });
  const send = page.getByRole('button', { name: '发送' });
  const session = page.getByRole('navigation', { name: '会话' }).getByRole('button', { name: '当前会话' });
  await draft.fill('尚未发送的草稿');
  await draft.press('Tab');
  assert.equal(await send.evaluate(node => node.matches(':focus-visible')), true);
  assert.equal(await session.getAttribute('aria-current'), 'true');
  // Chromium snaps outlines to device pixels (e.g. 1.6 CSS px at 125% scaling).
  const focusWidth = await page.evaluate(() => {
    const reference = document.createElement('span');
    reference.style.outline = '2px solid';
    document.body.append(reference);
    const width = getComputedStyle(reference).outlineWidth;
    reference.remove();
    return width;
  });

  for (const [colorScheme, bg, surface, accent, foreground, info] of [
    ['light', 'oklch(0.985 0 0)', 'oklch(1 0 0)', 'oklch(0.18 0 0)', 'oklch(1 0 0)', 'oklch(0.58 0.16 245)'],
    ['dark', 'oklch(0.145 0 0)', 'oklch(0.19 0 0)', 'oklch(0.96 0 0)', 'oklch(0.145 0 0)', 'oklch(0.7 0.14 245)'],
  ]) {
    await page.emulateMedia({ colorScheme });
    const tokens = await page.evaluate(() => {
      const theme = getComputedStyle(document.documentElement);
      return ['--bg', '--surface', '--accent', '--accent-fg', '--c1', '--info']
        .map(name => theme.getPropertyValue(name).trim());
    });
    assert.deepEqual(tokens, [bg, surface, accent, foreground, accent, info], colorScheme);
    // Let the design's color transition settle before sampling the final colors.
    await send.evaluate(node => Promise.allSettled(node.getAnimations().map(a => a.finished)));
    assert.deepEqual(await send.evaluate(node => {
      const style = getComputedStyle(node);
      return [style.backgroundColor, style.color, style.outlineColor, style.outlineStyle, style.outlineWidth];
    }), [accent, foreground, accent, 'solid', focusWidth], colorScheme);
    assert.deepEqual(await session.evaluate(node => {
      const style = getComputedStyle(node);
      return [style.backgroundColor, style.borderTopColor, style.color];
    }), [accent, accent, foreground], colorScheme);
  }
  assert.equal(rig.requests.length, 0);
});

test('dashboard versions stay inline until selected and survive reopening the workspace', { timeout: 45000 }, async t => {
  const rig = await setup(t);
  const csv = join(rig.profile, 'orders.csv');
  await writeFile(csv, 'month,region,orders\n1,north,10\n1,south,20\n');
  let app = await rig.launch();
  let page = await app.firstWindow();
  await createOrderChart(page, csv);
  const draft = page.getByRole('textbox', { name: '问题' });
  await draft.fill('再次分析这份 CSV');
  await draft.press('Enter');
  const cards = page.locator('button.artifact-card');
  await cards.nth(1).waitFor({ timeout: 8000 });
  const panel = page.getByRole('complementary', { name: '可视化产出' });
  assert.equal(await panel.count(), 0);
  await cards.first().click();
  await panel.getByRole('table').waitFor();
  const filter = panel.getByRole('combobox', { name: 'region' });
  await filter.selectOption({ label: 'north' });
  await panel.getByRole('cell', { name: '10', exact: true }).waitFor();
  const versions = panel.getByRole('combobox', { name: '切换可视化版本' });
  await versions.selectOption({ label: 'v2 · 按月统计订单' });
  await panel.getByRole('cell', { name: '30', exact: true }).waitFor();
  assert.equal(await cards.nth(1).getAttribute('aria-pressed'), 'true');
  assert.equal(await cards.first().getAttribute('aria-pressed'), 'false');
  await draft.fill('断点切换保留草稿');
  const sessionNav = page.getByRole('navigation', { name: '会话' });
  const sessionToggle = page.getByRole('button', { name: '会话', exact: true });
  for (const width of [1101, 1100, 861, 860, 720]) {
    await page.setViewportSize({ width, height: 750 });
    if (width > 1100) assert.equal((await sessionNav.boundingBox()).width, 240);
    else await sessionNav.waitFor({ state: 'hidden' });
    if (width <= 860) {
      await page.locator('.chat[inert]').waitFor({ state: 'attached' });
      assert.equal(await draft.isVisible(), false);
      assert.equal((await panel.boundingBox()).width, width);
    } else {
      await draft.waitFor();
      assert.ok((await draft.boundingBox()).width > 0);
      assert.ok((await panel.boundingBox()).width >= 460);
    }
  }
  await sessionToggle.click();
  await sessionNav.locator('button[aria-current="true"]').waitFor();
  assert.equal(await sessionNav.evaluate(node => getComputedStyle(node).position), 'absolute');
  await page.keyboard.press('Escape');
  await sessionNav.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 1280, height: 790 });
  assert.equal(await draft.inputValue(), '断点切换保留草稿');
  assert.equal(await versions.inputValue(), await cards.nth(1).getAttribute('data-artifact-id'));
  const output = join(rig.profile, 'export.csv');
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, output);
  await panel.getByRole('button', { name: '导出 CSV' }).click();
  await panel.getByText('已导出 CSV', { exact: true }).waitFor();
  assert.match(await readFile(output, 'utf8'), /"1",30/);
  const chart = panel.locator('[data-chart] svg');
  await chart.waitFor();
  const splitChartWidth = (await chart.boundingBox()).width;
  const gridColumns = () => panel.locator('.artifact-charts').evaluate(node => getComputedStyle(node).gridTemplateColumns.split(' ').length);
  assert.equal(await gridColumns(), 1);
  await panel.getByRole('button', { name: '全屏', exact: true }).click();
  await panel.getByRole('button', { name: '退出全屏', exact: true }).waitFor();
  assert.equal(await gridColumns(), 2);
  assert.equal(await draft.isVisible(), false);
  await page.waitForFunction(previous => document.querySelector('[data-chart] svg').getBoundingClientRect().width > previous, splitChartWidth, { timeout: 4000 });
  await page.keyboard.press('Escape');
  await draft.waitFor();
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  await rig.close();
  app = await rig.launch();
  page = await app.firstWindow();
  const restoredCards = page.locator('button.artifact-card');
  await restoredCards.nth(1).waitFor();
  await restoredCards.first().click();
  await page.getByRole('cell', { name: '10', exact: true }).waitFor();
});

test('a saved Canvas keeps its layout through version switching, saving again and restarting', { timeout: 40000 }, async t => {
  const rig = await setup(t);
  const csv = join(rig.profile, 'orders.csv');
  await writeFile(csv, 'month,region,orders\n1,north,10\n1,south,20\n');
  const page = await (await rig.launch()).firstWindow();
  await createOrderChart(page, csv);
  const requestsBeforeCanvasActions = rig.requests.length;
  await orderCard(page).click();
  const panel = artifactPanel(page);
  const layout = panel.getByRole('combobox', { name: '布局' });
  const save = panel.getByRole('button', { name: '保存', exact: true });
  await layout.selectOption('wide');
  await save.click();
  await panel.getByText('已保存', { exact: true }).waitFor();
  await page.getByRole('button', { name: '打开已保存的 Canvas' }).click();
  const versions = panel.getByRole('combobox', { name: '切换可视化版本' });
  await versions.waitFor();
  const savedId = await versions.inputValue();
  assert.equal(await layout.inputValue(), 'wide');
  await versions.selectOption({ label: 'v1 · 按月统计订单' });
  assert.equal(await orderCard(page).getAttribute('aria-pressed'), 'true');
  await layout.selectOption('standard');
  await versions.selectOption(savedId);
  assert.equal(await orderCard(page).getAttribute('aria-pressed'), 'false');
  assert.equal(await layout.inputValue(), 'wide');
  await save.click();
  await panel.getByText('已保存', { exact: true }).waitFor();
  await rig.close();
  const reopened = await (await rig.launch()).firstWindow();
  await reopened.getByRole('button', { name: '打开已保存的 Canvas' }).click();
  assert.equal(await artifactPanel(reopened).getByRole('combobox', { name: '布局' }).inputValue(), 'wide');
  assert.equal(rig.requests.length, requestsBeforeCanvasActions);
});

test('dashboard generation shows progress and an actionable error, then produces a recoverable empty filter', { timeout: 30000 }, async t => {
  let calls = 0;
  const rig = await setup(t, async (response, messages) => {
    if (messages.at(-1).role === 'tool') return respond(response);
    calls++;
    return respond(response, tool(`dashboard_${calls}`, 'csv_dashboard', {
      title: '按月统计订单', dimension: calls === 1 ? 'missing_column' : 'month', metric: 'orders', filterColumn: 'region',
    }));
  });
  const csv = join(rig.profile, 'orders.csv');
  await writeFile(csv, 'month,region,orders\n1,north,10\n1,south,\n');
  const page = await (await rig.launch()).firstWindow();
  await page.getByLabel('导入 CSV').setInputFiles(csv);
  await page.getByText('orders.csv', { exact: true }).waitFor();
  await page.evaluate(() => {
    const observer = new MutationObserver(records => {
      if (!records.some(record => [...record.addedNodes].some(node => node.textContent.includes('正在生成可视化')))) return;
      document.body.dataset.sawArtifactLoading = 'true';
      observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  const input = page.getByRole('textbox', { name: '问题' });
  await input.fill('分析缺失或空值');
  await input.press('Enter');
  const failed = page.locator('.artifact-progress').filter({ hasText: '可视化生成失败' });
  await failed.getByText(/missing_column/).waitFor();
  assert.equal(await page.locator('body').getAttribute('data-saw-artifact-loading'), 'true');
  await failed.getByRole('button', { name: '重试' }).click();
  await orderCard(page).click();
  const panel = artifactPanel(page);
  const filter = panel.getByRole('combobox', { name: 'region' });
  await filter.selectOption({ label: 'south' });
  await panel.getByText('当前筛选没有结果。试试其他筛选值。').waitFor();
  assert.equal(await panel.getByRole('button', { name: '导出 CSV' }).isDisabled(), true);
  await filter.selectOption({ label: '全部' });
  await panel.getByRole('cell', { name: '10', exact: true }).waitFor();
  assert.equal(calls, 2);
});

async function createOrderChart(page, csv) {
  await page.getByRole('main', { name: '工作台' }).getByLabel('导入 CSV').setInputFiles(csv);
  await page.getByText('orders.csv', { exact: true }).waitFor({ timeout: 8000 });
  const input = page.getByRole('textbox', { name: '问题' });
  await input.fill('分析这份 CSV');
  await input.press('Enter');
  await page.getByText('按月统计订单', { exact: true }).waitFor({ timeout: 8000 });
  await page.getByRole('status').waitFor({ state: 'hidden', timeout: 8000 });
}

const a2uiRejectionCases = ['Chart', 'missing messages'].flatMap(type =>
  ['none', 'dashboard', 'card'].map(recovery => [type, recovery]));
for (const [rejectionType, recovery] of a2uiRejectionCases) {
  const outcome = recovery === 'none' ? 'shows a retry hint without a dashboard' : `allows ${recovery} recovery`;
  test(`A2UI ${rejectionType} rejection ${outcome}`, { timeout: 35000 }, async t => {
    const rig = await setup(t, async (response, messages) => {
      const last = messages.at(-1);
      if (last.role === 'user') {
        if (JSON.stringify(last.content).includes('只回复文字')) return respond(response, undefined, '这次只回复文字。');
        return respond(response, tool('invalid_chart', 'a2ui_render', rejectionType === 'missing messages' ? {} : { messages: [
          { version, createSurface: { surfaceId: 'rejected-chart', catalogId } },
          { version, updateComponents: { surfaceId: 'rejected-chart', components: [
            { id: 'root', component: 'Chart', spec: { mark: 'bar' }, rows: { path: '/rows' } },
          ] } },
        ] }));
      }
      if (last.tool_call_id === 'invalid_chart') {
        if (recovery === 'dashboard') return respond(response, tool('correct_dashboard', 'csv_dashboard', {
          title: '按月统计订单', dimension: 'month', metric: 'orders',
        }));
        if (recovery === 'card') return respond(response, fixture([{ role: 'user', content: '生成订单摘要卡片' }]));
      }
      respond(response, undefined, '已完成。');
    });
    const csv = join(rig.profile, 'orders.csv');
    await writeFile(csv, 'month,orders\n1,10\n1,20\n2,7\n');
    const page = await (await rig.launch()).firstWindow();
    const chat = page.getByRole('main', { name: '工作台' });
    await page.getByLabel('导入 CSV').setInputFiles(csv);
    await page.getByText('orders.csv', { exact: true }).waitFor({ timeout: 8000 });
    const input = chat.getByRole('textbox', { name: '问题' });
    await input.fill(recovery === 'card' ? '生成订单摘要卡片' : '按月统计订单总数，生成图表');
    await input.press('Enter');
    await chat.getByText('已完成。', { exact: true }).waitFor({ timeout: 8000 });
    await chat.getByRole('status').waitFor({ state: 'hidden', timeout: 8000 });

    assert.equal(rig.requests.length, recovery === 'none' ? 2 : 3);
    const rejection = rig.requests[1].at(-1);
    assert.equal(rejection.tool_call_id, 'invalid_chart');
    assert.match(JSON.stringify(rejection.content), rejectionType === 'missing messages'
      ? /messages: missing/ : /请使用 Column、Row、Text 或 Button。/);
    assert.equal(await page.locator('[data-surface-id="rejected-chart"]').count(), 0);
    const dashboard = chat.locator('[data-surface-id="csv-dashboard"]');
    const panel = artifactPanel(page);
    assert.equal(await panel.count(), 0, 'a recovery should not open the panel without a click');
    const alert = chat.getByRole('alert');
    if (recovery === 'none') {
      assert.equal(await dashboard.count(), 0);
      assert.equal(await chat.locator('[data-chart] svg').count(), 0);
      assert.equal(await alert.isVisible(), true, 'expected a visible alert after the model stopped');
      assert.match(await alert.innerText(), process.platform === 'win32' ? /未能生成.*，重试/ : /未能生成.*请重试/);
      await input.fill('只回复文字');
      await input.press('Enter');
      await chat.getByText('这次只回复文字。', { exact: true }).waitFor({ timeout: 8000 });
      await chat.getByRole('status').waitFor({ state: 'hidden', timeout: 8000 });
      assert.equal(await alert.count(), 0);
    } else if (recovery === 'dashboard') {
      await dashboard.click();
      await panel.waitFor();
      assert.equal(await dashboard.getAttribute('aria-pressed'), 'true');
      const plot = panel.locator('[data-chart] svg');
      await plot.locator('[aria-label="month: 1; 数值: 30"]').waitFor({ timeout: 8000 });
      await plot.locator('[aria-label="month: 2; 数值: 7"]').waitFor({ timeout: 8000 });
      assert.equal(await alert.count(), 0);
    } else {
      assert.equal(rig.requests[2].at(-1).tool_call_id, 'create_card');
      await chat.locator('[data-surface-id="card"]').getByText('原始标题', { exact: true }).waitFor({ timeout: 8000 });
      assert.equal(await dashboard.count(), 0);
      assert.equal(await alert.count(), 0, 'a successful A2UI retry should clear the error');
    }
  });
}

test('notification navigation reveals the originating approval without deciding it', { timeout: 35000 }, async t => {
  const heldExport = holdFirstExport(t);
  const rig = await setup(t, heldExport.reply);
  const folder = join(rig.profile, 'orders-project');
  const csv = join(folder, 'orders.csv');
  await mkdir(folder);
  await writeFile(csv, 'month,region,orders\n1,north,10\n1,south,20\n');
  const app = await rig.launch();
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, folder);
  const page = await app.firstWindow();
  const nav = page.getByRole('navigation', { name: '会话' });
  await nav.getByRole('button', { name: '新建对话' }).click();
  await nav.getByRole('button', { name: /orders-project/ }).waitFor();
  await createOrderChart(page, csv);
  const outside = join(rig.profile, 'outside.csv');
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, outside);
  await orderCard(page).click();
  const panel = artifactPanel(page);
  await panel.getByRole('button', { name: '导出 CSV' }).click();
  await panel.getByRole('alert').filter({ hasText: process.platform === 'win32' ? '将 CSV 导出到项目文件夹内。' : '请将 CSV 导出到项目文件夹内。' }).waitFor();
  await assert.rejects(readFile(outside), { code: 'ENOENT' });
  await panel.getByRole('button', { name: '关闭' }).click();
  await page.setViewportSize({ width: 1040, height: 750 });
  const projects = await page.evaluate(() => window.scenix.projects());
  const origin = projects.find(project => project.label === 'orders-project');
  assert.ok(origin);
  // Feed the real approval phase to the production adapter. Only native delivery
  // and window raising are replaced, so the click uses the real IPC bridge.
  const notification = await app.evaluateHandle(({ app, BrowserWindow }, project) => {
    const { join } = process.getBuiltinModule('node:path');
    const { createRequire } = process.getBuiltinModule('node:module');
    const { EventEmitter } = process.getBuiltinModule('node:events');
    const main = join(app.getAppPath(), 'src/main.mjs');
    const { notifyWorkspacePhase } = createRequire(main)('./workspace-notifications.mjs');
    const { webContents } = BrowserWindow.getAllWindows()[0];
    const originalSend = webContents.send;
    const send = originalSend.bind(webContents);
    const window = { isDestroyed: () => webContents.isDestroyed(), show() {}, focus() {} };
    let shown;
    class Notification extends EventEmitter {
      static isSupported() { return true; }
      show() { shown = this; }
    }
    webContents.send = (channel, ...args) => {
      send(channel, ...args);
      const [event] = args;
      if (channel !== 'scenix:event' || event?.workspaceId !== project.id || event.type !== 'phase' || event.phase !== 'awaiting') return;
      webContents.send = originalSend;
      notifyWorkspacePhase({ Notification, window, active: 'local', project, event, send: payload => send(channel, payload) });
    };
    return { click: () => shown?.emit('click') ?? false };
  }, origin);
  const input = page.getByRole('textbox', { name: '问题' });
  await input.fill('导出仪表盘');
  await input.press('Enter');
  await heldExport.requested;
  await nav.getByRole('button', { name: '当前会话', exact: true }).click();
  await nav.getByRole('button', { name: '当前会话', exact: true }).and(nav.locator('[aria-current="true"]')).waitFor();
  const waiting = nav.getByRole('button', { name: /orders-project.*待审批/ });
  assert.equal(await waiting.count(), 0);
  heldExport.release();
  await waiting.waitFor();
  assert.equal(await waiting.getAttribute('aria-current'), null);
  const approval = page.getByRole('group', { name: '操作审批' });
  assert.equal(await approval.count(), 0);
  assert.deepEqual(await readdir(folder), ['orders.csv']);
  assert.equal(await app.evaluate((_electron, native) => native.click(), notification), true);
  await notification.dispose();
  await approval.waitFor({ timeout: 3500 });
  await page.locator('.toolbar:visible').getByText('待审批', { exact: true }).waitFor();
  assert.equal(await waiting.getAttribute('aria-current'), 'true');
  assert.equal(await page.locator('.project-pane:visible').getAttribute('aria-label'), 'orders-project');
  assert.deepEqual(await readdir(folder), ['orders.csv']);
  await approval.getByRole('button', { name: '拒绝' }).press('Enter');
  await approval.waitFor({ state: 'hidden' });
  await input.waitFor();
  assert.deepEqual(await readdir(folder), ['orders.csv']);
});

test('a failed artifact filter is visible with the chat covered and clears on retry', { timeout: 30000 }, async t => {
  const rig = await setup(t);
  const csv = join(rig.profile, 'orders.csv');
  await writeFile(csv, 'month,region,orders\n1,north,10\n1,south,20\n');
  const page = await (await rig.launch()).firstWindow();
  await createOrderChart(page, csv);
  await page.setViewportSize({ width: 860, height: 750 });
  await orderCard(page).click();
  const canvas = artifactPanel(page);
  const filter = canvas.getByRole('combobox', { name: 'region' });
  const [csvDir] = (await readdir(rig.profile)).filter(name => name.startsWith('scenix-csv-'));
  assert.ok(csvDir, 'the actual imported CSV database exists');
  const db = join(rig.profile, csvDir, 'data.duckdb');
  await rename(db, db + '.backup');
  try {
    await filter.selectOption({ label: 'north' });
    await canvas.getByRole('alert').waitFor({ timeout: 4500 });
    assert.equal(await page.getByRole('textbox', { name: '问题' }).isVisible(), false);
  } finally {
    await rename(db + '.backup', db);
  }
  await canvas.getByRole('button', { name: '重试', exact: true }).click();
  await canvas.getByRole('alert').waitFor({ state: 'hidden', timeout: 4500 });
  await canvas.locator('svg [aria-label*="数值: 10"]').waitFor({ timeout: 4500 });
});

test('chart bars and axis labels follow the workbench theme without recreating the chart', { timeout: 23000 }, async t => {
  const rig = await setup(t);
  const csv = join(rig.profile, 'orders.csv');
  await writeFile(csv, 'month,region,orders\n1,north,10\n1,south,20\n');
  const page = await (await rig.launch()).firstWindow();
  await page.emulateMedia({ colorScheme: 'light' });
  await createOrderChart(page, csv);
  await orderCard(page).click();
  const svg = page.locator('[data-chart] svg');
  const axis = svg.locator('.role-axis-label text').first();
  const bar = svg.locator('[aria-label*="数值: 30"]');
  const barColor = () => bar.evaluate(node => getComputedStyle(node).fill);
  const labelColor = () => axis.evaluate(node => getComputedStyle(node).fill);
  const before = await labelColor();
  const original = await svg.elementHandle();
  const requests = rig.requests.length;
  assert.equal(await barColor(), 'oklch(0.18 0 0)');
  await page.emulateMedia({ colorScheme: 'dark' });
  assert.equal(await barColor(), 'oklch(0.96 0 0)');
  assert.notEqual(await labelColor(), before);
  assert.equal(await original.evaluate(node => node === document.querySelector('[data-chart] svg')), true);
  assert.equal(rig.requests.length, requests);
});

test('an unconfigured profile stays in setup and cannot call the workbench', { timeout: 25000 }, async t => {
  const rig = await setup(t);
  const page = await (await rig.launch({ onboarding: true })).firstWindow();
  await page.getByRole('heading', { name: '选择 Runtime' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Pi Runtime' }).count(), 0);
  await assert.rejects(() => page.evaluate(() => window.scenix.projects()), /请先完成配置/);
  assert.equal(rig.requests.length, 0);
});

test('a failed sample-setting write keeps the prior policy and leaves the chart mounted', { timeout: 30000 }, async t => {
  const rig = await setup(t);
  const csv = join(rig.profile, 'orders.csv');
  await writeFile(csv, 'month,region,orders\n1,north,10\n1,south,20\n');
  const page = await (await rig.launch()).firstWindow();
  await createOrderChart(page, csv);
  await page.setViewportSize({ width: 860, height: 750 });
  await orderCard(page).click();
  const canvas = artifactPanel(page);
  const bar = canvas.locator('svg [aria-label*="数值: 30"]');
  await bar.waitFor({ timeout: 8000 });
  const expanded = await canvas.elementHandle();
  assert.equal(await sampleSharing(page), true);
  const requests = rig.requests.length;

  // Force the real atomic rename to fail even with elevated file permissions.
  const history = join(rig.profile, 'electron', 'workspace-local.json');
  const backup = history + '.backup';
  await rename(history, backup);
  try {
    await mkdir(history);
    try {
      await assert.rejects(setSampleSharing(page, false), /EISDIR|ENOTDIR|EEXIST|EPERM|ENOTEMPTY/);
      assert.equal(await sampleSharing(page), true);
      assert.equal(JSON.parse(await readFile(backup, 'utf8')).samples, true);
      assert.equal(await expanded.evaluate(node => node.isConnected), true);
      await bar.waitFor();
    } finally {
      await rmdir(history);
    }
  } finally {
    await rename(backup, history);
  }
  await setSampleSharing(page, false);
  assert.equal(await sampleSharing(page), false);
  assert.equal(JSON.parse(await readFile(history, 'utf8')).samples, false);
  await bar.waitFor();
  assert.equal(rig.requests.length, requests);
});

test('Scenix renders a Pi session inline and filters and restores a real CSV dashboard without another model request', { timeout: 55000 }, async t => {
  const rig = await setup(t);
  const { profile, requests } = rig;
  const csv = join(profile, '订单 明细.csv');
  await writeFile(csv, 'month,region,orders,internal_note\n1,north,10,private-watermark\n1,south,20,hidden-sample\n2,north,15,other\n');
  const history = join(profile, 'electron');
  await mkdir(history);
  await writeFile(join(history, 'workspace-local.json'), JSON.stringify({ samples: false, turns: [], surfaces: [] }));
  const page = await (await rig.launch()).firstWindow();
  assert.equal(await sampleSharing(page), false);
  const input = page.getByRole('textbox', { name: '问题' });
  const send = page.getByRole('button', { name: '发送' });
  await input.fill('生成互动卡片');
  await send.click();

  const card = page.locator('[data-surface-id="card"]');
  await card.getByText('原始标题', { exact: true }).waitFor({ timeout: 8000 });
  const original = await card.elementHandle();
  await card.getByRole('button', { name: '帮我拟标题' }).click();
  await card.getByText('新标题', { exact: true }).waitFor({ timeout: 8000 });
  assert.equal(await original.evaluate(node => node === document.querySelector('[data-surface-id="card"]')), true);
  const actionRequest = requests.find(messages => JSON.stringify(messages.at(-1).content).includes('suggest_title'));
  assert.ok(actionRequest.some(message => message.tool_calls?.[0]?.id === 'create_card'));

  await page.getByRole('status').waitFor({ state: 'hidden', timeout: 8000 });
  const beforeImport = requests.length;
  await page.getByLabel('导入 CSV').setInputFiles(csv);
  await page.getByText('订单 明细.csv', { exact: true }).waitFor({ timeout: 8000 });
  assert.equal(requests.length, beforeImport);
  await input.fill('分析这份 CSV');
  await send.click();
  await orderCard(page).click();
  const dashboard = artifactPanel(page);
  const plot = dashboard.locator('[data-chart] svg');
  await plot.locator('[aria-label*="数值: 30"]').waitFor({ timeout: 10000 });
  await page.getByRole('status').waitFor({ state: 'hidden', timeout: 8000 });
  const csvRequest = requests.find(messages => messages.at(-1).tool_call_id === 'inspect_csv');
  assert.match(JSON.stringify(csvRequest.at(-1).content), /internal_note/);
  assert.doesNotMatch(JSON.stringify(requests), /private-watermark|hidden-sample/);
  assert.doesNotMatch(JSON.stringify(csvRequest.at(-1).content), /sampleRows/);
  assert.equal(await page.getByRole('textbox', { name: '请求内容' }).count(), 0);
  await input.fill(`读取原始文件：${csv}`);
  await input.press('Enter');
  const approval = page.getByRole('group', { name: '操作审批' });
  await approval.getByText(/发送给模型/).waitFor({ timeout: 8000 });
  assert.equal(await approval.getByRole('button', { name: '始终允许所有操作' }).count(), 0);
  await approval.getByRole('button', { name: '拒绝' }).press('Enter');
  await page.getByRole('status').waitFor({ state: 'hidden', timeout: 8000 });
  const denied = requests.find(messages => messages.at(-1).tool_call_id === 'raw_read');
  assert.match(JSON.stringify(denied.at(-1).content), /未授权/);
  assert.doesNotMatch(JSON.stringify(requests), /private-watermark|hidden-sample/);

  const originalPlot = await plot.elementHandle();
  const beforeFilter = requests.length;
  const filter = dashboard.getByRole('combobox', { name: 'region' });
  await filter.selectOption({ label: 'north' });
  await plot.locator('[aria-label*="数值: 10"]').waitFor({ timeout: 8000 });
  await filter.selectOption({ label: '全部' });
  await plot.locator('[aria-label*="数值: 30"]').waitFor({ timeout: 8000 });
  assert.equal(await originalPlot.evaluate(node => node === document.querySelector('[data-chart] svg')), true);
  assert.equal(requests.length, beforeFilter);

  const expanded = await dashboard.elementHandle();
  await dashboard.getByRole('button', { name: '全屏', exact: true }).click();
  assert.equal(await expanded.evaluate(node => node.isConnected), true);
  await dashboard.getByRole('combobox', { name: '布局' }).selectOption({ label: '宽屏' });
  await dashboard.getByRole('button', { name: '保存' }).click();
  await dashboard.getByText('已保存').waitFor({ timeout: 8000 });
  await dashboard.getByRole('button', { name: '退出全屏', exact: true }).click();
  const otherCsv = join(profile, 'unrelated.csv');
  await writeFile(otherCsv, 'foreign_only\nforeign-watermark\n');
  await page.getByLabel('导入 CSV').setInputFiles(otherCsv);
  await page.getByText('unrelated.csv', { exact: true }).waitFor({ timeout: 8000 });
  await rig.close();

  await writeFile(csv, 'month,region,orders,internal_note\n1,north,40,updated-secret\n2,north,15,other\n');
  const reopened = await (await rig.launch()).firstWindow();
  await reopened.getByRole('button', { name: '打开已保存的 Canvas' }).click();
  const saved = artifactPanel(reopened);
  const savedPlot = saved.locator('[data-chart] svg');
  await savedPlot.locator('[aria-label*="数值: 30"]').waitFor({ timeout: 8000 });
  assert.equal(await saved.getByRole('combobox', { name: '布局' }).inputValue(), 'wide');
  await reopened.getByRole('textbox', { name: '问题' }).fill('检查当前 CSV');
  await reopened.getByRole('button', { name: '发送' }).click();
  await reopened.getByRole('status').waitFor({ state: 'hidden' });
  const reopenedSource = requests.find(messages => messages.at(-1).tool_call_id === 'source_after_canvas');
  assert.match(JSON.stringify(reopenedSource.at(-1).content), /internal_note/);
  assert.doesNotMatch(JSON.stringify(reopenedSource.at(-1).content), /foreign_only|foreign-watermark|sampleRows/);
  const beforeRefresh = requests.length;
  await saved.getByRole('button', { name: '刷新' }).click();
  await savedPlot.locator('[aria-label*="数值: 40"]').waitFor({ timeout: 8000 });

  const replacement = join(profile, 'updated-orders.csv');
  await writeFile(replacement, 'month,region,orders,note\n1,north,61,首笔订单\n2,north,19,second\n2,north,0,third\n2,north,0,fourth-private-row\n');
  await saved.getByLabel('替换 Canvas CSV').setInputFiles(replacement);
  await saved.getByRole('button', { name: '刷新' }).click();
  await savedPlot.locator('[aria-label*="数值: 61"]').waitFor({ timeout: 8000 });
  await saved.getByText('updated-orders.csv', { exact: true }).waitFor({ timeout: 4000 });
  assert.equal(requests.length, beforeRefresh);

  assert.equal(await sampleSharing(reopened), false);
  await setSampleSharing(reopened, true);
  await reopened.getByRole('textbox', { name: '问题' }).fill('分析这份 CSV');
  await reopened.getByRole('button', { name: '发送' }).click();
  await reopened.getByRole('status').waitFor({ state: 'hidden' });
  const latestInspection = requests.filter(messages => messages.at(-1).tool_call_id === 'inspect_csv').at(-1);
  assert.match(JSON.stringify(latestInspection.at(-1).content), /sampleRows/);
  assert.match(JSON.stringify(latestInspection.at(-1).content), /61/);
  const sampled = JSON.parse(latestInspection.at(-1).content);
  assert.equal(sampled.sampleRows.length, 3);
  assert.ok(sampled.sampleRows.some(row => row.note === '首笔订单'));
  assert.doesNotMatch(JSON.stringify(latestInspection), /fourth-private-row/);

  await setSampleSharing(reopened, false);
  await reopened.getByRole('textbox', { name: '问题' }).fill('分析这份 CSV');
  await reopened.getByRole('button', { name: '发送' }).click();
  await reopened.getByRole('status').waitFor({ state: 'hidden' });
  assert.doesNotMatch(JSON.stringify(requests.at(-1)), /sampleRows/);
});

test('project sessions are queued independently and approvals never grant trust to another project', { timeout: 40000 }, async t => {
  const names = ['alpha', 'beta', 'gamma', 'delta'];
  const gates = new Map(names.map(name => [name, Promise.withResolvers()]));
  const threeRunning = Promise.withResolvers();
  const started = [];
  const heldExport = holdFirstExport(t);
  const rig = await setup(t, async (response, messages) => {
    const last = messages.at(-1);
    const match = last.role === 'user' && JSON.stringify(last.content).match(/并行 (alpha|beta|gamma|delta)/);
    if (last.role === 'user' && JSON.stringify(last.content).includes('替身请求失败')) {
      response.writeHead(400, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'Fixture failure' } }));
      return;
    }
    if (!match) return heldExport.reply(response, messages);
    const name = match[1];
    started.push(name);
    if (started.length === 3) threeRunning.resolve();
    await gates.get(name).promise;
    if (!response.destroyed) respond(response, undefined, '完成 ' + name);
  });
  t.after(() => {
    for (const gate of gates.values()) gate.resolve();
  });
  const folders = names.map(name => join(rig.profile, name));
  await Promise.all(folders.map(folder => mkdir(folder)));
  const alphaCsv = join(folders[0], 'orders.csv');
  const betaCsv = join(folders[1], 'orders.csv');
  for (const csv of [alphaCsv, betaCsv]) {
    await writeFile(csv, 'month,region,orders\n1,north,10\n1,south,20\n');
  }
  const app = await rig.launch();
  await app.evaluate(({ dialog }, folders) => {
    let index = 0;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folders[index++]] });
  }, folders);
  const page = await app.firstWindow();
  const nav = page.getByRole('navigation', { name: '会话' });
  const project = name => nav.getByRole('button', { name: new RegExp(name) });
  // Exercise the composer keyboard shortcut; the other UI flows cover clicking
  // Send. Repeated pointer stability waits otherwise dominate this hidden-window test.
  const send = async text => {
    const input = page.getByRole('textbox', { name: '问题' });
    await input.fill(text);
    // A terminal badge can precede the IPC reply while history is persisted.
    await page.getByRole('button', { name: '发送', exact: true }).and(page.locator(':enabled')).waitFor();
    await input.press('Enter');
  };

  for (const name of names) {
    await nav.getByRole('button', { name: '新建对话' }).click({ timeout: 3000 });
    await project(name).waitFor();
    await send('并行 ' + name);
  }
  await threeRunning.promise;
  await nav.getByRole('button', { name: /delta.*排队/ }).waitFor();
  assert.deepEqual([...started].sort(), ['alpha', 'beta', 'gamma']);
  gates.get('alpha').resolve();
  await nav.getByRole('button', { name: /delta.*运行中/ }).waitFor();
  for (const name of ['beta', 'gamma', 'delta']) gates.get(name).resolve();
  await page.getByText('完成 delta', { exact: true }).waitFor();
  await project('alpha').click();
  await page.getByText('完成 alpha', { exact: true }).waitFor();
  const current = page.locator('.project-pane:visible');
  assert.equal(await current.getByText('完成 delta', { exact: true }).count(), 0);

  const chart = async csv => {
    await current.getByLabel('导入 CSV').setInputFiles(csv);
    await current.getByText('orders.csv', { exact: true }).waitFor();
    await send('分析这份 CSV');
    await current.getByText('按月统计订单', { exact: true }).waitFor();
    await page.getByRole('status').waitFor({ state: 'hidden' });
  };
  const files = async folder => (await readdir(folder)).filter(name => name.startsWith('scenix-dashboard-'));
  const approval = page.getByRole('group', { name: '操作审批' });
  await chart(alphaCsv);
  await send('导出仪表盘');
  await heldExport.requested;
  await project('beta').click();
  await project('beta').and(nav.locator('[aria-current="true"]')).waitFor();
  const waitingAlpha = nav.getByRole('button', { name: /alpha.*待审批/ });
  assert.equal(await waitingAlpha.count(), 0);
  heldExport.release();
  await waitingAlpha.waitFor();
  assert.deepEqual(await files(folders[0]), []);
  const betaTurn = Promise.withResolvers();
  // Start a new turn in B while A is still blocked, using the existing held-model fixture.
  gates.set('beta', betaTurn);
  await send('并行 beta');
  await nav.getByRole('button', { name: /beta.*运行中/ }).waitFor();
  await waitingAlpha.waitFor();
  assert.deepEqual(await files(folders[0]), []);
  betaTurn.resolve();
  await nav.getByRole('button', { name: /beta.*完成/ }).waitFor();
  await waitingAlpha.waitFor();
  await send('替身请求失败');
  await nav.getByRole('button', { name: /beta.*出错/ }).waitFor();
  await waitingAlpha.waitFor();
  assert.deepEqual(await files(folders[0]), []);

  // Native notifications are disabled for this executable. A is still reachable in the sidebar.
  await waitingAlpha.click();
  await approval.waitFor();
  assert.deepEqual(await files(folders[0]), []);
  await approval.getByRole('button', { name: '允许一次' }).click();
  await page.getByRole('status').waitFor({ state: 'hidden' });
  assert.equal((await files(folders[0])).length, 1);
  await send('导出仪表盘');
  await approval.getByRole('button', { name: '始终允许所有操作' }).click();
  await page.getByRole('status').waitFor({ state: 'hidden' });
  assert.equal((await files(folders[0])).length, 2);
  await send('导出仪表盘');
  await page.getByRole('status').waitFor({ state: 'hidden' });
  assert.equal((await files(folders[0])).length, 3);
  assert.equal(await approval.count(), 0);

  await project('beta').click();
  await chart(betaCsv);
  await send('导出仪表盘');
  await approval.getByRole('button', { name: '拒绝' }).click();
  await page.getByRole('status').waitFor({ state: 'hidden' });
  assert.deepEqual(await files(folders[1]), []);

  await rig.close();
  const resumed = await (await rig.launch()).firstWindow();
  const resumedNav = resumed.getByRole('navigation', { name: '会话' });
  await resumedNav.getByRole('button', { name: 'alpha', exact: true }).click();
  const resumedProject = resumed.locator('.project-pane:visible');
  await resumedProject.getByText('完成 alpha', { exact: true }).waitFor();
  assert.equal(await resumedProject.getByText('完成 delta', { exact: true }).count(), 0);
  await resumedProject.getByRole('textbox', { name: '问题' }).fill('生成互动卡片');
  await resumedProject.getByRole('button', { name: '发送' }).click();
  await resumedProject.getByText('原始标题', { exact: true }).waitFor();
  const continuation = rig.requests.findLast(messages => JSON.stringify(messages.at(-1).content).includes('生成互动卡片'));
  assert.ok(continuation.some(message => JSON.stringify(message.content).includes('并行 alpha')));
});

test('a card is refused once the dashboard has been shown in the same turn', { timeout: 40000 }, async t => {
  const rig = await setup(t, async (response, messages) => {
    const last = messages.at(-1);
    if (last.role !== 'tool') return respond(response, tool('inspect_csv', 'csv_describe', {}));
    if (last.tool_call_id === 'inspect_csv') {
      return respond(response, tool('show_dashboard', 'csv_dashboard', { title: '按月统计订单', dimension: 'month', metric: 'orders' }));
    }
    if (last.tool_call_id === 'show_dashboard') {
      return respond(response, tool('extra_card', 'a2ui_render', { messages: [
        { version, createSurface: { surfaceId: 'card', catalogId } },
        { version, updateComponents: { surfaceId: 'card', components: [{ id: 'root', component: 'Text', text: '重复的卡片' }] } },
      ] }));
    }
    return respond(response, undefined, '已完成。');
  });
  const csv = join(rig.profile, 'orders.csv');
  await writeFile(csv, 'month,orders\n1,10\n2,20\n');
  const page = await (await rig.launch()).firstWindow();
  await page.getByLabel('导入 CSV').setInputFiles(csv);
  await page.getByText('orders.csv', { exact: true }).waitFor({ timeout: 8000 });
  await page.getByRole('textbox', { name: '问题' }).fill('分析这份 CSV');
  await page.getByRole('button', { name: '发送' }).click();
  await page.getByText('已完成。', { exact: true }).waitFor({ timeout: 10000 });

  const refusal = rig.requests.at(-1).find(message => message.tool_call_id === 'extra_card');
  assert.match(JSON.stringify(refusal.content), /仪表盘已经显示/);
  const chat = page.getByRole('main', { name: '工作台' });
  await chat.getByRole('status').waitFor({ state: 'hidden', timeout: 8000 });
  assert.equal(await chat.getByRole('alert').count(), 0);
  assert.equal(await page.locator('[data-surface-id="card"]').count(), 0);
  assert.equal(await page.locator('[data-surface-id="csv-dashboard"]').count(), 1);
});

test('an Excel workbook imports through the window like a CSV', { timeout: 40000 }, async t => {
  const rig = await setup(t);
  const page = await (await rig.launch()).firstWindow();
  await page.getByLabel('导入 CSV').setInputFiles(fileURLToPath(new URL('./fixtures/sales.xlsx', import.meta.url)));
  await page.getByText('sales.xlsx', { exact: true }).waitFor({ timeout: 10000 });
  assert.equal(rig.requests.length, 0);
});

test('a corrupt XLSX shows a readable error and preserves the previous import until retry', { timeout: 40000 }, async t => {
  const rig = await setup(t, async response => {
    response.writeHead(503).end();
  });
  t.after(() => {
    assert.equal(rig.requests.length, 0, 'Excel imports should not contact the model');
    t.diagnostic('Loopback model requests: 0');
  });

  const sales = fileURLToPath(new URL('./fixtures/sales.xlsx', import.meta.url));
  const corrupt = join(rig.profile, 'corrupt.xlsx');
  const retry = join(rig.profile, 'sales-retry.xlsx');
  await writeFile(corrupt, 'This is a plain text file.');
  await writeFile(retry, await readFile(sales));

  const page = await (await rig.launch()).firstWindow();
  const workbench = page.getByRole('main', { name: '工作台' });
  const picker = workbench.getByLabel('导入 CSV');
  const originalSource = workbench.getByText('sales.xlsx', { exact: true });
  const rowCount = workbench.getByText('4 行 · 本地数据', { exact: true });
  const alert = workbench.getByRole('alert');

  await picker.setInputFiles(sales);
  await originalSource.waitFor({ timeout: 10000 });
  assert.equal(await rowCount.isVisible(), true);

  await picker.setInputFiles(corrupt);
  await alert.waitFor({ timeout: 10000 });
  assert.equal(await originalSource.isVisible(), true);
  assert.equal(await rowCount.isVisible(), true);
  const message = await alert.innerText();
  assert.doesNotMatch(message, /Traceback|BadZipFile|[/\\]/i);
  assert.match(message, /无法读取.*Excel.*另存为.*\.xlsx/);

  await picker.setInputFiles(retry);
  await workbench.getByText('sales-retry.xlsx', { exact: true }).waitFor({ timeout: 10000 });
  assert.equal(await rowCount.isVisible(), true);
  assert.equal(await alert.count(), 0);
});
