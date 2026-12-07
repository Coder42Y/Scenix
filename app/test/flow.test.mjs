import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { access, mkdtemp, mkdir, readdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const appDir = fileURLToPath(new URL('../', import.meta.url));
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


async function setup(t, onRequest = async (response, messages) => respond(response, fixture(messages))) {
  const profile = await mkdtemp(join(tmpdir(), 'scenix-app-test-'));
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
      await app.close();
      app = undefined;
    }
  }
  t.after(async () => {
    try {
      await close();
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      await rm(profile, { recursive: true });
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
    async launch({ provider = 'fixture', model = 'fixture', controlled = false } = {}) {
      const executablePath = process.env.SCENIX_TEST_EXECUTABLE;
      const args = ['--user-data-dir=' + join(profile, 'electron')];
      if (!executablePath) args.unshift(appDir);
      app = await electron.launch({
        cwd: appDir,
        executablePath,
        args,
        env: {
          ...process.env,
          PI_CODING_AGENT_DIR: profile,
          SCENIX_PROVIDER: provider,
          SCENIX_MODEL: model,
          SCENIX_UNATTENDED_TEST: '1',
          SCENIX_TEST_CONTROLLED_RUNTIME: controlled ? '1' : '0',
          TMPDIR: profile,
          PATH: executablePath ? '/usr/bin:/bin:/usr/sbin:/sbin' : process.env.PATH,
        },
        timeout: 12000,
      });
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1280, height: 790 });
      await page.locator('.project-pane:visible input[aria-label="导入 CSV"]:enabled').waitFor();
      assert.equal(await app.evaluate(({ app }) => app.isPackaged), Boolean(executablePath));
      assert.deepEqual(await app.evaluate(({ BrowserWindow }) => (
        BrowserWindow.getAllWindows().map(window => ({ visible: window.isVisible(), focused: window.isFocused() }))
      )), [{ visible: false, focused: false }]);
      return app;
    },
  };
}

async function setSampleSharing(privacy, enabled) {
  const control = privacy.getByRole('checkbox', { name: '发送少量样本行' });
  if (await control.isChecked() !== enabled) await control.click();
  const checked = enabled ? ':checked' : ':not(:checked)';
  await privacy.locator(`.sample-setting input:enabled${checked}`).waitFor({ timeout: 8000 });
}

