import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../runtime/csv.py', import.meta.url));

export class CsvError extends Error {
  constructor(message, toolMessage = message) {
    super(message);
    this.toolMessage = toolMessage;
  }
}

export function csvToolError(error) {
  return new CsvError(error instanceof CsvError
    ? error.toolMessage
    : '无法读取本地数据。请检查数据文件或重新导入后重试。');
}

export function runCsv(request, bundledExecutable) {
  const executable = bundledExecutable ?? 'uv';
  const args = bundledExecutable ? [] : ['run', '--script', script];
  return new Promise((resolve, reject) => {
    const child = execFile(executable, args, {
      timeout: 45000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
    }, (error, output) => {
      if (error?.code === 'ENOENT') {
        reject(new CsvError(bundledExecutable ? '安装包缺少 CSV 运行环境。' : '开发环境缺少 uv，无法启动 CSV 运行环境。'));
        return;
      }
      try {
        // Only explicit validation errors use the JSON protocol. Runtime diagnostics can contain source data.
        if (error?.code === 2) {
          const { inputError, toolMessage } = JSON.parse(output);
          if (typeof inputError === 'string' && typeof toolMessage === 'string') {
            reject(new CsvError(inputError, toolMessage));
            return;
          }
        }
        if (error) throw error;
        resolve(JSON.parse(output));
      } catch (failure) {
        reject(csvToolError(failure));
      }
    });
    child.stdin.on('error', error => reject(csvToolError(error)));
    child.stdin.end(JSON.stringify(request));
  });
}
