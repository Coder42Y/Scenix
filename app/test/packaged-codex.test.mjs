import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const codex = { id: 'codex', model: 'default', effort: 'default' };
const claude = { ...codex, id: 'claude-code' };

async function fixture(t) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'scenix-packaged-codex-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bin = join(home, '.local', 'bin');
  const profile = join(home, 'profile');
  await mkdir(bin, { recursive: true });
  await mkdir(profile);
  const codexPath = join(bin, 'codex');
  const marker = join(bin, 'codex-started');
  await writeFile(codexPath, `#!/bin/sh
set -eu
printf '%s\\n' "$1" >> "\${0%/*}/codex-started"
case "$1" in
  --version) echo 'codex-cli 0.173.0';;
  login) echo 'Logged in using ChatGPT';;
  *) exit 17;;
esac
`, { mode: 0o700 });
  await writeFile(join(bin, 'claude'), `#!/bin/sh
case "$1" in
  --version) echo '2.1.312';;
  auth) echo '{"loggedIn":true}';;
  --help) exit 0;;
  -p) echo '{"type":"result","result":"Claude fixture replied"}';;
  *) exit 17;;
esac
`, { mode: 0o700 });
  // Do not pass through the runner's CLI credentials, config paths, or opt-in flags.
  const env = {
    HOME: home,
    CFFIXED_USER_HOME: home,
    TMPDIR: home,
    PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
    SCENIX_UNATTENDED_TEST: '1',
    SCENIX_FIXTURE_CLI_DIR: bin,
  };
  return { home, profile, codexPath, marker, env };
}

test('Codex smoke fixture records version, login and execution attempts', async t => {
  const { home, env, codexPath, marker } = await fixture(t);
  const run = (...args) => execute(codexPath, args, { cwd: home, env });
  assert.equal((await run('--version')).stdout.trim(), 'codex-cli 0.173.0');
  assert.equal((await run('login', 'status')).stdout.trim(), 'Logged in using ChatGPT');
  await assert.rejects(run('exec'), { code: 17 });
  assert.equal(await readFile(marker, 'utf8'), '--version\nlogin\nexec\n');
});

const executablePath = process.env.SCENIX_TEST_EXECUTABLE;
test('installed macOS app ignores discoverable Codex and a legacy Codex selection', {
  skip: !executablePath && 'Run npm run test:macos with an approved DMG on macOS.',
  timeout: 30000,
}, async t => {
  assert.equal(process.platform, 'darwin');
  const { _electron: electron } = await import('playwright-core');
  const { home, profile, env, marker } = await fixture(t);
  const settings = join(profile, 'onboarding.json');
  const legacy = JSON.stringify({ format: 1, diskAccess: 'ask', runtimes: [codex, claude] });
  await writeFile(settings, legacy);
  const app = await electron.launch({
    executablePath, cwd: home, args: [`--user-data-dir=${profile}`], env, timeout: 12000,
  });
  try {
    assert.deepEqual(await app.evaluate(({ app }) => ({
      packaged: app.isPackaged, profile: app.getPath('userData'), home: process.getBuiltinModule('os').homedir(),
    })), { packaged: true, profile, home });
    const page = await app.firstWindow();
    const status = await page.evaluate(() => window.scenix.onboardingStatus());
    assert.equal(status.ready, true);
    assert.deepEqual(status.choices, [claude]);
    const discovered = await page.evaluate(() => window.scenix.discoverRuntimes());
    assert.equal(discovered.find(item => item.id === 'claude-code')?.status, 'ready');
    assert.ok(!discovered.some(item => item.id === 'codex'));
    const options = await page.evaluate(() => window.scenix.request('local', { kind: 'runtime-options' }));
    assert.deepEqual(options.choices.map(({ id }) => id), ['claude-code']);
    assert.deepEqual(options.selection, claude);
    await assert.rejects(page.evaluate(choice => window.scenix.request('local', {
      kind: 'runtime-choice', ...choice,
    }), codex), /请选择已配置/);
    await page.getByRole('textbox', { name: '问题' }).fill('检查旧配置的可用 Runtime');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await page.getByText('Claude fixture replied', { exact: true }).waitFor({ timeout: 5000 });
    assert.equal(await readFile(settings, 'utf8'), legacy);
  } finally {
    await app.close();
  }
  await assert.rejects(access(marker), { code: 'ENOENT' }, 'Codex must not be probed or executed');
});
