import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { test as nodeTest } from 'node:test';
import { _electron as electron } from 'playwright-core';
import { writeRuntimeCli } from './fixtures/runtime-cli.mjs';

const appDir = fileURLToPath(new URL('../', import.meta.url));
// Include cold Windows startup and restarts in each scenario's total budget.
const test = process.platform === 'win32'
  ? (name, options, run) => nodeTest(name, { ...options, timeout: options.timeout * 3 }, run)
  : nodeTest;

async function setup(t) {
  const profile = await mkdtemp(join(await realpath(tmpdir()), 'scenix-setup-flow-'));
  let instance;
  const close = async () => {
    if (!instance) return;
    const child = instance.process();
    const exited = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
    await instance.close();
    await exited;
    instance = undefined;
  };
  t.after(async () => {
    await close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  });
  return {
    profile, close,
    get app() { return instance; },
    async window({ width, height, missingHandoffLauncher = false } = {}) {
      instance = await electron.launch({
        cwd: appDir,
        args: ['.', `--user-data-dir=${join(profile, 'electron')}`],
        env: { ...process.env, SCENIX_PROVIDER: 'fixture', SCENIX_MODEL: 'fixture', SCENIX_UNATTENDED_TEST: '1', SCENIX_FIXTURE_CLI_DIR: profile,
          ...(missingHandoffLauncher && { SCENIX_CODEX_HANDOFF_ACCEPTANCE: '1', SCENIX_CODEX_HANDOFF_LAUNCHER: '', SCENIX_CODEX_HANDOFF_LAUNCHER_SHA256: '' }),
        },
        timeout: process.platform === 'win32' ? 45000 : 15000,
      });
      const page = await instance.firstWindow();
      if (width && height) await page.setViewportSize({ width, height });
      return page;
    },
  };
}

async function send(page, question) {
  await page.getByRole('textbox', { name: '问题' }).fill(question);
  await page.getByRole('button', { name: '发送', exact: true }).click();
}

test('Electron rejects discovery and selection of saved Codex when the source opt-in has no launcher', {
  skip: process.platform !== 'linux' || process.arch !== 'arm64', timeout: 20000,
}, async t => {
  const rig = await setup(t);
  const userData = join(rig.profile, 'electron');
  await mkdir(userData);
  const codex = { id: 'codex', model: 'default', effort: 'default' };
  const claude = { ...codex, id: 'claude-code' };
  const config = JSON.stringify({ format: 1, diskAccess: 'ask', runtimes: [codex, claude] });
  const settings = join(userData, 'onboarding.json');
  const marker = join(rig.profile, 'codex-started');
  await writeFile(settings, config);
  await writeFile(join(rig.profile, 'claude'), `#!/bin/sh
case "$1" in
  --version) echo '2.1.312';;
  auth) echo '{"loggedIn":true}';;
  -p) echo '{"type":"result","result":"Claude fixture replied"}';;
esac`, { mode: 0o700 });
  await writeFile(join(rig.profile, 'codex'), `#!${process.execPath}
require('node:fs').writeFileSync(${JSON.stringify(marker)}, process.argv[2]);
if (process.argv[2] === '--version') console.log('codex-cli 0.173.0');
else console.log('Logged in using ChatGPT');`, { mode: 0o700 });
  const page = await rig.window({ missingHandoffLauncher: true });
  const status = await page.evaluate(() => window.scenix.onboardingStatus());
  assert.deepEqual(status.choices, [claude]);
  assert.ok(!(await page.evaluate(() => window.scenix.discoverRuntimes())).some(item => item.id === 'codex'));
  const options = await page.evaluate(() => window.scenix.request('local', { kind: 'runtime-options' }));
  assert.deepEqual(options.selection, claude);
  assert.deepEqual(options.choices.map(({ id }) => id), ['claude-code']);
  await assert.rejects(page.evaluate(choice => window.scenix.request('local', { kind: 'runtime-choice', ...choice }), codex), /请选择已配置/);
  await send(page, '继续');
  await page.getByText('Claude fixture replied', { exact: true }).waitFor({ timeout: 5000 });
  await assert.rejects(access(marker), { code: 'ENOENT' });
  assert.equal(await readFile(settings, 'utf8'), config);
});