test('the workbench keeps the same composer across the drawer breakpoint and exposes narrow session navigation', { timeout: 25000 }, async t => {
  const rig = await setup(t);
  const app = await rig.launch();
  const page = await app.firstWindow();
  const draft = page.getByRole('textbox', { name: '问题' });
  const chat = page.getByRole('button', { name: '对话', exact: true });
  const sessions = page.getByRole('button', { name: /^(展开|收起)会话列表$/ });
  const workbench = page.getByRole('main', { name: '工作台' });
  await workbench.getByRole('heading', { name: '拖入 CSV 或 Excel' }).waitFor();
  const invalid = join(rig.profile, 'invalid.txt');
  await writeFile(invalid, 'not a dataset');
  await workbench.getByLabel('导入 CSV').setInputFiles(invalid);
  await workbench.getByRole('alert').filter({ hasText: '检查文件后重新导入' }).waitFor();
  await draft.fill('保留这段草稿');
  const original = await draft.elementHandle();
  await page.setViewportSize({ width: 1100, height: 750 });
  await draft.waitFor({ state: 'hidden' });
  await chat.click();
  assert.equal(await draft.inputValue(), '保留这段草稿');
  assert.equal(await original.evaluate(node => node === document.querySelector('textarea[aria-label="问题"]')), true);
  const navigation = page.getByRole('navigation', { name: '会话' });
  await page.setViewportSize({ width: 721, height: 750 });
  await navigation.waitFor();
  await page.setViewportSize({ width: 720, height: 750 });
  await navigation.waitFor({ state: 'hidden' });
  await sessions.click();
  const current = navigation.getByRole('button', { name: '当前会话' });
  await current.waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-current') === 'true');
  assert.equal((await navigation.boundingBox()).width, 220);
  await page.keyboard.press('Escape');
  await navigation.waitFor({ state: 'hidden' });
  assert.equal(await sessions.evaluate(button => document.activeElement === button), true);
  assert.equal(await sessions.getAttribute('aria-label'), '展开会话列表');
  await sessions.click();
  assert.equal(await sessions.getAttribute('aria-label'), '收起会话列表');
  await page.mouse.click(400, 220);
  await navigation.waitFor({ state: 'hidden' });
  assert.equal(await sessions.evaluate(button => document.activeElement === button), true);
  await page.setViewportSize({ width: 721, height: 750 });
  await navigation.waitFor();
  await page.setViewportSize({ width: 1101, height: 750 });
  await draft.waitFor();
  assert.equal(await draft.inputValue(), '保留这段草稿');
  assert.equal((await page.getByRole('region', { name: '对话栏' }).boundingBox()).width, 360);
  assert.equal((await navigation.boundingBox()).width, 220);
  assert.equal(rig.requests.length, 0);
  await page.getByRole('button', { name: 'Pi', exact: false }).click();
  const runtime = page.getByRole('dialog', { name: 'Runtime' });
  await runtime.getByText('fixture', { exact: false }).waitFor();
  assert.doesNotMatch(await runtime.innerText(), /Claude Code|Cursor|Antigravity/);
  assert.equal(await runtime.getByRole('button', { name: /Codex.*不可用/ }).isDisabled(), true);
  const bindings = await page.evaluate(async () => {
    const status = await window.scenix.request('local', { kind: 'runtime-status' });
    return window.scenix.request('local', { kind: 'runtime-select', runtimeId: 'codex', expectedRevision: status.revision });
  });
  assert.equal(bindings.outcome, 'unavailable');
  assert.equal(bindings.snapshot.selectedRuntimeId, 'pi');
  const inactiveFixture = await page.evaluate(async () => {
    const status = await window.scenix.request('local', { kind: 'runtime-status' });
    return window.scenix.request('local', { kind: 'runtime-select', runtimeId: 'fixture-cli', expectedRevision: status.revision });
  });
  assert.equal(inactiveFixture.outcome, 'unavailable');
  assert.equal(rig.requests.length, 0);
});

test('the last selected overlay remains usable in the narrow workbench', { timeout: 25000 }, async t => {
  const rig = await setup(t);
  const page = await (await rig.launch()).firstWindow();
  const chat = page.getByRole('region', { name: '对话栏' });
  const privacy = page.getByRole('complementary', { name: '已发给模型的内容' });
  const sessions = page.getByRole('navigation', { name: '会话' });
  const openPrivacy = page.getByRole('button', { name: '已发给模型的内容' });
  await page.setViewportSize({ width: 540, height: 750 });
  await chat.waitFor({ state: 'hidden' });
  await openPrivacy.click();
  await privacy.waitFor();
  await page.getByRole('button', { name: '对话', exact: true }).click();
  await privacy.waitFor({ state: 'hidden', timeout: 3000 });
  await chat.waitFor();
  await openPrivacy.click();
  await chat.waitFor({ state: 'hidden', timeout: 3000 });
  await privacy.waitFor();
  await page.getByRole('button', { name: '展开会话列表', exact: true }).click();
  await privacy.waitFor({ state: 'hidden', timeout: 3000 });
  await sessions.getByRole('button', { name: '新建项目' }).waitFor();
  await openPrivacy.click();
  await sessions.waitFor({ state: 'hidden', timeout: 3000 });
  await privacy.waitFor();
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

test('a collapsed narrow chat exposes pending approval and opens it when returning to the project', { timeout: 35000 }, async t => {
  const rig = await setup(t);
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
  await nav.getByRole('button', { name: '新建项目' }).click();
  await nav.getByRole('button', { name: /orders-project/ }).waitFor();
  await createOrderChart(page, csv);
  await page.setViewportSize({ width: 1040, height: 750 });
  await page.getByRole('button', { name: '对话', exact: true }).click();
  const input = page.getByRole('textbox', { name: '问题' });
  await input.fill('导出仪表盘');
  await input.press('Enter');
  const approval = page.getByRole('group', { name: '操作审批' });
  await approval.waitFor({ timeout: 8000 });
  await page.getByRole('button', { name: '收起对话' }).click();
  await approval.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: /对话.*待审批/ }).waitFor({ timeout: 3000 });
  await nav.getByRole('button', { name: '当前会话', exact: true }).click();
  await nav.getByRole('button', { name: /orders-project.*待审批/ }).click();
  await approval.waitFor({ timeout: 3500 });
  assert.deepEqual(await readdir(folder), ['orders.csv']);
  await approval.getByRole('button', { name: '拒绝' }).press('Enter');
  await approval.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '对话', exact: true }).waitFor();
  assert.deepEqual(await readdir(folder), ['orders.csv']);
});

