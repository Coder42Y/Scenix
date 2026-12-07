import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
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