const switchCases = {
  deny: 'busy and awaiting approval queue a Runtime switch without deciding or starting it',
  crash: 'old CLI exit invalidates its approval before applying queued Runtime',
  commit: 'old CLI exit waits for an accepted persistent approval to finish before switching',
  failedCommit: 'old CLI exit does not grant persistent approval if its policy write fails',
};
for (const [scenario, name] of Object.entries(switchCases)) {
  test(name, { timeout: 45000 }, t => queuedSwitch(t, scenario));
}

async function holdPolicyCommit(app, path, fail) {
  await app.evaluate((_, { path, fail }) => {
    const fs = process.getBuiltinModule('fs/promises');
    const cp = process.getBuiltinModule('child_process');
    const { syncBuiltinESMExports } = process.getBuiltinModule('module');
    const reached = Promise.withResolvers();
    const release = Promise.withResolvers();
    const exited = Promise.withResolvers();
    // Gate only the tested policy path, including the pre-fix direct-write implementation.
    const { writeFile, rename } = fs;
    const hold = async () => {
      reached.resolve();
      await release.promise;
      if (fail) throw new Error('fixture policy write failed');
    };
    fs.writeFile = async (...args) => {
      if (args[0] === path && args[1] === 'allow-all') await hold();
      return writeFile(...args);
    };
    fs.rename = async (...args) => {
      if (args[1] === path) await hold();
      return rename(...args);
    };
    const { spawn } = cp;
    cp.spawn = (...args) => {
      const child = spawn(...args);
      // On Windows node.exe launches the npm entry, adding one argument before -p.
      if (args[1]?.includes('-p') && args[1].includes('--mcp-config')) {
        child.once('close', () => setImmediate(exited.resolve));
      }
      return child;
    };
    syncBuiltinESMExports();
    globalThis.policyCommitFixture = { reached, release, exited };
  }, { path, fail });
}

