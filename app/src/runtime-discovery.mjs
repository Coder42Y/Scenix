import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { probeHandoffLauncher } from './runtimes/codex-handoff.mjs';
import { cliCommand } from './runtimes/process.mjs';

const candidates = [
  { id: 'claude-code', label: 'Claude Code', command: 'claude', auth: ['auth', 'status', '--json'] },
  { id: 'codex', label: 'Codex', command: 'codex', auth: ['login', 'status'] },
  { id: 'agy', label: 'AGY', command: 'agy' },
  { id: 'pi', label: 'Pi', command: 'pi' },
];

function probe(executable, args, cwd, env) {
  const command = cliCommand(executable, args);
  return new Promise(resolve => execFile(command.program, command.args, {
    cwd, env, timeout: 3500, maxBuffer: 32 * 1024, windowsHide: true,
  }, (error, stdout, stderr) => resolve({ error, stdout, stderr })))
    // A malformed executable can cause a synchronous spawn failure.
    .catch(error => ({ error, stdout: '', stderr: '' }));
}

async function isExecutable(path) {
  try {
    if (!(await stat(path)).isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

const npmEntries = {
  claude: 'node_modules/@anthropic-ai/claude-code/cli.js',
  codex: 'node_modules/@openai/codex/bin/codex.js',
};

async function locate(command, directories) {
  for (const directory of directories) {
    const path = join(directory, process.platform === 'win32' ? command + '.exe' : command);
    if (await isExecutable(path)) return { executable: path };
    if (process.platform !== 'win32' || !await isExecutable(join(directory, command + '.cmd'))) continue;
    // A batch file is only an installation marker. Recognize fixed npm
    // layouts, not arbitrary shim contents or a node.exe in the project cwd.
    const entry = npmEntries[command];
    if (entry && await isExecutable(join(directory, entry))) {
      for (const bin of new Set([directory, ...directories])) {
        const program = join(bin, 'node.exe');
        if (await isExecutable(program)) return { executable: { program, script: join(directory, entry) } };
      }
    }
    return { unsupported: true };
  }
}

function authStatus(id, { error, stdout, stderr }) {
  if (id === 'claude-code') {
    try {
      const { loggedIn } = JSON.parse(stdout);
      if (loggedIn === true && !error) return 'ready';
      if (loggedIn === false) return 'signed-out';
    } catch {
      // Older versions and malformed responses are not affirmative evidence.
    }
  } else {
    const message = `${stdout}\n${stderr}`;
    if (!error && /^Logged in using (?:ChatGPT|an API key)\b/m.test(message)) return 'ready';
    if (/^Not logged in\s*$/mi.test(message)) return 'signed-out';
  }
  return 'unverified';
}

export async function discoverRuntimes({ directories, cwd = homedir(), codexAllowed = true, isolatedCodex } = {}) {
  const home = homedir();
  const extraPaths = process.platform === 'win32'
    ? [join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'npm')]
    : [join(home, '.npm-global/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
  const paths = [...new Set((directories ?? [
    ...(process.env.PATH ?? '').split(delimiter), join(home, '.local/bin'), ...extraPaths,
  ]).filter(isAbsolute))];
  const env = { ...process.env, PATH: paths.join(delimiter), NO_COLOR: '1' };
  const enabled = candidates.filter(({ id }) => id !== 'codex' || codexAllowed);
  return Promise.all(enabled.map(async ({ id, label, command, auth }) => {
    if (id === 'codex' && isolatedCodex) {
      const ready = await probeHandoffLauncher(isolatedCodex);
      if (!ready) return { id, label, status: 'unverified' };
      return { id, label, status: 'ready', version: ready.version, executable: isolatedCodex.executable,
        isolatedProfileId: ready.profileId, engines: [{ id: 'default', label: '跟随 CLI 默认', levels: ['default'] }] };
    }
    const located = await locate(command, paths);
    if (!located) return { id, label, status: 'missing' };
    // Do not execute binaries without a supported adapter, even for --version.
    if (!auth || located.unsupported) return { id, label, status: 'unsupported' };
    const { executable } = located;
    const versionCheck = await probe(executable, ['--version'], cwd, env);
    const version = versionCheck.error ? undefined : versionCheck.stdout.match(/(?:^|\s)v?(\d+\.\d+\.\d+)(?=\s|$|[-+])/)?.[1];
    if (!version) return { id, label, status: 'unverified' };
    const status = authStatus(id, await probe(executable, auth, cwd, env));
    if (status !== 'ready') return { id, label, version, status };
    const levels = ['default'];
    // Claude advertises supported effort values in its own help. CLI accounts
    // do not expose a stable model catalog here; do not reuse prototype IDs.
    if (id === 'claude-code') {
      const help = await probe(executable, ['--help'], cwd, env);
      const effort = help.error ? '' : help.stdout.split('\n').find(line => /^\s*--effort\b/.test(line)) ?? '';
      levels.push(...['low', 'medium', 'high', 'xhigh'].filter(level => new RegExp(`\\b${level}\\b`).test(effort)));
    }
    return { id, label, version, status, executable, envPath: env.PATH,
      engines: [{ id: 'default', label: '跟随 CLI 默认', levels }] };
  }));
}

export function requireAppFrame(event, webContents, pageUrl) {
  if (event.sender !== webContents || !event.senderFrame ||
      event.senderFrame !== webContents.mainFrame || event.senderFrame.url !== pageUrl) {
    throw new Error('此操作只能从 Scenix 主界面调用。');
  }
}

export function createRuntimeDiscoveryHandler({ webContents, pageUrl, discover = discoverRuntimes }) {
  let pending;
  return async event => {
    requireAppFrame(event, webContents, pageUrl);
    pending ??= Promise.resolve().then(() => discover()).then(
      results => results.map(({ id, label, version, status, engines }) => ({ id, label, version, status, ...(engines && { engines }) })),
    ).finally(() => { pending = undefined; });
    try {
      return await pending;
    } catch {
      throw new Error('无法检测 Runtime，请重试。');
    }
  };
}
