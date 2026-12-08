import { constants } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import Type from 'typebox';

const limit = 16 * 1024;

export function textReadTool({ cwd, policy, ask }) {
  return {
    name: 'read_text_file', label: '读取文本文件', serial: true,
    description: '读取 UTF-8 文本（最多前 16 KiB，可能整份发送给模型）。分析已导入的数据请先使用 CSV 工具。',
    parameters: Type.Object({ path: Type.String({ minLength: 1, maxLength: 4096 }) }),
    execute: async ({ path }) => ({ text: await readTextFile({ requested: path, cwd, policy, ask }) }),
  };
}

export async function readTextFile({ requested, cwd, policy, ask }) {
  if (policy !== 'ask' && policy !== 'allow') throw new Error('当前配置禁止读取文件。');
  try {
    const path = await realpath(resolve(cwd, requested));
    const before = await stat(path, { bigint: true });
    if (!before.isFile()) throw new Error();
    // File names and extensions cannot attest that content is not a raw dataset.
    // Ask before opening any arbitrary file, even one inside the project.
    if (policy === 'ask') await ask(`允许将此文件内容发送给模型？最多前 16 KiB，短文件会整份发送，不受 CSV 样本开关限制。\n${path}`);
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const after = await handle.stat({ bigint: true });
      if (!after.isFile() || before.dev !== after.dev || before.ino !== after.ino || await realpath(path) !== path) throw new Error();
      const buffer = Buffer.alloc(limit);
      const { bytesRead } = await handle.read(buffer, 0, limit, 0);
      const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead), { stream: bytesRead === limit });
      if (text.includes('\0')) throw new Error();
      return after.size > BigInt(bytesRead) ? `${text}\n[仅显示文件的前 16 KiB]` : text;
    } finally { await handle.close(); }
  } catch {
    throw new Error('无法读取文件、文件不是 UTF-8 文本，或用户未授权。');
  }
}