async function queuedSwitch(t, scenario) {
  const crashed = scenario !== 'deny';
  const failedCommit = scenario === 'failedCommit';
  const committing = scenario === 'commit' || failedCommit;
  const rig = await setup(t);
  const folder = join(rig.profile, 'queue-project');
  const csv = join(folder, 'sales.csv');
  const started = join(rig.profile, 'codex-started');
  await mkdir(folder);
  await writeFile(csv, 'region,orders\nnorth,10\nsouth,20\n');
  await writeRuntimeCli(rig.profile, 'codex', `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === '--version') console.log('codex-cli 0.173.0');
else if (args[0] === 'login') console.log('Logged in using ChatGPT');
else {
  require('node:fs').writeFileSync(${JSON.stringify(started)}, args.at(-1));
  console.log(JSON.stringify({type:'item.completed', item:{type:'agent_message', text:'Codex 已回复'}}));
  console.log(JSON.stringify({type:'turn.completed'}));
}`);
  const release = join(rig.profile, 'release');
  const exit = join(rig.profile, 'exit');
  await writeRuntimeCli(rig.profile, 'claude', `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === '--version') console.log('2.1.312 (Claude Code)');
else if (args.includes('--help')) console.log('  --effort <level>  low, high');
else if (args[0] === 'auth') console.log(JSON.stringify({loggedIn:true}));
else process.stdin.once('data', async () => {
  const {url, headers} = JSON.parse(fs.readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8')).mcpServers.scenix;
  async function tool(name, args) {
    const res = await fetch(url, {method:'POST', headers:{...headers, 'content-type':'application/json', accept:'application/json, text/event-stream'},
      body: JSON.stringify({jsonrpc:'2.0', id:1, method:'tools/call', params:{name, arguments:args}})});
    return (await res.json()).result;
  }
  await tool('csv_dashboard', {title:'审批测试图表', dimension:'region', metric:'orders'});
  while (!fs.existsSync(${JSON.stringify(release)})) await new Promise(resolve => setTimeout(resolve, 20));
  const crash = setInterval(() => { if (fs.existsSync(${JSON.stringify(exit)})) process.exit(17); }, 20);
  const result = await tool('export_dashboard_csv', {});
  clearInterval(crash);
  console.log(JSON.stringify({type:'result', result:result.isError ? '旧轮已收到拒绝' : '旧轮导出成功'}));
});`);
  const userData = join(rig.profile, 'electron');
  await mkdir(userData);
  await writeFile(join(userData, 'onboarding.json'), JSON.stringify({ format: 1, diskAccess: 'ask', runtimes:
    ['claude-code', 'codex'].map(id => ({ id, model: 'default', effort: 'default' })) }));
  const id = createHash('sha256').update(folder).digest('hex');
  await writeFile(join(userData, 'projects.json'), JSON.stringify([{ id, folder, label: 'queue-project' }]));
  const page = await rig.window({ width: 1280, height: 790 });
  page.setDefaultTimeout(8000);
  await page.getByRole('navigation', { name: '会话' }).getByRole('button', { name: 'queue-project' }).click();
  const pane = page.locator('.project-pane:visible');
  const policy = join(userData, `permissions-${id}`);
  if (committing) await holdPolicyCommit(rig.app, policy, failedCommit);
  await pane.getByLabel('导入 CSV').setInputFiles(csv);
  await page.getByText('sales.csv', { exact: true }).waitFor();
  await send(page, '旧轮');
  await page.getByRole('button', { name: /^审批测试图表/ }).waitFor();
  await pane.getByRole('button', { name: 'Claude Code Runtime' }).click();
  const pickRuntime = async id => {
    if (process.platform !== 'win32') {
      return page.getByRole('combobox', { name: 'Runtime', exact: true }).selectOption(id, { timeout: 4500 });
    }
    // Selection is controlled by the main process. Wait for its IPC acknowledgement.
    const name = id === 'codex' ? 'Codex' : 'Claude Code';
    await page.getByRole('radio', { name, exact: true }).click({ timeout: 4500 });
    await page.getByRole('radio', { name, exact: true, checked: true }).waitFor();
  };
  await pickRuntime('codex');
  const pending = page.getByText(/本轮完成后切换/);
  await pending.waitFor();
  if (crashed) {
    await page.evaluate(workspace => {
      const events = [];
      window.approvalExitEvents = events;
      window.scenix.onEvent(event => {
        if (event.workspaceId === workspace) events.push(event);
      });
    }, id);
  }
  await writeFile(release, 'go');
  const approval = page.getByRole('group', { name: '操作审批' });
  await approval.waitFor();
  await pickRuntime('claude-code');
  await pending.waitFor({ state: 'hidden' });
  await pickRuntime('codex');
  await pending.waitFor();
  await page.getByText('待切换至：Codex', { exact: true }).waitFor();
  assert.equal(await pane.getByRole('alert').count(), 0);
  assert.equal(await pane.getByRole('button', { name: 'Claude Code Runtime' }).count(), 1);
  assert.equal(await approval.isVisible(), true);
  await assert.rejects(access(started), { code: 'ENOENT' });
  await page.getByRole('button', { name: '收起' }).click();
  await pending.waitFor();
  if (crashed) {
    if (committing) {
      await page.evaluate(workspace => {
        const approval = window.approvalExitEvents.find(event => event.type === 'approval' && event.approval).approval;
        window.policyDecision = window.scenix.request(workspace, { kind: 'permission-decision', id: approval.id, choice: 'always' })
          .then(() => 'committed', failure => String(failure));
      }, id);
      await rig.app.evaluate(() => globalThis.policyCommitFixture.reached.promise);
    }
    await writeFile(exit, 'exit');
    if (committing) {
      await rig.app.evaluate(() => globalThis.policyCommitFixture.exited.promise);
      try {
        const state = await page.evaluate(workspace => window.scenix.request(workspace, { kind: 'runtime-options' }), id);
        assert.equal(state.selection.id, 'claude-code');
        assert.equal(state.queuedSelection?.id, 'codex');
        assert.equal(await approval.isVisible(), true);
        await assert.rejects(access(policy), { code: 'ENOENT' });
      } finally {
        await rig.app.evaluate(() => globalThis.policyCommitFixture.release.resolve());
      }
      const decision = await page.evaluate(() => window.policyDecision);
      if (failedCommit) assert.match(decision, /未能保存项目权限/);
      else assert.equal(decision, 'committed');
    }
    await pane.getByRole('alert').filter({ hasText: '本机 Runtime 未完成' }).waitFor();
  } else {
    await approval.getByRole('button', { name: '拒绝' }).click();
    await page.getByText('旧轮已收到拒绝', { exact: true }).waitFor();
  }
  await pending.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Codex Runtime' }).waitFor();
  if (crashed) {
    const events = await page.evaluate(() => window.approvalExitEvents);
    const invalidated = events.findIndex(event => event.type === 'approval' && event.approval === null);
    const failed = events.findIndex(event => event.type === 'phase' && event.phase === 'failed');
    const switched = events.findIndex(event => event.type === 'runtime-selection' && event.selection.id === 'codex');
    assert.ok(invalidated >= 0 && failed > invalidated && switched > failed, JSON.stringify(events));
    const trust = events.findIndex(event => event.type === 'trust' && event.enabled);
    if (scenario === 'commit') assert.ok(trust >= 0 && trust < invalidated, JSON.stringify(events));
    else assert.equal(trust, -1);
    assert.equal(await approval.count(), 0);
    const staleId = events.find(event => event.type === 'approval' && event.approval).approval.id;
    await assert.rejects(() => page.evaluate(({ id, staleId }) => window.scenix.request(id,
      { kind: 'permission-decision', id: staleId, choice: 'once' }), { id, staleId }), /已结束/);
  }
  await assert.rejects(access(started), { code: 'ENOENT' });
  assert.deepEqual(await readdir(folder), ['sales.csv']);
  const trusted = await page.evaluate(workspace => window.scenix.request(workspace, { kind: 'permission-status' }), id);
  assert.equal(trusted, scenario === 'commit');
  if (trusted) assert.equal(await readFile(policy, 'utf8'), 'allow-all');
  else await assert.rejects(access(policy), { code: 'ENOENT' });
  await assert.rejects(() => page.evaluate(id => window.scenix.request(id, { kind: 'action', turnId: 'test-action', action: {
    name: 'test', surfaceId: 'card', sourceComponentId: 'button', timestamp: new Date().toISOString(), context: {},
  } }), id), /请先从输入框继续/);
  await assert.rejects(access(started), { code: 'ENOENT' });
  const other = await page.evaluate(() => window.scenix.request('local', { kind: 'runtime-options' }));
  assert.equal(other.selection.id, 'claude-code');
  assert.equal(other.queuedSelection, undefined);
  await send(page, '下一条显式消息');
  await page.getByText('Codex 已回复', { exact: true }).waitFor();
  assert.equal(await readFile(started, 'utf8'), '下一条显式消息');
}

