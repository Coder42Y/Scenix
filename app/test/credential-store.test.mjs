import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCredentialStore, CredentialUnreadableError } from '../src/credential-store.mjs';

// 测试用的假加密：和 safeStorage 一样，密文里看不到明文，且换了钥匙就解不开。
function fakeCipher(secret = 'k1') {
  return {
    encrypt: text => Buffer.from(secret + ':' + Buffer.from(text).reverse().toString('base64')),
    decrypt: buffer => {
      const [prefix, body] = buffer.toString().split(':');
      if (prefix !== secret) throw new Error('wrong key');
      return Buffer.from(body, 'base64').reverse().toString();
    },
  };
}

async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), 'scenix-credentials-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'credentials.json');
  return { path, open: cipher => createCredentialStore({ path, cipher: cipher ?? fakeCipher() }) };
}

test('a credential round-trips and never appears in plaintext on disk', async t => {
  const { path, open } = await setup(t);
  const store = open();
  assert.equal(await store.read('openai'), undefined);

  const saved = await store.modify('openai', async () => ({ type: 'api_key', key: 'sk-very-secret' }));
  assert.deepEqual(saved, { type: 'api_key', key: 'sk-very-secret' });
  assert.deepEqual(await store.read('openai'), { type: 'api_key', key: 'sk-very-secret' });
  assert.deepEqual(await store.list(), [{ providerId: 'openai', type: 'api_key' }]);

  const onDisk = await readFile(path, 'utf8');
  assert.doesNotMatch(onDisk, /sk-very-secret|openai|api_key/);
  assert.deepEqual(await open().read('openai'), { type: 'api_key', key: 'sk-very-secret' });
});

test('modify sees the current credential and can leave it unchanged', async t => {
  const { open } = await setup(t);
  const store = open();
  await store.modify('anthropic', async () => ({ type: 'oauth', access: 'a1', refresh: 'r1', expires: 1 }));

  const seen = [];
  const unchanged = await store.modify('anthropic', async current => {
    seen.push(current);
    return undefined;
  });
  assert.equal(seen[0].access, 'a1');
  assert.equal(unchanged.access, 'a1');

  const refreshed = await store.modify('anthropic', async current => ({ ...current, access: 'a2' }));
  assert.equal(refreshed.access, 'a2');
  assert.equal((await store.read('anthropic')).access, 'a2');
});

test('concurrent modifications are serialised and none is lost', async t => {
  const { open } = await setup(t);
  const store = open();
  await store.modify('counter', async () => ({ type: 'api_key', key: '0' }));
  await Promise.all(Array.from({ length: 12 }, () => store.modify('counter', async current => {
    await new Promise(resolve => setTimeout(resolve, 2));
    return { type: 'api_key', key: String(Number(current.key) + 1) };
  })));
  assert.equal((await store.read('counter')).key, '12');
});

test('delete removes a credential and leaves the others', async t => {
  const { open } = await setup(t);
  const store = open();
  await store.modify('a', async () => ({ type: 'api_key', key: '1' }));
  await store.modify('b', async () => ({ type: 'api_key', key: '2' }));
  await store.delete('a');
  await store.delete('missing');
  assert.equal(await store.read('a'), undefined);
  assert.equal((await store.read('b')).key, '2');
  assert.deepEqual(await store.list(), [{ providerId: 'b', type: 'api_key' }]);
});

test('credentials that cannot be decrypted are reported, not silently discarded', async t => {
  const { path, open } = await setup(t);
  await open(fakeCipher('old-key')).modify('openai', async () => ({ type: 'api_key', key: 'x' }));

  const store = open(fakeCipher('new-key'));
  await assert.rejects(store.read('openai'), error => error instanceof CredentialUnreadableError && /重新登录/.test(error.message));
  await assert.rejects(store.list(), CredentialUnreadableError);
  await assert.rejects(store.modify('openai', async () => ({ type: 'api_key', key: 'y' })), CredentialUnreadableError);
  // 失败的写入不能覆盖旧文件。
  assert.deepEqual(await open(fakeCipher('old-key')).read('openai'), { type: 'api_key', key: 'x' });

  await writeFile(path, 'not json');
  await assert.rejects(open().read('openai'), CredentialUnreadableError);
});