async function chooseFixtureRuntime(page, selected = 'Pi') {
  const chip = page.getByRole('button', { name: `${selected} Runtime`, exact: true });
  if (await chip.getAttribute('aria-expanded') !== 'true') await chip.click();
  await page.getByRole('dialog', { name: 'Runtime' }).getByRole('button', { name: /Fixture CLI/ }).click();
}

// The fixture adapter is deliberately absent from packaged builds.
const unpackagedOnly = Boolean(process.env.SCENIX_TEST_EXECUTABLE);

test('controlled Runtime traverses Main approval, notification, deferred selection and CLI evidence',
  { timeout: 55000, skip: unpackagedOnly }, async t => {
    const exportStarted = Promise.withResolvers();
    const releaseExport = Promise.withResolvers();
    let held = false;
    const rig = await setup(t, async (response, messages) => {
      const call = fixture(messages);
      if (!held && call?.function.name === 'export_dashboard_csv') {
        held = true;
        exportStarted.resolve();
        await releaseExport.promise;
      }
      respond(response, call);
    });
    const folder = join(rig.profile, 'controlled-project');
    const csv = join(folder, 'orders.csv');
    await mkdir(folder);
    await writeFile(csv, 'month,region,orders\n1,north,10\n1,south,20\n');
    const app = await rig.launch({ controlled: true });
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, folder);
    const page = await app.firstWindow();
    const nav = page.getByRole('navigation', { name: '会话' });
    const project = nav.getByRole('button', { name: /controlled-project/ });
    const input = page.getByRole('textbox', { name: '问题' });
    const approval = page.getByRole('group', { name: '操作审批' });
    const inspector = page.getByRole('complementary', { name: '已发给模型的内容' });
    const cliCount = () => app.evaluate(() => globalThis.__scenixTestRuntime.count());
    await nav.getByRole('button', { name: '新建项目' }).click();
    await project.waitFor();
    await createOrderChart(page, csv);

    await input.fill('导出仪表盘');
    await input.press('Enter');
    await exportStarted.promise;
    await nav.getByRole('button', { name: '当前会话', exact: true }).click();
    await page.evaluate(() => window.scenix.activate('local'));
    releaseExport.resolve();
    await nav.getByRole('button', { name: /controlled-project.*待审批/ }).waitFor();
    const beforeClick = rig.requests.length;
    assert.equal(await app.evaluate(() => globalThis.__scenixTestRuntime.clickNotification('controlled-project', 'awaiting')), true);
    await approval.waitFor();
    assert.equal(rig.requests.length, beforeClick);
    assert.equal(await cliCount(), 0);
    assert.deepEqual(await readdir(folder), ['orders.csv']);

    await chooseFixtureRuntime(page);
    await page.getByRole('dialog', { name: 'Runtime' }).getByText(/正在使用 Pi／本轮完成后切换到 Fixture CLI/).waitFor();
    await input.fill('保留这条草稿');
    await app.evaluate(() => globalThis.__scenixTestRuntime.setAvailable(false));
    await approval.getByRole('button', { name: '允许一次' }).click();
    const confirm = page.getByRole('button', { name: '确认继续使用 Pi' });
    await confirm.waitFor();
    assert.equal(await input.inputValue(), '保留这条草稿');
    assert.equal(await page.getByRole('button', { name: '发送', exact: true }).isDisabled(), true);
    const beforeConfirm = rig.requests.length;
    await confirm.click();
    await confirm.waitFor({ state: 'hidden' });
    assert.equal(await input.inputValue(), '保留这条草稿');
    assert.equal(rig.requests.length, beforeConfirm);
    assert.equal(await cliCount(), 0);

    await app.evaluate(() => globalThis.__scenixTestRuntime.setAvailable(true));
    await input.fill('导出仪表盘');
    await input.press('Enter');
    await approval.waitFor();
    await chooseFixtureRuntime(page);
    await page.getByRole('dialog', { name: 'Runtime' }).getByText(/本轮完成后切换到 Fixture CLI/).waitFor();
    assert.equal(await cliCount(), 0);
    await approval.getByRole('button', { name: '拒绝' }).click();
    await page.getByRole('button', { name: 'Fixture CLI Runtime' }).waitFor();
    assert.equal(await cliCount(), 0);
    const beforeCli = rig.requests.length;
    await page.getByRole('button', { name: '已发给模型的内容' }).click();
    await inspector.getByText(/切换至 Fixture CLI 后尚未发出首轮请求/).waitFor();
    await inspector.getByText('下面是上一轮 · Pi').waitFor();
    await input.fill('沿用当前查询');
    await input.press('Enter');
    await inspector.getByText('App 已交给 CLI · 已记录').waitFor();
    await inspector.getByText('Provider 请求正文：未验证').waitFor();
    await inspector.getByText('Provider 响应正文：未验证').waitFor();
    await inspector.getByText('HTTP 状态：未验证').waitFor();
    assert.equal((await inspector.boundingBox()).width, 380);
    assert.equal(await inspector.getByText(/尚未发出首轮请求/).count(), 0);
    const captured = JSON.parse(await inspector.locator('pre').innerText());
    assert.equal(captured.handoff.canvas.dimension, 'month');
    assert.deepEqual(captured.handoff.turns, [{ completed: 'updated-canvas' }]);
    assert.doesNotMatch(JSON.stringify(captured), /analysisKey|stamp|orders\.csv/);
    await page.getByText('Fixture CLI 已处理。', { exact: true }).waitFor();
    assert.equal(await cliCount(), 1);
    assert.equal(rig.requests.length, beforeCli);
  });

