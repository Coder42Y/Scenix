import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const launcher = fileURLToPath(new URL('./launch-unlinked-subscription.py', import.meta.url));

async function profile(t) {
  const root = await mkdtemp(join(tmpdir(), 'scenix-subscription-check-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('unlinked Linux subscription launcher blocks outbound TCP and UDP after exec and drops inherited account settings',
  { skip: process.platform !== 'linux' }, async t => {
    const root = await profile(t);
    const probe = `
import errno, os, socket
from pathlib import Path
assert os.environ['SCENIX_PROVIDER'] == 'openai-codex'
assert os.environ['SCENIX_MODEL'] == 'gpt-5.6-luna'
assert 'OPENAI_API_KEY' not in os.environ and 'HTTPS_PROXY' not in os.environ
for name in ('HOME', 'PI_CODING_AGENT_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR'):
    p = Path(os.environ[name]); assert p.is_dir() and not any(p.iterdir())
    if name == 'HOME': assert p.stat().st_mode & 0o777 == 0o700
with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
    listener.bind(('127.0.0.1', 0)); listener.listen()
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as client:
        assert client.connect_ex(listener.getsockname()) == errno.EACCES
with socket.socket(socket.AF_INET6, socket.SOCK_STREAM) as client:
    assert client.connect_ex(('::1', 1)) == errno.EACCES
for family in (socket.AF_INET, socket.AF_INET6):
    try: socket.socket(family, socket.SOCK_DGRAM)
    except OSError as error: assert error.errno == errno.EPERM, error
    else: raise AssertionError('datagram socket allowed')
a, b = socket.socketpair(socket.AF_UNIX); a.send(b'local'); assert b.recv(5) == b'local'
print('local only; clean profile')
`;
    const { stdout } = await exec('/usr/bin/python3', ['-I', launcher, '-c', probe], {
      env: { SCENIX_SUBSCRIPTION_PROFILE: root, SCENIX_SUBSCRIPTION_ELECTRON: '/usr/bin/python3',
        HOME: '/must-not-read', PI_CODING_AGENT_DIR: '/must-not-read', OPENAI_API_KEY: 'synthetic',
        HTTPS_PROXY: 'http://127.0.0.1:1', SCENIX_MODEL: 'fixture', SCENIX_PROVIDER: 'fixture' },
    });
    assert.match(stdout, /local only; clean profile/);
  });

test('unlinked subscription launcher refuses an existing populated profile before exec',
  { skip: process.platform !== 'linux' }, async t => {
    const root = await profile(t);
    await mkdir(join(root, 'home'));
    await assert.rejects(exec('/usr/bin/python3', ['-I', launcher, '-c', 'print("unexpected launch")'], {
      env: { SCENIX_SUBSCRIPTION_PROFILE: root, SCENIX_SUBSCRIPTION_ELECTRON: '/usr/bin/python3' },
    }), error => error.code === 2 && /fresh empty profile/.test(error.stderr) && !error.stdout.includes('unexpected launch'));
  });
