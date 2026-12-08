import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { test } from 'node:test';
import { _electron as electron } from 'playwright-core';

const appDir = fileURLToPath(new URL('../', import.meta.url));

async function setup(t) {
  const profile = await mkdtemp(join(tmpdir(), 'scenix-setup-flow-'));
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
    await rm(profile, { recursive: true, force: true });
  });
  return {
    profile, close,
    async window() {
      instance = await electron.launch({
        cwd: appDir,
        args: [appDir, `--user-data-dir=${join(profile, 'electron')}`],
        env: { ...process.env, SCENIX_PROVIDER: 'fixture', SCENIX_MODEL: 'fixture', SCENIX_UNATTENDED_TEST: '1', SCENIX_FIXTURE_CLI_DIR: profile },
        timeout: 15000,
      });
      return instance.firstWindow();
    },
  };
}

async function send(page, question) {
  await page.getByRole('textbox', { name: '问题' }).fill(question);
  await page.getByRole('button', { name: '发送', exact: true }).click();
}

test('C onboarding skips account for detected CLI, applies chosen effort on first turn and restores on restart', { timeout: 65000 }, async t => {
  const rig = await setup(t);
  const invocation = join(rig.profile, 'argv.json');
  await writeFile(join(rig.profile, 'claude'), `#!${process.execPath}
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
}`, { mode: 0o700 });

  let page = await rig.window();
  await page.getByRole('heading', { name: '选择 Runtime' }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: '问题' }).count(), 0);
  await assert.rejects(() => page.evaluate(() => window.scenix.projects()), /请先完成配置/);
  await page.getByRole('checkbox', { name: /Claude Code/ }).waitFor({ state: 'attached' });
  await page.getByText('登录状态已确认', { exact: false }).waitFor();
  assert.equal(await page.getByRole('checkbox', { name: /Claude Code/ }).isChecked(), true);
  await page.getByRole('button', { name: '下一步' }).click();
  await page.getByRole('heading', { name: '模型和思考强度' }).waitFor();
  await page.getByRole('radio', { name: '高', exact: true }).check();
  await page.getByRole('button', { name: '下一步' }).click();
  assert.equal(await page.getByRole('radio', { name: /^询问/ }).isChecked(), true);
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
  assert.equal(await runtime.getByRole('combobox', { name: '思考强度' }).inputValue(), 'high');
  await runtime.getByRole('combobox', { name: '思考强度' }).selectOption('low');
  await runtime.getByText(/思考：低/).waitFor();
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

test('C onboarding exposes the built-in account fallback when no local CLI is usable', { timeout: 30000 }, async t => {
  const rig = await setup(t);
  const page = await rig.window();
  await page.getByRole('heading', { name: '选择 Runtime' }).waitFor();
  await page.getByRole('button', { name: '下一步' }).click();
  await page.getByRole('heading', { name: '登录模型账号' }).waitFor();
  assert.equal(await page.getByRole('button', { name: '下一步' }).isDisabled(), true);
  await page.getByRole('button', { name: '用 ChatGPT 账号登录' }).click();
  await page.getByRole('alert').filter({ hasText: '替身环境不允许认证真实账号' }).waitFor();
  assert.equal(await page.getByRole('button', { name: '下一步' }).isDisabled(), true);
  await page.getByRole('button', { name: '上一步' }).click();
  await page.getByRole('heading', { name: '选择 Runtime' }).waitFor();
});