test('a cold-saved Canvas handoff verifies schema and omits facts after same-path data replacement',
  { timeout: 45000, skip: unpackagedOnly }, async t => {
    const rig = await setup(t);
    const csv = join(rig.profile, 'orders.csv');
    await writeFile(csv, 'month,region,orders\n1,north,10\n1,south,20\n');
    let page = await (await rig.launch({ controlled: true })).firstWindow();
    await createOrderChart(page, csv);
    await page.getByRole('button', { name: '展开到 Canvas' }).click();
    const canvas = page.getByRole('complementary', { name: 'Canvas' });
    await canvas.getByRole('button', { name: '保存' }).click();
    await canvas.getByText('已保存').waitFor();
    await rig.close();
    // Same name, same column names, different data. Old facts are not relevant.
    await writeFile(csv, 'month,region,orders\n1,north,40\n1,south,50\n');
    page = await (await rig.launch({ controlled: true })).firstWindow();
    await page.getByRole('button', { name: '打开已保存的 Canvas' }).click();
    await chooseFixtureRuntime(page);
    await page.getByRole('button', { name: 'Fixture CLI Runtime' }).waitFor();
    const before = rig.requests.length;
    await page.getByRole('button', { name: '已发给模型的内容' }).click();
    const input = page.getByRole('textbox', { name: '问题' });
    await input.fill('继续此 Canvas');
    await input.press('Enter');
    const pre = page.getByRole('complementary', { name: '已发给模型的内容' }).locator('pre');
    await pre.waitFor();
    const { handoff } = JSON.parse(await pre.innerText());
    assert.deepEqual(handoff, { version: 1, canvas: { dimension: 'month', metric: 'orders', filterColumn: 'region' } });
    await page.getByText('Fixture CLI 已处理。', { exact: true }).waitFor();
    assert.equal(rig.requests.length, before);
  });