test('C onboarding skips account for detected CLI, applies chosen effort on first turn and restores on restart', { timeout: 65000 }, async t => {
  const rig = await setup(t);
  const invocation = join(rig.profile, 'argv.json');
  await writeRuntimeCli(rig.profile, 'claude', `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--version')) console.log('2.1.312 (Claude Code)');
else if (args.includes('--help')) console.log('  --effort <level>  Effort choices: low, medium, high');
else if (args[0] === 'auth') console.log(JSON.stringify({loggedIn:true}));
else {
  process.stdin.once('data', () => {
    const config = fs.readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8');
    fs.writeFileSync(${JSON.stringify(invocation)}, JSON.stringify({args, validMcp: Boolean(JSON.parse(config).mcpServers.scenix.headers.authorization)}));
    console.log(JSON.stringify({type:'result', session_id:'local-fixture', result:'由本机 Runtime 返回'}));
  });
}`);

  let page = await rig.window();
  await page.getByRole('heading', { name: '选择 Runtime' }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: '问题' }).count(), 0);
  await assert.rejects(() => page.evaluate(() => window.scenix.projects()), /请先完成配置/);
  await page.getByRole('checkbox', { name: /Claude Code/ }).waitFor({ state: 'attached' });
  await page.getByText('登录状态已确认', { exact: false }).waitFor();
  assert.equal(await page.getByRole('checkbox', { name: /Claude Code/ }).isChecked(), true);
  await page.getByRole('button', { name: '下一步' }).click();
  await page.getByRole('heading', { name: '模型和思考强度' }).waitFor();
  const disabledEffort = page.getByRole('radio', { name: '极高', exact: true });
  assert.equal(await disabledEffort.isDisabled(), true);
  assert.equal(await disabledEffort.evaluate(input => getComputedStyle(input).cursor), 'not-allowed');
  await page.getByRole('radio', { name: '高', exact: true }).check();
  await page.getByRole('button', { name: '下一步' }).click();
  await page.setViewportSize({ width: 430, height: 580 });
  assert.equal(await page.getByRole('radio', { name: /^询问/ }).isChecked(), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth === document.documentElement.clientWidth), true);
  await page.setViewportSize({ width: 1280, height: 790 });
  await page.getByRole('button', { name: '完成设置' }).click();
  await send(page, '第一条消息');
  await page.getByText('由本机 Runtime 返回', { exact: true }).first().waitFor();
  const { args, validMcp } = JSON.parse(await readFile(invocation, 'utf8'));
  assert.equal(validMcp, true);
  assert.equal(args[args.indexOf('--effort') + 1], 'high');
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'dontAsk');
  assert.ok(!args.includes('--permission-prompt-tool'));
  assert.ok(args[args.indexOf('--tools') + 1] === '');
  assert.ok(args[args.indexOf('--allowedTools') + 1].includes('mcp__scenix__read_text_file'));
  assert.ok(!args.some(arg => arg.includes('Bearer')));
  await rig.close();

  page = await rig.window();
  await page.getByRole('textbox', { name: '问题' }).waitFor();
  assert.equal(await page.getByRole('heading', { name: '选择 Runtime' }).count(), 0);
  await page.getByRole('button', { name: 'Claude Code Runtime' }).click();
  const runtime = page.getByRole('dialog', { name: 'Runtime' });
  if (process.platform === 'win32') {
    const levels = runtime.getByRole('radiogroup', { name: '思考强度' });
    assert.equal(await levels.getByRole('radio', { name: '高', exact: true }).isChecked(), true);
    await levels.getByRole('radio', { name: '低', exact: true }).click();
    await levels.getByRole('radio', { name: '低', exact: true, checked: true }).waitFor();
    await page.getByRole('button', { name: 'Claude Code Runtime' }).getByText(/· 低/).waitFor();
  } else {
    assert.equal(await runtime.getByRole('combobox', { name: '思考强度' }).inputValue(), 'high');
    await runtime.getByRole('combobox', { name: '思考强度' }).selectOption('low');
    await runtime.getByText(/思考：低/).waitFor();
  }
  await runtime.getByRole('button', { name: '收起' }).click();
  await send(page, '切换后的消息');
  const secondTurn = page.locator('.turn').filter({ hasText: '切换后的消息' });
  await secondTurn.getByText('由本机 Runtime 返回', { exact: true }).waitFor();
  const updated = JSON.parse(await readFile(invocation, 'utf8')).args;
  assert.equal(updated[updated.indexOf('--effort') + 1], 'low');
  await rig.close();

  const configPath = join(rig.profile, 'electron', 'onboarding.json');
  const credentialPath = join(rig.profile, 'electron', 'credentials.json');
  const combined = JSON.parse(await readFile(configPath, 'utf8'));
  combined.runtimes.push({ id: 'builtin', model: 'fixture', effort: 'off' });
  combined.account = { provider: 'openai', type: 'api_key', ref: '13b36646-34ae-4070-abc4-d0e729cf70df' };
  const saved = JSON.stringify(combined);
  const unreadable = '{"format":1,"data":"invalid-ciphertext"}';
  await writeFile(configPath, saved);
  await writeFile(credentialPath, unreadable);
  page = await rig.window();
  const trigger = page.getByRole('button', { name: 'Claude Code Runtime' });
  await trigger.getByText(/内置待恢复/).waitFor();
  await trigger.click();
  await page.getByRole('button', { name: '恢复 Scenix 内置' }).click();
  const recovery = page.getByRole('dialog', { name: '恢复 Scenix 内置' });
  await recovery.getByRole('heading', { name: '登录模型账号' }).waitFor();
  await recovery.getByRole('button', { name: '用 ChatGPT 账号登录' }).click();
  await recovery.getByRole('alert').filter({ hasText: '替身环境不允许认证真实账号' }).waitFor();
  await recovery.getByRole('button', { name: '返回工作台' }).click();
  await recovery.waitFor({ state: 'hidden' });
  assert.equal(await readFile(configPath, 'utf8'), saved);
  assert.equal(await readFile(credentialPath, 'utf8'), unreadable);
  await send(page, '取消恢复后继续使用 CLI');
  await page.locator('.turn').filter({ hasText: '取消恢复后继续使用 CLI' })
    .getByText('由本机 Runtime 返回', { exact: true }).waitFor();
});

