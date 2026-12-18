import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { installFixtureNode, writeRuntimeCli } from './fixtures/runtime-cli.mjs';
import { codexRuntime } from '../src/runtimes/codex.mjs';
import { resolveCodexPolicy } from '../src/runtimes/codex-handoff.mjs';
import { createOnboarding } from '../src/onboarding.mjs';

const discover = async options => {
  const { discoverRuntimes } = await import('../src/runtime-discovery.mjs');
  return discoverRuntimes(options);
};

async function packagedDiscovery(options, platform) {
  const policy = await resolveCodexPolicy({ isPackaged: true, platform, arch: 'x64', env: {} });
  return () => discover({ ...options, ...policy });
}

async function fixture(t, entries) {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'scenix-discovery 中文 & '));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const [name, commands] of Object.entries(entries)) {
    await writeRuntimeCli(directory, name, `#!${process.execPath}\nconst arg = process.argv[2];\n${commands}`);
  }
  return { directories: [directory], cwd: directory };
}

test('requires an affirmative login status, not merely a CLI version', async t => {
  const options = await fixture(t, {
    claude: `console.log(arg === '--version' ? '2.1.12 (Claude Code)' : '{"loggedIn":false}');`,
    codex: `if (arg === '--version') console.log('codex-cli 0.173.0'); else console.error('Logged in using ChatGPT');`,
  });
  const result = await discover(options);
  assert.deepEqual(result.map(({ id, status, version }) => [id, status, version]), [
    ['claude-code', 'signed-out', '2.1.12'], ['codex', 'ready', '0.173.0'],
    ['agy', 'missing', undefined], ['pi', 'missing', undefined],
  ]);
});

for (const platform of ['darwin', 'linux']) {
  test(`packaged ${platform} never probes or restores Codex`, t => checkDisabledCodex(t, platform));
}

async function checkDisabledCodex(t, platform) {
  const options = await fixture(t, {
    claude: `if (arg === '--version') console.log('2.1.12'); if (arg === 'auth') console.log('{"loggedIn":true}');`,
    codex: `require('node:fs').appendFileSync('codex-started', arg + '\\n');
if (arg === '--version') console.log('codex-cli 0.173.0'); else console.error('Logged in using ChatGPT');`,
  });
  const path = join(options.cwd, 'onboarding.json');
  const marker = join(options.cwd, 'codex-started');
  const scan = await packagedDiscovery(options, platform);
  const open = () => createOnboarding({ path, discover: scan, credentials: { list: async () => [] } });
  const codex = { id: 'codex', model: 'default', effort: 'default' };
  const claude = { ...codex, id: 'claude-code' };
  const config = { diskAccess: 'ask', runtimes: [codex] };
  assert.deepEqual((await scan()).map(({ id, status }) => [id, status]), [
    ['claude-code', 'ready'], ['agy', 'missing'], ['pi', 'missing'],
  ]);
  await assert.rejects((await open()).finish(config), /Runtime 或模型不再可用/);
  await assert.rejects(access(path), { code: 'ENOENT' });
  for (const runtimes of [[codex], [codex, claude]]) {
    const document = JSON.stringify({ ...config, format: 1, runtimes });
    await writeFile(path, document);
    const onboarding = await open();
    const choices = runtimes.filter(item => item.id !== 'codex');
    assert.deepEqual(await onboarding.status(), { ready: !!choices.length, repair: !choices.length, choices });
    assert.equal(onboarding.binding('codex'), undefined);
    assert.deepEqual(onboarding.choices(), choices);
    assert.equal(await readFile(path, 'utf8'), document);
  }
  await assert.rejects(access(marker), { code: 'ENOENT' });
  assert.equal((await discover(options)).find(item => item.id === 'codex')?.status, 'ready');
  assert.equal(await readFile(marker, 'utf8'), '--version\nlogin\n');
}

// The Linux-only handoff path uses pinned POSIX executables, not npm wrappers.
const posixLauncherSkip = process.platform === 'win32' && 'Requires executable /bin/sh scripts';

async function launcherFixture(t, entries) {
  const options = await fixture(t, {});
  for (const [name, commands] of Object.entries(entries)) {
    await writeFile(join(options.cwd, name), '#!/bin/sh\n' + commands, { mode: 0o700 });
  }
  return options;
}

