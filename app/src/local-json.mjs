import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';

export async function readLocalJson(path, schema, defaultValue) {
  try {
    return schema.parse(JSON.parse(await readFile(path, 'utf8')));
  } catch (failure) {
    if (failure.code === 'ENOENT' && defaultValue !== undefined) return defaultValue;
    throw failure;
  }
}

export async function writeLocalJson(path, document) {
  const staging = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(staging, JSON.stringify(document), { mode: 0o600, flag: 'wx' });
    await rename(staging, path);
  } catch (failure) {
    await rm(staging, { force: true });
    throw failure;
  }
}
