import { constants } from 'node:fs';
import { lstat, open, realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import Type from 'typebox';

const limit = 16 * 1024;

function sameIdentity(left, right) {
  return left?.dev === right.dev && left?.ino === right.ino;
}

// Capture at explicit registration; callers must not backfill it when restoring a project.
export async function registeredRootIdentity(folder) {
  if (typeof folder !== 'string' || !isAbsolute(folder)) return;
  try {
    if (await realpath(folder) !== folder) return;
    const identity = await lstat(folder, { bigint: true });
    if (identity.isDirectory() && identity.ino > 0n && identity.birthtimeNs > 0n) {
      return `${identity.dev}:${identity.ino}:${identity.birthtimeNs}`;
    }
  } catch {
    // A missing or inaccessible binding cannot grant automatic reads.
  }
}

export function textReadTool({ cwd, projectFolder, folderIdentity, policy, ask }) {
  return {
    name: 'read_text_file', label: '读取文本文件', serial: true,
    description: '读取 UTF-8 文本（最多前 16 KiB，可能整份发送给模型）。分析已导入的数据请先使用 CSV 工具。',
    parameters: Type.Object({ path: Type.String({ minLength: 1, maxLength: 4096 }) }),
    execute: async ({ path }) => ({ text: await readTextFile({ requested: path, cwd, projectFolder, folderIdentity, policy, ask }) }),
  };
}

export async function readTextFile({ requested, cwd, projectFolder, folderIdentity, policy, ask }) {
  if (policy !== 'ask' && policy !== 'allow') throw new Error('当前配置禁止读取文件。');
  try {
    const registered = policy === 'allow' && folderIdentity && folderIdentity === await registeredRootIdentity(projectFolder);
    const candidate = resolve(cwd, requested);
    const path = await realpath(candidate);
    const before = await stat(path, { bigint: true });
    if (!before.isFile()) throw new Error();
    const segment = registered ? relative(projectFolder, path) : null;
    const inScope = segment !== null && segment !== '..' && !segment.startsWith('..' + sep) && !isAbsolute(segment);
    if (!inScope) {
      if (typeof ask !== 'function') throw new Error();
      await ask(`允许将此文件内容发送给模型？最多前 16 KiB，短文件会整份发送，不受 CSV 样本开关限制。\n${path}`);
    }
    async function verifyScope() {
      const current = await lstat(path, { bigint: true });
      if (!current.isFile() || !sameIdentity(current, before) || await realpath(candidate) !== path ||
          folderIdentity !== await registeredRootIdentity(projectFolder)) throw new Error();
    }
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const after = await handle.stat({ bigint: true });
      if (!after.isFile() || !sameIdentity(after, before) || await realpath(path) !== path) throw new Error();
      if (inScope) await verifyScope();
      const buffer = Buffer.alloc(limit);
      const { bytesRead } = await handle.read(buffer, 0, limit, 0);
      if (inScope) await verifyScope();
      const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead), { stream: bytesRead === limit });
      if (text.includes('\0')) throw new Error();
      return after.size > BigInt(bytesRead) ? `${text}\n[仅显示文件的前 16 KiB]` : text;
    } finally { await handle.close(); }
  } catch {
    throw new Error('无法读取文件、文件不是 UTF-8 文本，或用户未授权。');
  }
}
