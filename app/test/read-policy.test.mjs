import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readTextFile, textReadTool } from '../src/read-policy.mjs';
import { createPermissions } from '../src/project-runtime.mjs';
import { createTools } from '../src/tools.mjs';

async function files(t) {
  const root = await mkdtemp(join(tmpdir(), 'scenix-read-policy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'project');
  await mkdir(directory);
  const folder = await realpath(directory);
  await writeFile(join(root, 'outside.txt'), 'outside');
  await writeFile(join(folder, 'inside.txt'), 'inside');
  await symlink('../outside.txt', join(folder, 'link.txt'));
  return { root, folder };
}

test('default arbitrary reads require explicit disclosure even inside the project', async t => {
  const { folder } = await files(t);
  const prompts = [];
  const opts = { cwd: folder, projectFolder: folder, policy: 'ask', ask: summary => prompts.push(summary) };
  const publicText = await readTextFile({ ...opts, requested: 'inside.txt' });
  assert.equal(publicText, 'inside');
  assert.match(prompts[0], /发送给模型/);
  assert.equal(await readTextFile({ ...opts, requested: 'link.txt' }), 'outside');
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /outside\.txt/);
  await assert.rejects(readTextFile({ ...opts, requested: 'link.txt', ask: async () => { throw Error('denied'); } }));
  await assert.rejects(readTextFile({ ...opts, requested: 'inside.txt', policy: 'deny' }));
});

test('CSV sample switch does not grant a raw-file read, even through a differently named link', async t => {
  const { folder } = await files(t);
  const rows = ['sample-a', 'sample-b', 'sample-c', 'must-stay-local'];
  await writeFile(join(folder, 'data.csv'), `value\n${rows.join('\n')}\n`);
  await symlink('data.csv', join(folder, 'notes.txt'));
  let samples = false;
  const csv = { describe: async () => ({ columns: ['value'] }), sample: async () => rows.slice(0, 3).map(value => ({ value })) };
  const { tools } = createTools({ csv, sampleEnabled: () => samples });
  const describe = tools.find(tool => tool.name === 'csv_describe');
  const generic = textReadTool({ cwd: folder, policy: 'ask', ask: async () => { throw Error('not approved'); } });
  for (samples of [false, true]) {
    for (const path of ['data.csv', 'notes.txt']) await assert.rejects(generic.execute({ path }), /未授权/);
    const sent = JSON.stringify(await describe.execute({}));
    assert.equal(sent.includes('sample-a'), samples);
    assert.equal(sent.includes('sample-c'), samples);
    assert.doesNotMatch(sent, /must-stay-local/);
  }
});

test('project export trust cannot grant an out-of-project read or persist its approval', async t => {
  const { root } = await files(t);
  const path = join(root, 'permissions');
  await writeFile(path, 'allow-all');
  const events = [];
  const permissions = createPermissions({ path, publish: event => events.push(event) });
  const pending = permissions.request('read fixture', { onceOnly: true });
  const approval = events.find(event => event.type === 'approval').approval;
  assert.equal(approval.onceOnly, true);
  await assert.rejects(permissions.decide({ id: approval.id, choice: 'always' }));
  await permissions.decide({ id: approval.id, choice: 'once' });
  await pending;
  assert.equal(await permissions.trusted(), true);
});
