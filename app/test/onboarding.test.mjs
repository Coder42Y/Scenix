import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createCredentialStore } from '../src/credential-store.mjs';

async function setup(t, overrides = {}) {
  const { createOnboarding } = await import('../src/onboarding.mjs');
  const directory = await mkdtemp(join(tmpdir(), 'scenix-onboarding-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'setup.json');
  const credentials = createCredentialStore({ path: join(directory, 'encrypted'), cipher: {
    encrypt: value => Buffer.from(value).reverse(), decrypt: value => Buffer.from(value).reverse().toString(),
  } });
  const fakeModels = [{ id: 'tiny', label: 'Tiny', levels: ['off', 'high'] }];
  const builtin = {
    catalog: async () => ({ subscriptions: [], apiKeys: [{ id: 'openai', name: 'OpenAI', modelCount: 1 }] }),
    authenticate: async ({ key }) => {
      if (key !== 'fixture-secret') throw Error('upstream echo: ' + key);
      return { type: 'api_key', key };
    },
    models: async () => fakeModels,
    restore: async (_settings, store) => Boolean(await store.read('openai')),
    ...overrides,
  };
  const open = () => createOnboarding({ path, credentials, builtin, discover: async () => [
    { id: 'claude-code', status: 'ready', executable: '/fixture/claude', engines: [{ id: 'default', levels: ['default', 'high'] }] },
    { id: 'codex', label: 'Codex', status: 'ready', executable: '/fixture/codex', engines: [{ id: 'default', label: 'Default', levels: ['default'] }] },
    { id: 'agy', label: 'AGY', status: 'unsupported' },
  ] });
  return { path, open, credentials, directory, credentialPath: join(directory, 'encrypted') };
}
const finish = { runtimes: [{ id: 'builtin', model: 'tiny', effort: 'high' }], diskAccess: 'ask' };

test('a bad key is retryable; a good key is a candidate until validated configuration is committed', async t => {
  const { open, path } = await setup(t);
  const wizard = await open();
  await assert.rejects(wizard.authenticate({ type: 'api_key', provider: 'openai', key: 'bad-secret' }), error => !error.message.includes('bad-secret'));
  const next = await wizard.authenticate({ type: 'api_key', provider: 'openai', key: 'fixture-secret' });
  assert.equal(next.models[0].id, 'tiny');
  assert.doesNotMatch(JSON.stringify(next), /fixture-secret/);
  assert.equal((await (await open()).status()).ready, false);
  await assert.rejects(wizard.finish({ ...finish, runtimes: [{ id: 'builtin', model: 'tiny', effort: 'invalid' }] }));
  await wizard.finish(finish);
  assert.doesNotMatch(await readFile(path, 'utf8'), /fixture-secret/);
  const recovered = await open();
  assert.equal((await recovered.status()).ready, true);
  assert.equal(recovered.binding('builtin').effort, 'high');
});

test('cancel invalidates a late OAuth result without clobbering the next attempt', async t => {
  const late = Promise.withResolvers();
  const started = Promise.withResolvers();
  const { open } = await setup(t, { authenticate: ({ type, key }) => {
    if (type !== 'oauth') return { type: 'api_key', key };
    started.resolve();
    return late.promise;
  } });
  const wizard = await open();
  const old = wizard.authenticate({ type: 'oauth', provider: 'openai-codex' });
  const rejected = assert.rejects(old, /取消/);
  await started.promise;
  wizard.cancel();
  await wizard.authenticate({ type: 'api_key', provider: 'openai', key: 'fixture-secret' });
  late.resolve({ type: 'oauth', access: 'late' });
  await rejected;
  await wizard.finish(finish);
  assert.equal(wizard.binding('builtin').provider, 'openai');
});

test('missing protected credential returns to repair without rewriting the selected configuration', async t => {
  const { open, path, credentials } = await setup(t);
  const wizard = await open();
  await wizard.authenticate({ type: 'api_key', provider: 'openai', key: 'fixture-secret' });
  await wizard.finish(finish);
  const saved = await readFile(path, 'utf8');
  await credentials.delete(JSON.parse(saved).account.ref);
  assert.deepEqual(await (await open()).status(), { ready: false, repair: true, choices: [] });
  assert.equal(await readFile(path, 'utf8'), saved);
});

test('unreadable credentials are preserved until the user explicitly confirms replacing the active store', async t => {
  const { open, path, directory, credentialPath } = await setup(t);
  const initial = await open();
  await initial.authenticate({ type: 'api_key', provider: 'openai', key: 'fixture-secret' });
  await initial.finish(finish);
  const originalSettings = await readFile(path);
  const old = Buffer.from('{"format":1,"data":"invalid-ciphertext"}');
  await writeFile(credentialPath, old, { mode: 0o600 });
  const wizard = await open();
  assert.deepEqual(await wizard.status(), { ready: false, repair: true, credentialRecovery: true, choices: [] });
  await wizard.authenticate({ type: 'api_key', provider: 'openai', key: 'fixture-secret' });
  await assert.rejects(wizard.finish(finish), /保留/);
  assert.deepEqual(await readFile(credentialPath), old);
  assert.deepEqual(await readFile(path), originalSettings);
  assert.ok(!(await readdir(directory)).some(name => name.includes('.unreadable-')));
  await wizard.finish({ ...finish, recoverCredentials: true });
  assert.equal((await (await open()).status()).ready, true);
  const backups = (await readdir(directory)).filter(name => name.includes('.unreadable-'));
  assert.equal(backups.length, 1);
  assert.deepEqual(await readFile(join(directory, backups[0])), old);
  assert.doesNotMatch(await readFile(credentialPath, 'utf8'), /fixture-secret/);
});

test('mixed configuration keeps the CLI usable and repairs only the built-in account', async t => {
  const { open, path, directory, credentialPath } = await setup(t);
  const claude = { id: 'claude-code', model: 'default', effort: 'high' };
  const initial = await open();
  const auth = { type: 'api_key', provider: 'openai', key: 'fixture-secret' };
  await initial.authenticate(auth);
  await initial.finish({ ...finish, diskAccess: 'deny', runtimes: [claude, ...finish.runtimes] });
  const original = await readFile(path);
  const unreadable = Buffer.from('{"format":1,"data":"invalid-ciphertext"}');
  await writeFile(credentialPath, unreadable);

  const wizard = await open();
  assert.deepEqual(await wizard.status(), { ready: true, repair: false, builtinRepair: true, credentialRecovery: true, choices: [claude] });
  const cli = wizard.binding('claude-code');
  assert.equal(cli.executable, '/fixture/claude');
  assert.equal(cli.diskAccess, 'deny');
  assert.equal(wizard.binding('builtin'), undefined);
  await wizard.authenticate(auth);
  const recovery = { restoreBuiltin: finish.runtimes[0] };
  await assert.rejects(wizard.finish(recovery), /保留/);
  await assert.rejects(wizard.finish({ ...finish, recoverCredentials: true }));
  wizard.cancel();
  await assert.rejects(wizard.finish({ ...recovery, recoverCredentials: true }), /验证/);
  assert.deepEqual(await readFile(path), original);
  assert.deepEqual(await readFile(credentialPath), unreadable);
  assert.ok(!(await readdir(directory)).some(name => name.includes('.unreadable-')));

  await wizard.authenticate(auth);
  const confirmed = { ...recovery, recoverCredentials: true };
  await rename(path, `${path}.previous`);
  await mkdir(path);
  await assert.rejects(wizard.finish(confirmed), /无法保存配置/);
  assert.deepEqual(await readFile(credentialPath), unreadable);
  assert.equal(wizard.binding('claude-code'), cli);
  assert.equal((await wizard.status()).credentialRecovery, true);
  await rmdir(path);
  await rename(`${path}.previous`, path);

  const result = await wizard.finish(confirmed);
  assert.deepEqual(result.choices, [claude, ...finish.runtimes]);
  assert.equal(result.credentialRecovery, undefined);
  assert.equal(wizard.binding('claude-code'), cli);
  assert.equal(wizard.binding('builtin').diskAccess, 'deny');
  const archives = (await readdir(directory)).filter(name => name.includes('.unreadable-'));
  assert.equal(archives.length, 1);
  assert.deepEqual(await readFile(join(directory, archives[0])), unreadable);
  const reopened = await open();
  assert.deepEqual(await reopened.status(), result);
  await assert.rejects(reopened.authenticate(auth), /无法开始认证/);
});

test('external-only setup with unreadable credentials does not leave a dead recovery entry', async t => {
  const { open, credentialPath } = await setup(t);
  const unreadable = Buffer.from('{"format":1,"data":"invalid-ciphertext"}');
  await writeFile(credentialPath, unreadable);
  const wizard = await open();
  assert.equal((await wizard.status()).credentialRecovery, true);
  const cli = { id: 'codex', model: 'default', effort: 'default' };
  const ready = { ready: true, repair: false, choices: [cli] };
  assert.deepEqual(await wizard.finish({ runtimes: [cli], diskAccess: 'ask' }), ready);
  assert.deepEqual(await (await open()).status(), ready);
  assert.deepEqual(await readFile(credentialPath), unreadable);
});

for (const expired of [false, true]) {
  test(`mixed setup offers built-in repair when credentials are ${expired ? 'expired' : 'missing'}`, async t => {
    const { open, path, credentials, directory } = await setup(t, {
      restore: async () => !expired,
    });
    const cli = { id: 'claude-code', model: 'default', effort: 'high' };
    const auth = { type: 'api_key', provider: 'openai', key: 'fixture-secret' };
    const initial = await open();
    await initial.authenticate(auth);
    await initial.finish({ ...finish, diskAccess: 'deny', runtimes: [cli, ...finish.runtimes] });
    if (!expired) await credentials.delete(JSON.parse(await readFile(path, 'utf8')).account.ref);
    const wizard = await open();
    assert.deepEqual(await wizard.status(), { ready: true, repair: false, builtinRepair: true, choices: [cli] });
    const binding = wizard.binding('claude-code');
    await wizard.authenticate(auth);
    assert.deepEqual((await wizard.finish({ restoreBuiltin: finish.runtimes[0] })).choices, [cli, ...finish.runtimes]);
    assert.equal(wizard.binding('claude-code'), binding);
    assert.equal(wizard.binding('builtin').diskAccess, 'deny');
    assert.ok(!(await readdir(directory)).some(name => name.includes('.unreadable-')));
  });
}

test('an external-only configuration skips account setup and Codex uses its declared allow policy', async t => {
  const { open } = await setup(t);
  const wizard = await open();
  await assert.rejects(wizard.finish({ runtimes: [{ id: 'agy', model: 'default', effort: 'default' }], diskAccess: 'ask' }));
  await wizard.finish({ runtimes: [{ id: 'codex', model: 'default', effort: 'default' }], diskAccess: 'ask' });
  const recovered = await open();
  assert.equal((await recovered.status()).ready, true);
  assert.equal(recovered.binding('codex').diskAccess, 'allow');
  assert.equal(recovered.binding('codex').executable, '/fixture/codex');
});