test('isolated discovery, refresh and saved-binding restore only use the pinned readiness entry', { skip: posixLauncherSkip }, async t => {
  const options = await launcherFixture(t, {
    codex: `echo called >> ordinary-started
if [ "$1" = --version ]; then echo '0.177.4'; else echo 'Logged in using ChatGPT'; fi`,
    launcher: `test "$#" = 1 && test "$1" = scenix-readiness || exit 5
[ -z "\${HOME:-}\${CODEX_HOME:-}\${SCENIX_MCP_TOKEN:-}" ] || exit 6
printf 'probe\\n' >> './probes'
exec /bin/cat './readiness'`,
  });
  const executable = join(options.cwd, 'launcher');
  const isolatedCodex = { executable, sha256: createHash('sha256').update(await readFile(executable)).digest('hex'), profileId: 'qa-codex' };
  const readiness = join(options.cwd, 'readiness');
  const scan = () => discover({ ...options, isolatedCodex });
  const result = async () => (await scan()).find(item => item.id === 'codex');
  const path = join(options.cwd, 'onboarding.json');
  const codex = { id: 'codex', model: 'default', effort: 'default' };
  const restore = () => createOnboarding({ path, discover: scan, credentials: { list: async () => [] } });
  await writeFile(path, JSON.stringify({ format: 1, diskAccess: 'ask', runtimes: [codex] }));
  assert.equal((await result()).status, 'unverified');
  for (const invalid of ['ready', 'Logged in using ChatGPT', '{"version":"0.177.4","auth":"api-key","profileId":"qa-codex"}',
    '{"version":"0.177.4","auth":"chatgpt","profileId":"another-profile"}',
    '{"version":"0.177.4","auth":"chatgpt","profileId":"qa-codex","unexpected":true}']) {
    await writeFile(readiness, invalid);
    assert.equal((await result()).status, 'unverified');
  }
  await writeFile(readiness, '{"version":"0.177.4","auth":"chatgpt","profileId":"qa-codex"}');
  assert.equal((await result()).executable, executable);
  assert.equal((await result()).isolatedProfileId, 'qa-codex');
  const restored = await restore();
  assert.deepEqual((await restored.status()).choices, [codex]);
  assert.equal(restored.binding('codex').isolatedProfileId, 'qa-codex');
  await writeFile(executable, '# changed', { mode: 0o700 });
  assert.equal((await result()).status, 'unverified');
  const stale = await restore();
  assert.deepEqual((await stale.status()).choices, []);
  await assert.rejects(access(join(options.cwd, 'ordinary-started')), { code: 'ENOENT' });
});

test('isolated discovery rejects a failed or timed-out launcher even with a signed-in ordinary CLI', { skip: posixLauncherSkip, timeout: 8000 }, async t => {
  const options = await launcherFixture(t, {
    codex: `echo called >> ordinary-started
if [ "$1" = --version ]; then echo '0.177.4'; else echo 'Logged in using ChatGPT'; fi`,
    failure: `echo '{"version":"0.177.4","auth":"chatgpt","profileId":"qa-codex"}'; exit 1`,
    timeout: `echo '{"version":"0.177.4","auth":"chatgpt","profileId":"qa-codex"}'; exec /bin/sleep 15`,
  });
  for (const name of ['failure', 'timeout']) {
    const executable = join(options.cwd, name);
    const isolatedCodex = { executable, sha256: createHash('sha256').update(await readFile(executable)).digest('hex'), profileId: 'qa-codex' };
    assert.equal((await discover({ ...options, isolatedCodex })).find(item => item.id === 'codex').status, 'unverified');
  }
  await assert.rejects(access(join(options.cwd, 'ordinary-started')), { code: 'ENOENT' });
});

test('does not publish raw subprocess output or claim an unsupported adapter is ready', async t => {
  const options = await fixture(t, {
    claude: `console.log(arg === '--version' ? '2.1.12' : '{"loggedIn":"yes","token":"fake-secret"}');`,
    codex: `if (arg === '--version') console.log('codex-cli 0.173.0'); else { console.log('Logged in using ChatGPT'); process.exitCode = 1; }`,
    agy: `console.log('1.5.24 fake-secret');`,
  });
  const result = await discover(options);
  assert.deepEqual(result.map(({ status }) => status), ['unverified', 'unverified', 'unsupported', 'missing']);
  assert.doesNotMatch(JSON.stringify(result), /fake-secret/);
});

test('packaged Windows discovers, saves and restores Codex and sends a prompt as one literal argument', async t => {
  const options = await fixture(t, { codex: `
    if (arg === '--version') console.log('codex-cli 0.173.0');
    else if (arg === 'login') console.log('Logged in using ChatGPT');
    else if (arg === 'exec') {
      console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: process.argv.at(-1) } }));
      console.log(JSON.stringify({ type: 'turn.completed' }));
    }
  ` });
  const scan = await packagedDiscovery(options, 'win32');
  const detected = (await scan()).find(item => item.id === 'codex');
  assert.equal(detected?.status, 'ready');
  const path = join(options.cwd, 'onboarding.json');
  const open = () => createOnboarding({ path, discover: scan, credentials: { list: async () => [] } });
  const choices = [{ id: 'codex', model: 'default', effort: 'default' }];
  const ready = { ready: true, repair: false, choices };
  assert.deepEqual(await (await open()).finish({ diskAccess: 'ask', runtimes: choices }), ready);
  const restored = await open();
  assert.deepEqual(await restored.status(), ready);
  const selected = restored.binding('codex');
  assert.deepEqual(selected.executable, detected.executable);
  const prompt = '中文 & "quoted" | %PATH% \n $(echo hello)';
  const turn = codexRuntime(selected).execute({ prompt, cwd: options.cwd, envPath: selected.envPath,
    mcp: { url: 'http://127.0.0.1:1/', token: 'fixture' }, systemPrompt: 'fixture', onText() {} });
  assert.equal((await turn.result).text, prompt);
});

test('Windows prefers a native .exe and leaves unknown .cmd files unsupported', { skip: process.platform !== 'win32' }, async t => {
  const options = await fixture(t, {});
  const claude = join(options.cwd, 'claude.exe');
  await installFixtureNode(claude);
  await writeFile(join(options.cwd, 'auth'), `console.log('{"loggedIn":true}');`);
  for (const name of ['claude.cmd', 'codex.cmd']) {
    await writeFile(join(options.cwd, name), '@echo unexpected > started');
  }
  const [native, unknown] = await discover(options);
  assert.equal(native.status, 'ready');
  assert.equal(native.executable, claude);
  assert.equal(unknown.status, 'unsupported');
  await assert.rejects(access(join(options.cwd, 'started')), { code: 'ENOENT' });
});
