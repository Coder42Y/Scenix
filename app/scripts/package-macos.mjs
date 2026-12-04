import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { packager } from '@electron/packager';

if (process.platform !== 'darwin') throw new Error('请在 macOS 上构建 macOS 安装包。');

const execute = promisify(execFile);
const appDir = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(await readFile(join(appDir, 'package.json'), 'utf8'));
const output = join(appDir, 'out');
const work = await mkdtemp(join(tmpdir(), 'scenix-macos-'));

async function run(command, args) {
  try {
    await execute(command, args, { cwd: appDir, maxBuffer: 4 * 1024 * 1024 });
  } catch (failure) {
    throw new Error((failure.stderr || failure.stdout || failure.message).trim(), { cause: failure });
  }
}

try {
  await mkdir(output, { recursive: true });
  await run('uv', [
    'run', '--no-project', '--python', '3.11',
    '--with', 'duckdb==1.4.4', '--with', 'openpyxl==3.1.5', '--with', 'pyinstaller==6.22.3',
    'python', '-m', 'PyInstaller', '--onedir', '--name', 'scenix-csv',
    '--distpath', join(work, 'runtime'), '--workpath', join(work, 'build'), '--specpath', work,
    join(appDir, 'runtime', 'csv.py'),
  ]);
  const [result] = await packager({
    dir: appDir,
    out: output,
    name: 'Scenix',
    appBundleId: 'com.coder42y.scenix',
    appVersion: pkg.version,
    electronVersion: pkg.devDependencies.electron,
    platform: 'darwin',
    arch: process.arch,
    asar: false,
    overwrite: true,
    ignore: path => Boolean(path) && (
      !/^\/(?:src|dist|node_modules)(?:\/|$)|^\/(?:package\.json|index\.html)$/.test(path)
      || /^\/src\/.*\.(?:jsx|css)$/.test(path)
    ),
    extraResource: join(work, 'runtime', 'scenix-csv'),
  });
  const bundle = join(result, 'Scenix.app');
  await run('codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', bundle]);
  await run('codesign', ['--verify', '--deep', '--strict', bundle]);

  const volume = join(work, 'volume');
  await mkdir(volume);
  await cp(bundle, join(volume, 'Scenix.app'), { recursive: true, verbatimSymlinks: true });
  await symlink('/Applications', join(volume, 'Applications'));
  const image = join(output, `Scenix-${pkg.version}-macOS-${process.arch}.dmg`);
  await run('hdiutil', ['create', '-ov', '-format', 'UDZO', '-volname', 'Scenix', '-srcfolder', volume, image]);
  console.log(image);
} finally {
  await rm(work, { recursive: true, force: true });
}
