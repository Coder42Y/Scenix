import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { readLocalJson, writeLocalJson } from './local-json.mjs';

const fileSchema = z.object({ format: z.literal(1), data: z.string() });
const credentialsSchema = z.record(z.string(), z.object({ type: z.enum(['api_key', 'oauth']) }).passthrough());

export class CredentialUnreadableError extends Error {
  constructor(cause) {
    super('无法读取已保存的登录信息，请重新登录。', { cause });
    this.name = 'CredentialUnreadableError';
  }
}

// Pi 的 CredentialStore：整份凭据加密后存一个文件，写入串行执行。cipher 在 Electron 里是 safeStorage（macOS 上落到钥匙串）。
// 读不出来时报错而不是当成没有，避免调用方用空凭据覆盖掉还可能恢复的旧文件。
export function createCredentialStore({ path, cipher }) {
  let queue = Promise.resolve();
  const serialized = task => {
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
  };

  async function load() {
    let file;
    try {
      file = await readLocalJson(path, fileSchema, null);
      if (file === null) return {};
      return credentialsSchema.parse(JSON.parse(cipher.decrypt(Buffer.from(file.data, 'base64'))));
    } catch (failure) {
      throw new CredentialUnreadableError(failure);
    }
  }

  async function save(credentials) {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeLocalJson(path, { format: 1, data: cipher.encrypt(JSON.stringify(credentials)).toString('base64') });
  }

  return {
    read: providerId => serialized(async () => (await load())[providerId]),
    list: () => serialized(async () => Object.entries(await load()).map(([providerId, { type }]) => ({ providerId, type }))),
    modify: (providerId, update) => serialized(async () => {
      const credentials = await load();
      const next = await update(credentials[providerId]);
      if (next === undefined) return credentials[providerId];
      await save({ ...credentials, [providerId]: next });
      return next;
    }),
    recover: (providerId, credential, commitSettings) => serialized(async () => {
      try { await load(); } catch (failure) {
        if (!(failure instanceof CredentialUnreadableError)) throw failure;
        // Encrypt first. If Keychain is still unavailable, leave the old file alone.
        const data = cipher.encrypt(JSON.stringify({ [providerId]: credential })).toString('base64');
        const old = await readFile(path);
        const archive = `${path}.unreadable-${randomUUID()}`;
        await writeFile(archive, old, { mode: 0o600, flag: 'wx' });
        await writeLocalJson(path, { format: 1, data });
        try {
          await commitSettings();
        } catch (failure) {
          // Keep the broken configuration recoverable if the settings write fails.
          await rename(archive, path);
          throw failure;
        }
        return;
      }
      throw new Error('旧凭据已可读，请重新打开 Scenix 后再继续。');
    }),
    delete: providerId => serialized(async () => {
      const credentials = await load();
      if (!(providerId in credentials)) return;
      const { [providerId]: _removed, ...rest } = credentials;
      await save(rest);
    }),
  };
}