test('C onboarding renders prototype marks and local type without enabling unavailable runtimes', { timeout: 30000 }, async t => {
  const rig = await setup(t);
  for (const [name, version] of [['claude', '2.1.312 (Claude Code)'], ['codex', 'codex-cli 0.173.0'], ['agy', '1.5.24'], ['pi', '1.7.0']]) {
    await writeRuntimeCli(rig.profile, name, `#!${process.execPath}\nif (process.argv.includes('--version')) console.log(${JSON.stringify(version)});\nelse if (process.argv.includes('auth')) console.log('{"loggedIn":false}');`);
  }
  const page = await rig.window({ width: 430, height: 580 });
  await page.getByRole('button', { name: '重新检测' }).waitFor();
  await page.getByText(/2\.1\.312.*尚未登录/).waitFor();
  const tiles = page.locator('.ob-tiles .ob-tile');
  assert.equal(await tiles.locator('.ob-badge > .ob-icon[aria-hidden="true"]').count(), 5);
  assert.equal(await tiles.locator('.ob-mark > .ob-icon').count(), 5);
  const icons = await tiles.locator('.ob-badge .ob-icon').evaluateAll(async nodes => Promise.all(nodes.map(async node => {
    const { backgroundImage, maskImage } = getComputedStyle(node);
    const url = (backgroundImage === 'none' ? maskImage : backgroundImage).match(/^url\("(.+)"\)$/)?.[1];
    const image = new Image();
    image.src = url;
    await image.decode();
    return new URL(url).pathname.split('/').at(-1);
  })));
  assert.deepEqual(icons.map(name => name.split('-')[0]), ['claude', 'codex', 'antigravity', 'pi', 'plug']);
  await page.evaluate(() => document.fonts.ready);
  const typography = await page.evaluate(() => ({
    sans: getComputedStyle(document.querySelector('.ob-card h1')).fontFamily,
    mono: getComputedStyle(document.querySelector('.ob-version')).fontFamily,
    faces: Array.from(document.fonts).filter(face => face.status === 'loaded').map(face => face.family),
    width: window.innerWidth,
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  assert.match(typography.sans, /^Geist\b/);
  assert.match(typography.mono, /^"JetBrains Mono"/);
  assert.ok(typography.faces.includes('Geist'));
  assert.ok(typography.faces.includes('JetBrains Mono'));
  assert.equal(typography.width, 430);
  assert.equal(typography.scrollWidth, typography.clientWidth);
  if (process.platform === 'win32') {
    for (const [width, height] of [[1266, 728], [1024, 650], [430, 580]]) {
      await page.setViewportSize({ width, height });
      const rect = await page.getByRole('button', { name: '下一步' }).boundingBox();
      assert.ok(rect.y >= 0 && rect.y + rect.height <= height, 'Setup action visible at ' + width + '×' + height);
    }
  }
  for (const name of ['Claude Code', 'Codex', 'AGY', 'Pi']) {
    const input = page.getByRole('checkbox', { name: new RegExp(`^${name}\\b`) });
    assert.equal(await input.isDisabled(), true);
    assert.equal(await input.isChecked(), false);
  }
  const builtin = page.getByRole('checkbox', { name: /^Scenix 内置/ });
  assert.equal(await builtin.isChecked(), true);
  await builtin.uncheck();
  assert.equal(await page.getByRole('button', { name: '下一步' }).isDisabled(), true);
});

test('C onboarding exposes the built-in account fallback when no local CLI is usable', { timeout: 30000 }, async t => {
  const rig = await setup(t);
  const page = await rig.window({ width: 430, height: 580 });
  await page.getByRole('heading', { name: '选择 Runtime' }).waitFor();
  await page.getByRole('button', { name: '下一步' }).click();
  await page.getByRole('heading', { name: '登录模型账号' }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth === document.documentElement.clientWidth), true);
  const next = page.getByRole('button', { name: '下一步' });
  assert.equal(await next.isDisabled(), true);
  await page.getByText('其他订阅', { exact: true }).click();
  assert.equal(await page.getByRole('button', { name: /GitHub Copilot.*暂未接入/ }).isDisabled(), true);
  await page.getByRole('button', { name: '用 ChatGPT 账号登录' }).click();
  await page.getByRole('alert').filter({ hasText: '替身环境不允许认证真实账号' }).waitFor();
  assert.equal(await page.getByRole('button', { name: '下一步' }).isDisabled(), true);
  await page.getByRole('button', { name: '上一步' }).click();
  await page.getByRole('heading', { name: '选择 Runtime' }).waitFor();
});
