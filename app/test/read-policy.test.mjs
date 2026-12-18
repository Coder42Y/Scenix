import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readTextFile, registeredRootIdentity, textReadTool } from '../src/read-policy.mjs';
import { createPermissions } from '../src/project-runtime.mjs';
import { createTools } from '../src/tools.mjs';

// Directory junctions work on NTFS without Developer Mode or administrator privileges.
const windows = process.platform === 'win32';
const linkedFile = windows ? join('junction', 'outside.txt') : 'link.txt';

async function files(t) {
  const root = await mkdtemp(join(tmpdir(), 'scenix-read-policy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'project');
  await mkdir(directory);
  const folder = await realpath(directory);
  await writeFile(join(root, 'outside.txt'), 'outside');
  await writeFile(join(folder, 'inside.txt'), 'inside');
  if (windows) {
    const outside = join(root, 'outside');
    await mkdir(outside);
    await writeFile(join(outside, 'outside.txt'), 'outside');
    await symlink(outside, join(folder, 'junction'), 'junction');
  } else {
    await symlink('../outside.txt', join(folder, 'link.txt'));
  }
  const folderIdentity = await registeredRootIdentity(folder);
  assert.ok(folderIdentity, 'test filesystem must supply a directory identity');
  return { root, folder, folderIdentity };
}

test('default arbitrary reads require explicit disclosure even inside the project', async t => {
  const { folder } = await files(t);
  const prompts = [];
  const opts = { cwd: folder, projectFolder: folder, policy: 'ask', ask: summary => prompts.push(summary) };
  const publicText = await readTextFile({ ...opts, requested: 'inside.txt' });
  assert.equal(publicText, 'inside');
  assert.match(prompts[0], /发送给模型/);
  assert.equal(await readTextFile({ ...opts, requested: linkedFile }), 'outside');
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /outside\.txt/);
  await assert.rejects(readTextFile({ ...opts, requested: linkedFile, ask: async () => { throw Error('denied'); } }));
  await assert.rejects(readTextFile({ ...opts, requested: 'inside.txt', policy: 'deny' }));
});

test('allow reads within the registered root, independent of the working directory', async t => {
  const { root, folder, folderIdentity } = await files(t);
  const tool = textReadTool({ cwd: root, projectFolder: folder, folderIdentity, policy: 'allow' });
  for (const path of ['project/inside.txt', join(folder, 'inside.txt')]) {
    assert.deepEqual(await tool.execute({ path }), { text: 'inside' });
  }
});

test('allow still requires individual approval outside its registered root', async t => {
  const { root, folder, folderIdentity } = await files(t);
  const sibling = await realpath(root).then(path => join(path, 'project-other'));
  await mkdir(sibling);
  await writeFile(join(sibling, 'note.txt'), 'other-project');
  const opts = { cwd: folder, projectFolder: folder, folderIdentity, policy: 'allow' };
  for (const requested of [linkedFile, join(sibling, 'note.txt')]) {
    await assert.rejects(readTextFile({ ...opts, requested }), /未授权/);
  }
  let prompts = 0;
  const read = () => readTextFile({ ...opts, requested: linkedFile, ask: () => {
    if (++prompts > 1) throw new Error('denied');
  } });
  assert.equal(await read(), 'outside');
  await assert.rejects(read(), /未授权/);
  assert.equal(prompts, 2);
  assert.equal(await readTextFile({ ...opts, projectFolder: sibling, folderIdentity: await registeredRootIdentity(sibling),
    requested: join(sibling, 'note.txt') }), 'other-project');
});

test('allow does not derive a root from cwd or accept an unconfirmed project binding', async t => {
  const { root, folder, folderIdentity } = await files(t);
  const alias = join(root, 'alias');
  await symlink(folder, alias, windows ? 'junction' : 'dir');
  for (const projectFolder of [undefined, 'project', join(root, 'missing'), join(folder, 'inside.txt'), alias]) {
    const opts = { cwd: folder, projectFolder, folderIdentity, policy: 'allow', requested: 'inside.txt' };
    await assert.rejects(readTextFile(opts), /未授权/);
    let asked = false;
    assert.equal(await readTextFile({ ...opts, ask: () => { asked = true; } }), 'inside');
    assert.equal(asked, true);
  }
});

test('legacy and replaced project folders do not inherit automatic approval', async t => {
  const { folder, folderIdentity } = await files(t);
  const options = { cwd: folder, projectFolder: folder, policy: 'allow', requested: 'inside.txt' };
  await assert.rejects(readTextFile(options), /未授权/);
  const recorded = JSON.stringify({ folderIdentity });
  assert.equal(await readTextFile({ ...options, ...JSON.parse(recorded) }), 'inside');

  await rename(folder, folder + '-original');
  await mkdir(folder);
  await writeFile(join(folder, 'inside.txt'), 'new-directory');
  const restored = { ...options, ...JSON.parse(recorded) };
  await assert.rejects(readTextFile(restored), /未授权/);
  let prompted = false;
  assert.equal(await readTextFile({ ...restored, ask: () => { prompted = true; } }), 'new-directory');
  assert.equal(prompted, true);
  await assert.rejects(readTextFile(restored), /未授权/);
});

test('one-time approval does not transfer to a different file at the same path', async t => {
  const { folder } = await files(t);
  await assert.rejects(readTextFile({ cwd: folder, policy: 'ask', requested: 'inside.txt', ask: async () => {
    await rename(join(folder, 'inside.txt'), join(folder, 'moved.txt'));
    await writeFile(join(folder, 'inside.txt'), 'replacement');
  } }), /未授权/);
});

test('project reads retain the UTF-8 and 16 KiB limits', async t => {
  const { folder, folderIdentity } = await files(t);
  const opts = { cwd: folder, projectFolder: folder, folderIdentity, policy: 'allow', requested: 'inside.txt' };
  const prefix = 'x'.repeat(16 * 1024);
  await writeFile(join(folder, 'inside.txt'), prefix + 'unshared');
  assert.equal(await readTextFile(opts), prefix + '\n[仅显示文件的前 16 KiB]');
  for (const data of [Buffer.from([0xff]), 'embedded\0nul']) {
    await writeFile(join(folder, 'inside.txt'), data);
    await assert.rejects(readTextFile(opts), /不是 UTF-8 文本/);
  }
});

test('CSV sample switch does not grant a raw-file read, even through a differently named link', async t => {
  const { folder } = await files(t);
  const rows = ['sample-a', 'sample-b', 'sample-c', 'must-stay-local'];
  await writeFile(join(folder, 'data.csv'), `value\n${rows.join('\n')}\n`);
  if (windows) await link(join(folder, 'data.csv'), join(folder, 'notes.txt'));
  else await symlink('data.csv', join(folder, 'notes.txt'));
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
  const { root, folder, folderIdentity } = await files(t);
  const path = join(root, 'permissions');
  await writeFile(path, 'allow-all');
  let eventReceived = Promise.withResolvers();
  const permissions = createPermissions({ path, publish(event) {
    if (event.type === 'approval' && event.approval) eventReceived.resolve(event.approval);
  } });
  const read = () => readTextFile({ cwd: folder, projectFolder: folder, folderIdentity, policy: 'allow', requested: join(root, 'outside.txt'),
    ask: summary => permissions.request(summary, { onceOnly: true }) });
  const pending = read();
  const approval = await Promise.race([eventReceived.promise, pending]);
  assert.equal(approval.onceOnly, true);
  await assert.rejects(permissions.decide({ id: approval.id, choice: 'always' }));
  await permissions.decide({ id: approval.id, choice: 'once' });
  assert.equal(await pending, 'outside');
  assert.equal(await permissions.trusted(), true);

  eventReceived = Promise.withResolvers();
  const next = read();
  assert.notEqual((await Promise.race([eventReceived.promise, next])).id, approval.id);
  const rejected = assert.rejects(next, /未授权/);
  permissions.close();
  await rejected;
});
