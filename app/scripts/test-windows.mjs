import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('请在 Windows x64 上验证 Windows 安装包。');
}

const appDir = fileURLToPath(new URL('../', import.meta.url));
const directory = resolve(process.argv[2] ?? join(appDir, 'out', 'Scenix-win32-x64'));
const executable = join(directory, 'Scenix.exe');
await access(executable);
await access(join(directory, 'resources', 'scenix-csv', 'scenix-csv.exe'));

// Exercise the packaged app with isolated profiles and no developer binaries.
const env = { SCENIX_TEST_EXECUTABLE: executable, PATH: join(process.env.SystemRoot, 'System32') };
for (const name of ['SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA']) {
  if (process.env[name]) env[name] = process.env[name];
}
const child = spawn(process.execPath, ['--test', 'test/flow.test.mjs'], {
  cwd: appDir, env, windowsHide: true, stdio: 'inherit',
});
const [code, signal] = await once(child, 'exit');
if (code !== 0) throw new Error(`Windows 安装包验收失败（${signal ?? code}）。`);
