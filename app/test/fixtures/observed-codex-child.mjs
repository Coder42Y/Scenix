import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

async function until(check) {
  const signal = AbortSignal.timeout(3000);
  while (!await check()) await wait(10, undefined, { signal });
}

export async function observedCodexChild(profile) {
  const launcher = join(profile, 'launcher');
  const gate = join(profile, 'exit-gate');
  const term = join(profile, 'term-seen');
  const script = `#!${process.execPath}
const { readFileSync, writeFileSync } = require('node:fs');
if (process.argv[2] === 'scenix-readiness') {
  console.log(JSON.stringify({ version: '0.177.4', auth: 'chatgpt', profileId: 'qa-codex' }));
  process.exit(0);
}
// Observe the durable exit gate instead of relying on a filesystem event.
const gate = setInterval(() => {
  try {
    if (readFileSync(${JSON.stringify(gate)}, 'utf8') === 'exit') clearInterval(gate);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    clearInterval(gate); // The test removed its fixture during cleanup.
  }
}, 10);
process.on('SIGTERM', () => writeFileSync(${JSON.stringify(term)}, 'TERM'));
process.stdin.resume();
console.log(JSON.stringify({type:'item.completed', item:{type:'agent_message', text:String(process.pid)}}));
`;
  await writeFile(gate, '', { flag: 'wx' });
  await writeFile(launcher, script, { mode: 0o700, flag: 'wx' });

  let pid;
  function alive() {
    assert.ok(pid, 'synthetic child did not report readiness');
    try { process.kill(pid, 0); return true; } // Signal 0 only probes existence.
    catch (error) { if (error.code === 'ESRCH') return false; throw error; }
  }
  return {
    launcher, script,
    identify(text) {
      assert.match(text, /^[1-9]\d*$/);
      pid = Number(text);
      assert.ok(Number.isSafeInteger(pid));
    },
    alive,
    requireAlive(atRevocation) {
      assert.equal(atRevocation, true, 'approval was not revoked while the child was alive');
      assert.equal(alive(), true, 'child exited before the late decision was rejected');
    },
    waitForTerm: () => until(async () => {
      try { return (await readFile(term, 'utf8')) === 'TERM'; }
      catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    }),
    release: () => writeFile(gate, 'exit'),
    waitForExit: () => until(() => !alive()),
  };
}
