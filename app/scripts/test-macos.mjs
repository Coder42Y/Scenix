import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

if (process.platform !== 'darwin') throw new Error('请在 macOS 上验收 macOS 安装包。');

const execute = promisify(execFile);
const appDir = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(await readFile(join(appDir, 'package.json'), 'utf8'));
const image = join(appDir, 'out', `Scenix-${pkg.version}-macOS-${process.arch}.dmg`);
const work = await mkdtemp(join(tmpdir(), 'scenix-macos-test-'));
const mount = join(work, 'volume');
const bundle = join(work, 'Scenix.app');
let mounted = false;

try {
  await mkdir(mount);
  await execute('hdiutil', ['attach', image, '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount]);
  mounted = true;
  await execute('ditto', [join(mount, 'Scenix.app'), bundle]);
  await execute('hdiutil', ['detach', mount]);
  mounted = false;
  await execute('codesign', ['--verify', '--deep', '--strict', bundle]);

  const executable = join(bundle, 'Contents', 'MacOS', 'Scenix');
  const home = join(work, 'home');
  await mkdir(home);
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--test', 'test/flow.test.mjs', 'test/packaged-codex.test.mjs'], {
      cwd: appDir,
      env: {
        HOME: home,
        CFFIXED_USER_HOME: home,
        TMPDIR: home,
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        SCENIX_TEST_EXECUTABLE: executable,
      },
      stdio: 'inherit',
    });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`macOS 安装包验收失败（${signal ?? code}）。`));
    });
  });
} finally {
  if (mounted) await execute('hdiutil', ['detach', mount]);
  await rm(work, { recursive: true, force: true });
}
