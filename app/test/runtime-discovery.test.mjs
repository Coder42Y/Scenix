import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const discover = async options => {
  const { discoverRuntimes } = await import('../src/runtime-discovery.mjs');
  return discoverRuntimes(options);
};

async function fixture(t, entries) {
  const directory = await mkdtemp(join(tmpdir(), 'scenix-discovery-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const [name, commands] of Object.entries(entries)) {
    await writeFile(join(directory, name), '#!/bin/sh\n' + commands, { mode: 0o700 });
  }
  return { directories: [directory], cwd: directory };
}

test('requires an affirmative login status, not merely a CLI version', async t => {
  const options = await fixture(t, {
    claude: `if [ "$1" = --version ]; then echo '2.1.12 (Claude Code)'; else echo '{"loggedIn":false}'; fi`,
    codex: `if [ "$1" = --version ]; then echo 'codex-cli 0.173.0'; else echo 'Logged in using ChatGPT' >&2; fi`,
  });
  const result = await discover(options);
  assert.deepEqual(result.map(({ id, status, version }) => [id, status, version]), [
    ['claude-code', 'signed-out', '2.1.12'], ['codex', 'ready', '0.173.0'],
    ['agy', 'missing', undefined], ['pi', 'missing', undefined],
  ]);
});

test('disabled Codex discovery and onboarding never probe or restore the CLI', async t => {
  const options = await fixture(t, {
    claude: `case "$1" in --version) echo '2.1.12';; auth) echo '{"loggedIn":true}';; esac`,
    codex: `echo "$1" >> codex-started
if [ "$1" = --version ]; then echo 'codex-cli 0.173.0'; else echo 'Logged in using ChatGPT'; fi`,
  });
  const { createOnboarding } = await import('../src/onboarding.mjs');
  const path = join(options.cwd, 'onboarding.json');
  const marker = join(options.cwd, 'codex-started');
  const scan = () => discover({ ...options, codexAllowed: false });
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
});

test('does not publish raw subprocess output or claim an unsupported adapter is ready', async t => {
  const options = await fixture(t, {
    claude: `if [ "$1" = --version ]; then echo '2.1.12'; else echo '{"loggedIn":"yes","token":"fake-secret"}'; fi`,
    codex: `if [ "$1" = --version ]; then echo 'codex-cli 0.173.0'; else echo 'Logged in using ChatGPT'; exit 1; fi`,
    agy: `echo '1.5.24 fake-secret'`,
  });
  const result = await discover(options);
  assert.deepEqual(result.map(({ status }) => status), ['unverified', 'unverified', 'unsupported', 'missing']);
  assert.doesNotMatch(JSON.stringify(result), /fake-secret/);
});