test('incompatible same-path data does not turn a saved Canvas SUM into COUNT on handoff',
  { timeout: 45000, skip: unpackagedOnly }, async t => {
    const rig = await setup(t);
    const csv = join(rig.profile, 'orders.csv');
    await writeFile(csv, 'month,region,orders\n1,north,10\n1,south,20\n');
    let page = await (await rig.launch({ controlled: true })).firstWindow();
    await createOrderChart(page, csv);
    await page.getByRole('button', { name: '展开到 Canvas' }).click();
    const saved = page.getByRole('complementary', { name: 'Canvas' });
    await saved.getByRole('button', { name: '保存' }).click();
    await saved.getByText('已保存').waitFor();
    await rig.close();

    // A valid COUNT by month is still possible, but the saved SUM uses orders.
    await writeFile(csv, 'month,region\n1,north\n1,south\n');
    const app = await rig.launch({ controlled: true });
    page = await app.firstWindow();
    await page.getByRole('button', { name: '打开已保存的 Canvas' }).click();
    const canvas = page.getByRole('complementary', { name: 'Canvas' });
    const chart = canvas.locator('svg [aria-label*="数值: 30"]');
    await chart.waitFor();
    await chooseFixtureRuntime(page);
    await page.getByRole('button', { name: 'Fixture CLI Runtime' }).waitFor();
    const before = rig.requests.length;
    await page.getByRole('button', { name: '已发给模型的内容' }).click();
    const input = page.getByRole('textbox', { name: '问题' });
    await input.fill('继续此 Canvas');
    await input.press('Enter');
    await page.getByText(/未更改 Canvas。请确认要使用的列和汇总方式/).waitFor();
    const received = page.getByRole('complementary', { name: '已发给模型的内容' }).locator('pre');
    assert.deepEqual(JSON.parse(await received.innerText()).handoff, { version: 1 });
    assert.equal(await app.evaluate(() => globalThis.__scenixTestRuntime.count()), 1);
    assert.equal(rig.requests.length, before);
    assert.equal(await chart.isVisible(), true);
    assert.equal(await canvas.getByText('Unexpected COUNT').count(), 0);
  });

test('a failed Canvas filter is visible with the chat closed and clears on retry', { timeout: 30000 }, async t => {
  const rig = await setup(t);
  const csv = join(rig.profile, 'orders.csv');
  await writeFile(csv, 'month,region,orders\n1,north,10\n1,south,20\n');
  const page = await (await rig.launch()).firstWindow();
  await createOrderChart(page, csv);
  await page.setViewportSize({ width: 1040, height: 750 });
  await page.getByRole('button', { name: '对话', exact: true }).click();
  await page.getByRole('button', { name: '展开到 Canvas' }).click();
  const workbench = page.getByRole('main', { name: '工作台' });
  const canvas = workbench.getByRole('complementary', { name: 'Canvas', exact: true });
  const filter = canvas.getByRole('combobox', { name: 'region' });
  const [csvDir] = (await readdir(rig.profile)).filter(name => name.startsWith('scenix-csv-'));
  assert.ok(csvDir, 'the actual imported CSV database exists');
  const db = join(rig.profile, csvDir, 'data.duckdb');
  await rename(db, db + '.backup');
  try {
    await filter.selectOption({ label: 'north' });
    await workbench.getByRole('alert').waitFor({ timeout: 4500 });
    assert.equal(await page.getByRole('region', { name: '对话栏' }).isVisible(), false);
  } finally {
    await rename(db + '.backup', db);
  }
  await filter.selectOption({ label: 'south' });
  await workbench.getByRole('alert').waitFor({ state: 'hidden', timeout: 4500 });
  await canvas.locator('svg [aria-label*="数值: 20"]').waitFor({ timeout: 4500 });
});

test('chart axis labels follow the workbench theme without recreating the chart', { timeout: 23000 }, async t => {
  const rig = await setup(t);
  const csv = join(rig.profile, 'orders.csv');
  await writeFile(csv, 'month,region,orders\n1,north,10\n1,south,20\n');
  const page = await (await rig.launch()).firstWindow();
  await page.emulateMedia({ colorScheme: 'light' });
  await createOrderChart(page, csv);
  const svg = page.locator('[data-chart] svg');
  const axis = svg.locator('.role-axis-label text').first();
  const labelColor = () => axis.evaluate(node => getComputedStyle(node).fill);
  const before = await labelColor();
  const original = await svg.elementHandle();
  await page.emulateMedia({ colorScheme: 'dark' });
  assert.notEqual(await labelColor(), before);
  assert.equal(await original.evaluate(node => node === document.querySelector('[data-chart] svg')), true);
});

