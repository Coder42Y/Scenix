import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { packager } from '@electron/packager';
import { runCsv } from '../src/csv-runtime.mjs';

if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('请在 Windows x64 上使用 64 位 Node.js 构建安装包。');
}

const appDir = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(await readFile(join(appDir, 'package.json'), 'utf8'));
const output = join(appDir, 'out');
const name = `Scenix-${pkg.version}-Windows-x64`;

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: appDir, stdio: 'inherit', windowsHide: true });
    child.once('error', reject);
    child.once('close', code => {
      if (code === 0) resolve();
      else reject(new Error(`${basename(command)} 退出，状态码 ${code}。`));
    });
  });
}

function findCompiler() {
  if (process.env.ISCC) return process.env.ISCC;
  const installed = [
    process.env['ProgramFiles(x86)'], process.env.ProgramFiles,
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs'),
  ].filter(Boolean).map(base => join(base, 'Inno Setup 6', 'ISCC.exe'));
  return installed.find(path => existsSync(path)) ?? 'ISCC.exe';
}

// Packager bypasses @electron/get's checksum check when electronZipDir is supplied.
async function verifiedElectronZip(work) {
  const directory = process.env.SCENIX_ELECTRON_ZIP_DIR;
  if (!directory) return undefined;
  const file = `electron-v${pkg.devDependencies.electron}-win32-x64.zip`;
  const checksums = JSON.parse(await readFile(join(appDir, 'node_modules', 'electron', 'checksums.json'), 'utf8'));
  const staged = join(work, file);
  await copyFile(join(directory, file), staged);
  const hash = createHash('sha256');
  await pipeline(createReadStream(staged), hash);
  if (hash.digest('hex') !== checksums[file]) throw new Error(`${file} SHA-256 校验失败。`);
  return work;
}

const work = await mkdtemp(join(tmpdir(), 'scenix-windows-'));
try {
  const electronZipDir = await verifiedElectronZip(work);
  await mkdir(output, { recursive: true });
  // Keep the entry point from shadowing Python's standard csv module during analysis.
  const entry = join(work, 'driver.py');
  await copyFile(join(appDir, 'runtime', 'csv.py'), entry);
  await run('uv', [
    'run', '--isolated', '--no-project', '--python', process.env.UV_PYTHON || '3.13',
    '--with', 'duckdb==1.4.4', '--with', 'openpyxl==3.1.5', '--with', 'pyinstaller==6.22.3',
    // DuckDB imports uuid dynamically when binding values to a statement.
    'python', '-I', '-m', 'PyInstaller', '--onedir', '--hidden-import=uuid', '--name', 'scenix-csv',
    '--distpath', join(work, 'runtime'), '--workpath', join(work, 'build'), '--specpath', work,
    entry,
  ]);

  // Catch missing dynamic imports before copying Electron and its dependencies.
  const executable = join(work, 'runtime', 'scenix-csv', 'scenix-csv.exe');
  for (const [sample, rows] of [['bench/datasets/餐厅账单.csv', 244], ['test/fixtures/sales.xlsx', 4]]) {
    const { profile } = await runCsv({
      operation: 'import', source: join(appDir, sample), database: join(work, `数据 ${rows}.duckdb`),
    }, executable);
    assert.equal(profile.rowCount, rows, sample);
  }

  const [bundle] = await packager({
    dir: appDir,
    out: output,
    name: 'Scenix',
    win32metadata: { CompanyName: 'Scenix', FileDescription: 'Scenix' },
    appVersion: pkg.version,
    electronVersion: pkg.devDependencies.electron,
    electronZipDir,
    platform: 'win32',
    arch: 'x64',
    asar: true,
    overwrite: true,
    ignore: path => Boolean(path) && (
      !/^\/(?:src|dist|windows|node_modules)(?:\/|$)|^\/(?:package\.json|index\.html)$/.test(path)
      || /^\/src\/.*\.(?:jsx|css)$/.test(path)
      || /^\/node_modules\/(?:\.bin|\.package-lock\.json)(?:\/|$)/.test(path)
    ),
    extraResource: join(work, 'runtime', 'scenix-csv'),
  });

  const zip = join(output, `${name}.zip`);
  await run(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-a', '-cf', zip, '-C', output, basename(bundle)]);
  console.log(zip);
  if (!process.argv.includes('--zip-only')) {
    await run(findCompiler(), [
      '/Qp', `/DScenixVersion=${pkg.version}`, `/O${output}`, `/F${name}-Setup`,
      join(appDir, 'scripts', 'windows.iss'),
    ]);
    console.log(join(output, `${name}-Setup.exe`));
  }
} finally {
  await rm(work, { recursive: true, force: true, maxRetries: 3 });
}
