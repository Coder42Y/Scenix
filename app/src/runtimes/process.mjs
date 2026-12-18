import { spawn } from 'node:child_process';

const stderrLimit = 2000;
const killGraceMs = 3000;

export class TurnCancelled extends Error {
  constructor() {
    super('已取消。');
    this.name = 'TurnCancelled';
  }
}

// npm on Windows has a .cmd shim. Pass the resolved entry point directly to
// node.exe for both discovery and turns, never through a command interpreter.
export function cliCommand(executable, args) {
  return typeof executable === 'string'
    ? { program: executable, args }
    : { program: executable.program, args: [executable.script, ...args] };
}

// 起一个按行输出 JSON 事件的 CLI 进程。onEvent 收到每个事件；进程结束后 conclude 给出结果或抛出原因。
// interactive 为真时 stdin 保持打开，由 onEvent 的第二个参数 io 写入回答并在结束时关闭。
export function runJsonLines({ executable, args, cwd, env, stdin, interactive = false, notFound, onEvent, conclude }) {
  const command = cliCommand(executable, args);
  const child = spawn(command.program, command.args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  const io = { write: text => child.stdin.write(text), end: () => child.stdin.end() };
  let cancelled = false;
  let killTimer;

  const result = new Promise((resolve, reject) => {
    let stderr = '';
    let buffer = '';
    child.on('error', failure => reject(failure.code === 'ENOENT' ? new Error(notFound) : failure));
    child.stderr.on('data', chunk => {
      stderr = (stderr + chunk).slice(-stderrLimit);
    });
    child.stdout.on('data', chunk => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        try {
          onEvent(JSON.parse(line), io);
        } catch (failure) {
          if (!(failure instanceof SyntaxError)) reject(failure);
        }
      }
    });
    child.on('close', code => {
      clearTimeout(killTimer);
      if (cancelled) return reject(new TurnCancelled());
      try {
        resolve(conclude({ code, stderr: stderr.trim() }));
      } catch (failure) {
        reject(failure);
      }
    });
  });

  child.stdin.on('error', () => {});
  if (interactive) child.stdin.write(stdin);
  else child.stdin.end(stdin);

  return {
    result,
    cancel() {
      cancelled = true;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), killGraceMs);
    },
  };
}
