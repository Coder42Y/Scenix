import { constants } from 'node:fs';
import { copyFile, link, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after } from 'node:test';

export function testExecutable(script) {
  return process.platform === 'win32' ? { program: process.execPath, script } : script;
}

// Keep a single private copy of node.exe per test worker. Hard-linking that
// copy avoids unpacking a ~100 MB interpreter on every discovery scan.
let nodeCopy;
export async function installFixtureNode(path) {
  nodeCopy ??= (async () => {
    const dir = await mkdtemp(join(tmpdir(), 'scenix-fixture-node-'));
    const node = join(dir, 'node.exe');
    await copyFile(process.execPath, node);
    return node;
  })();
  const node = await nodeCopy;
  try {
    await link(node, path).catch(error => {
      if (error.code !== 'EEXIST') return copyFile(node, path, constants.COPYFILE_EXCL);
    });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}
after(async () => {
  if (nodeCopy) await rm(dirname(await nodeCopy), { recursive: true, force: true });
});

// Keep the fixture directory isolated from the user's PATH and installed CLIs.
export async function writeRuntimeCli(directory, name, script) {
  let entry = join(directory, name);
  if (process.platform === 'win32') {
    const target = {
      claude: 'node_modules/@anthropic-ai/claude-code/cli.js',
      codex: 'node_modules/@openai/codex/bin/codex.js',
    }[name];
    const shim = join(directory, name + '.cmd');
    // An accidental cmd.exe invocation must fail instead of running the fixture.
    await writeFile(shim, '@exit /b 99\r\n');
    if (!target) return shim;
    entry = join(directory, target);
    await mkdir(dirname(entry), { recursive: true });
    await installFixtureNode(join(directory, 'node.exe'));
  }
  await writeFile(entry, script, { mode: 0o700 });
  return entry;
}