test('the Pi popover reports an explicitly selected subscription with no login as disconnected', { timeout: 25000 }, async t => {
  async function assertDisconnected(page) {
    await page.getByRole('button', { name: 'Pi Runtime' }).click();
    const runtime = page.getByRole('dialog', { name: 'Runtime' });
    await runtime.getByText(/Pi 未连接/).waitFor({ timeout: 5000 });
    assert.doesNotMatch(await runtime.innerText(), /当前使用/);
  }
  if (process.platform !== 'linux') {
    const rig = await setup(t);
    await writeFile(join(rig.profile, 'auth.json'), '{}');
    const app = await rig.launch({ provider: 'openai-codex', model: 'gpt-5.6-luna' });
    await assertDisconnected(await app.firstWindow());
    assert.equal(rig.requests.length, 0);
    return;
  }

  // This test must not launch via the regular fixture-only wrapper. Set the raw
  // installation explicitly if using that wrapper for the rest of the suite.
  const executable = process.env.SCENIX_SUBSCRIPTION_ELECTRON ?? join(appDir, 'node_modules/electron/dist/electron');
  await access(executable, constants.X_OK).catch(() => {
    throw new Error('Unlinked subscription test requires a raw Electron binary in node_modules or SCENIX_SUBSCRIPTION_ELECTRON.');
  });
  const profile = await mkdtemp(join(tmpdir(), 'scenix-unlinked-'));
  let app;
  t.after(async () => {
    try { await app?.close(); }
    finally { await rm(profile, { recursive: true, force: true }); }
  });
  app = await electron.launch({
    cwd: appDir,
    executablePath: fileURLToPath(new URL('./launch-unlinked-subscription.py', import.meta.url)),
    args: [appDir, `--user-data-dir=${join(profile, 'electron')}`, '--remote-debugging-address=127.0.0.1', '--disable-background-networking'],
    env: {
      ...(process.env.DISPLAY && { DISPLAY: process.env.DISPLAY }),
      ...(process.env.XAUTHORITY && { XAUTHORITY: process.env.XAUTHORITY }),
      SCENIX_SUBSCRIPTION_ELECTRON: executable,
      SCENIX_SUBSCRIPTION_PROFILE: profile,
    },
    timeout: 12000,
  });
  const page = await app.firstWindow();
  const network = [];
  page.on('request', request => { if (/^https?:/.test(request.url())) network.push(request.url()); });
  await assertDisconnected(page);
  const status = await page.evaluate(() => window.scenix.request('local', { kind: 'restore' }));
  assert.equal(status.runtime.options.find(item => item.id === 'pi').state, 'empty');
  assert.equal(status.evidence, undefined);
  assert.deepEqual(network, []);
});

test('a failed sample-setting write is visible in the privacy inspector while chat is closed', { timeout: 45000 }, async t => {
  const rig = await setup(t);
  const csv = join(rig.profile, 'orders.csv');
  await writeFile(csv, 'month,region,orders\n1,north,10\n1,south,20\n');
  const page = await (await rig.launch()).firstWindow();
  await page.getByLabel('导入 CSV').setInputFiles(csv);
  await page.getByText('orders.csv', { exact: true }).waitFor({ timeout: 8000 });
  await page.getByRole('textbox', { name: '问题' }).fill('分析这份 CSV');
  await page.getByRole('button', { name: '发送' }).click();
  await page.getByRole('status').waitFor({ state: 'hidden', timeout: 8000 });
  await page.getByRole('button', { name: '展开到 Canvas' }).click();
  const canvas = page.getByRole('complementary', { name: 'Canvas', exact: true });
  const bar = canvas.locator('svg [aria-label*="数值: 30"]');
  await bar.waitFor({ timeout: 8000 });
  const expanded = await canvas.elementHandle();
  await page.setViewportSize({ width: 1040, height: 750 });
  await page.getByRole('region', { name: '对话栏' }).waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '已发给模型的内容' }).click();
  const privacy = page.getByRole('complementary', { name: '已发给模型的内容' });
  const samples = privacy.getByRole('checkbox', { name: '发送少量样本行' });
  assert.equal(await samples.isChecked(), true);
  const requests = rig.requests.length;

  // Force the real atomic rename to fail even if the runner has elevated file permissions.
  const history = join(rig.profile, 'electron', 'workspace-local.json');
  const backup = history + '.backup';
  await rename(history, backup);
  try {
    await mkdir(history);
    try {
      // A click, not uncheck(): the controlled input is expected to remain checked.
      await samples.click();
      await privacy.getByRole('alert').filter({ hasText: /样本分享设置未保存.*再切换开关/ }).waitFor({ timeout: 5000 });
      assert.equal(await samples.isChecked(), true);
      assert.equal(JSON.parse(await readFile(backup, 'utf8')).samples, true);
      assert.equal(await expanded.evaluate(node => node.isConnected), true);
      await bar.waitFor({ timeout: 5000 });
    } finally {
      await rmdir(history);
    }
  } finally {
    await rename(backup, history);
  }

  await samples.click();
  await privacy.getByRole('alert').waitFor({ state: 'hidden', timeout: 5000 });
  await page.waitForFunction(() => {
    const input = document.querySelector('.sample-setting input');
    return input && !input.checked && !input.disabled;
  }, null, { timeout: 5000 });
  assert.equal(JSON.parse(await readFile(history, 'utf8')).samples, false);
  await bar.waitFor();
  assert.equal(rig.requests.length, requests);
});

