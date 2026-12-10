import { app } from 'electron';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../runtime/csv.py', import.meta.url));
const dataExtensions = new Set(['.csv', '.xlsx']);

function runCsv(request) {
  const bundled = app.isPackaged;
  const executable = bundled ? join(process.resourcesPath, 'scenix-csv', 'scenix-csv') : 'uv';
  const args = bundled ? [] : ['run', '--script', script];
  return new Promise((resolve, reject) => {
    const child = execFile(executable, args, {
      timeout: 45000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
    }, (error, output, stderr) => {
      if (error) {
        if (error.code === 'ENOENT') {
          reject(new Error(bundled ? '安装包缺少 CSV 运行环境。' : '开发环境缺少 uv，无法启动 CSV 运行环境。'));
        } else {
          reject(new Error(stderr.trim() || error.message));
        }
        return;
      }
      try {
        resolve(JSON.parse(output));
      } catch (failure) {
        reject(failure);
      }
    });
    child.stdin.on('error', reject);
    child.stdin.end(JSON.stringify(request));
  });
}

function sourceStamp(path, info) {
  const metadata = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].map(String);
  return createHash('sha256').update(JSON.stringify([path, ...metadata])).digest('hex');
}

export function staleCanvasSource() {
  return new Error('数据文件版本已变更。若数据结构兼容，请刷新当前 Canvas 后再筛选；否则请换回兼容数据或重新分析。');
}

export function createCsvStore(folder) {
  let current;

  return {
    async import(source, query, selected = null, { expectedStamp } = {}) {
      if (typeof source !== 'string' || !isAbsolute(source) || !dataExtensions.has(extname(source).toLowerCase())) {
        throw new Error('请选择本地 CSV 或 Excel（.xlsx）文件。');
      }
      const path = await realpath(source);
      const info = await stat(path, { bigint: true });
      if (!info.isFile()) throw new Error('请选择本地 CSV 或 Excel（.xlsx）文件。');
      const stamp = sourceStamp(path, info);
      if (folder) {
        const relativePath = relative(folder, path);
        if (relativePath === '..' || relativePath.startsWith('..' + sep) || isAbsolute(relativePath)) {
          throw new Error('请选择项目文件夹内的数据文件。');
        }
      }
      if (expectedStamp !== undefined && stamp !== expectedStamp) throw staleCanvasSource();
      const directory = await mkdtemp(join(tmpdir(), 'scenix-csv-'));
      const database = join(directory, 'data.duckdb');
      let imported;
      try {
        imported = await runCsv({ operation: 'import', database, source: path, query, selected });
        if (sourceStamp(path, await stat(path, { bigint: true })) !== stamp) throw new Error('数据文件在读取时已变更，请重新导入。');
      } catch (error) {
        await rm(directory, { recursive: true, force: true });
        throw error;
      }

      const previous = current;
      const { profile, projection } = imported;
      const reference = { name: basename(source), rowCount: profile.rowCount, path: source, stamp };
      current = { directory, database, profile, source: reference };
      if (previous) await rm(previous.directory, { recursive: true, force: true });
      return { source: reference, projection };
    },
    source() {
      return current?.source;
    },
    describe() {
      if (!current) throw new Error('请先导入 CSV。');
      return current.profile;
    },
    aggregate(query, selected = null, includeOptions = false) {
      if (!current) throw new Error('请先导入 CSV。');
      return runCsv({ operation: 'aggregate', database: current.database, query, selected, includeOptions });
    },
    sample() {
      if (!current) throw new Error('请先导入 CSV。');
      return runCsv({ operation: 'sample', database: current.database });
    },
    async close() {
      if (current) await rm(current.directory, { recursive: true, force: true });
    },
  };
}