test('Scenix renders a Pi session inline and filters and restores a real CSV dashboard without another model request', { timeout: 55000 }, async t => {
  const rig = await setup(t);
  const { profile, requests } = rig;
  const csv = join(profile, 'orders.csv');
  await writeFile(csv, 'month,region,orders,internal_note\n1,north,10,private-watermark\n1,south,20,hidden-sample\n2,north,15,other\n');
  let app = await rig.launch();
  const page = await app.firstWindow();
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

  await page.getByLabel('导入 CSV').setInputFiles(csv);
  await page.getByText('orders.csv', { exact: true }).waitFor({ timeout: 8000 });
  await page.getByRole('button', { name: '已发给模型的内容' }).click({ timeout: 3000 });
  const privacy = page.getByRole('complementary', { name: '已发给模型的内容' });
  await setSampleSharing(privacy, false);
  await input.fill('分析这份 CSV');
  await send.click();
  const dashboard = page.locator('[data-surface-id="csv-dashboard"]');
  const plot = dashboard.locator('[data-chart] svg');
  await plot.locator('[aria-label*="数值: 30"]').waitFor({ timeout: 10000 });
  await page.getByRole('status').waitFor({ state: 'hidden', timeout: 8000 });
  const csvRequest = requests.find(messages => messages.at(-1).tool_call_id === 'inspect_csv');
  assert.match(JSON.stringify(csvRequest.at(-1).content), /internal_note/);
  assert.doesNotMatch(JSON.stringify(requests), /private-watermark|hidden-sample/);
  const payload = privacy.getByRole('textbox', { name: '请求内容' });
  assert.match(await payload.inputValue(), /internal_note/);
  assert.doesNotMatch(await payload.inputValue(), /private-watermark|hidden-sample/);

  const originalPlot = await plot.elementHandle();
  const beforeFilter = requests.length;
  const filter = dashboard.getByRole('combobox', { name: 'region' });
  await filter.selectOption({ label: 'north' });
  await plot.locator('[aria-label*="数值: 10"]').waitFor({ timeout: 8000 });
  await filter.selectOption({ label: '全部' });
  await plot.locator('[aria-label*="数值: 30"]').waitFor({ timeout: 8000 });
  assert.equal(await originalPlot.evaluate(node => node === document.querySelector('[data-chart] svg')), true);
  assert.equal(requests.length, beforeFilter);

  await page.getByRole('button', { name: '展开到 Canvas' }).click();
  const canvas = page.getByRole('complementary', { name: 'Canvas' });
  const expanded = await canvas.elementHandle();
  await privacy.getByRole('button', { name: '收起' }).click();
  await canvas.waitFor();
  await page.getByRole('button', { name: '已发给模型的内容' }).click();
  await privacy.waitFor();
  assert.equal(await expanded.evaluate(node => node.isConnected), true);
  assert.equal((await privacy.boundingBox()).width, 380);
  await privacy.getByRole('button', { name: '收起' }).click();
  await canvas.getByRole('combobox', { name: '布局' }).selectOption({ label: '宽屏' });
  await canvas.getByRole('button', { name: '保存' }).click();
  await canvas.getByText('已保存').waitFor({ timeout: 8000 });
  const otherCsv = join(profile, 'unrelated.csv');
  await writeFile(otherCsv, 'foreign_only\nforeign-watermark\n');
  await page.getByLabel('导入 CSV').setInputFiles(otherCsv);
  await page.getByText('unrelated.csv', { exact: true }).waitFor({ timeout: 8000 });
  await rig.close();

  await writeFile(csv, 'month,region,orders,internal_note\n1,north,40,updated-secret\n2,north,15,other\n');
  app = await rig.launch();
  const reopened = await app.firstWindow();
  await reopened.getByRole('button', { name: '打开已保存的 Canvas' }).click();
  const saved = reopened.getByRole('complementary', { name: 'Canvas' });
  const savedPlot = saved.locator('[data-chart] svg');
  await savedPlot.locator('[aria-label*="数值: 30"]').waitFor({ timeout: 8000 });
  assert.equal(await saved.getByRole('combobox', { name: '布局' }).inputValue(), 'wide');
  await reopened.getByRole('textbox', { name: '问题' }).fill('检查当前 CSV');
  await reopened.getByRole('button', { name: '发送' }).click();
  await reopened.getByRole('status').waitFor({ state: 'hidden' });
  const reopenedSource = requests.find(messages => messages.at(-1).tool_call_id === 'source_after_canvas');
  assert.match(JSON.stringify(reopenedSource.at(-1).content), /internal_note/);
  assert.doesNotMatch(JSON.stringify(reopenedSource.at(-1).content), /foreign_only|foreign-watermark/);
  const beforeRefresh = requests.length;
  await saved.getByRole('button', { name: '刷新' }).click();
  await savedPlot.locator('[aria-label*="数值: 40"]').waitFor({ timeout: 8000 });

  const replacement = join(profile, 'updated-orders.csv');
  await writeFile(replacement, 'month,region,orders\n1,north,61\n2,north,19\n');
  await saved.getByLabel('替换 Canvas CSV').setInputFiles(replacement);
  await saved.getByRole('button', { name: '刷新' }).click();
  await savedPlot.locator('[aria-label*="数值: 61"]').waitFor({ timeout: 8000 });
  await reopened.getByText('updated-orders.csv', { exact: true }).waitFor({ timeout: 4000 });
  assert.equal(requests.length, beforeRefresh);

  await reopened.getByRole('button', { name: '已发给模型的内容' }).click();
  const restoredPrivacy = reopened.getByRole('complementary', { name: '已发给模型的内容' });
  assert.equal(await restoredPrivacy.getByRole('checkbox', { name: '发送少量样本行' }).isChecked(), false);
  await setSampleSharing(restoredPrivacy, true);
  await reopened.getByRole('textbox', { name: '问题' }).fill('分析这份 CSV');
  await reopened.getByRole('button', { name: '发送' }).click();
  await reopened.getByRole('status').waitFor({ state: 'hidden' });
  const latestInspection = requests.filter(messages => messages.at(-1).tool_call_id === 'inspect_csv').at(-1);
  assert.match(JSON.stringify(latestInspection.at(-1).content), /sampleRows/);
  assert.match(JSON.stringify(latestInspection.at(-1).content), /61/);

  await setSampleSharing(restoredPrivacy, false);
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
  const rig = await setup(t, async (response, messages) => {
    const last = messages.at(-1);
    const match = last.role === 'user' && JSON.stringify(last.content).match(/并行 (alpha|beta|gamma|delta)/);
    if (!match) {
      respond(response, fixture(messages));
      return;
    }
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
    await input.press('Enter');
  };

  for (const name of names) {
    await nav.getByRole('button', { name: '新建项目' }).click({ timeout: 3000 });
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
  await approval.waitFor();
  await project('beta').click();
  await nav.getByRole('button', { name: /alpha.*待审批/ }).waitFor();
  assert.deepEqual(await files(folders[0]), []);

  await project('alpha').click();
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
  assert.equal(await page.locator('[data-surface-id="card"]').count(), 0);
  assert.equal(await page.locator('[data-surface-id="csv-dashboard"]').count(), 1);
});

test('an Excel workbook imports through the window like a CSV', { timeout: 40000 }, async t => {
  const rig = await setup(t);
  const page = await (await rig.launch()).firstWindow();
  await page.getByLabel('导入 CSV').setInputFiles(fileURLToPath(new URL('./fixtures/sales.xlsx', import.meta.url)));
  await page.getByText('sales.xlsx', { exact: true }).waitFor({ timeout: 10000 });
});
