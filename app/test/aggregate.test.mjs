import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../runtime/csv.py', import.meta.url));

function runCsv(request) {
  return new Promise((resolve, reject) => {
    const child = execFile('uv', ['run', '--script', script], { timeout: 45000 }, (error, output, stderr) => {
      if (error) return reject(new Error(stderr.trim() || error.message));
      resolve(JSON.parse(output));
    });
    child.stdin.end(JSON.stringify(request));
  });
}

async function setup(t, rows) {
  const directory = await mkdtemp(join(tmpdir(), 'scenix-aggregate-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, 'data.csv');
  await writeFile(source, rows.join('\n') + '\n');
  const database = join(directory, 'data.duckdb');
  await runCsv({ operation: 'import', database, source });
  return query => runCsv({ operation: 'aggregate', database, query, selected: null, includeOptions: true });
}

test('value sort returns the top groups and reports the total', async t => {
  const rows = ['city,amount'];
  for (let index = 1; index <= 30; index++) rows.push(`c${String(index).padStart(2, '0')},${index}`);
  const aggregate = await setup(t, rows);

  const top = await aggregate({ dimension: 'city', metric: 'amount', sort: 'value' });
  assert.equal(top.total, 30);
  assert.equal(top.rows.length, 20);
  assert.deepEqual(top.rows[0], { label: 'c30', value: 30 });

  const few = await aggregate({ dimension: 'city', metric: 'amount', sort: 'value', limit: 3 });
  assert.deepEqual(few.rows.map(row => row.label), ['c30', 'c29', 'c28']);

  const byName = await aggregate({ dimension: 'city', metric: 'amount' });
  assert.equal(byName.rows.length, 30);
  assert.equal(byName.rows[0].label, 'c01');
});

test('groups beyond the display cap are counted but not returned', async t => {
  const rows = ['id,kind'];
  for (let index = 0; index < 150; index++) rows.push(`${index},k`);
  const aggregate = await setup(t, rows);
  const result = await aggregate({ dimension: 'id' });
  assert.equal(result.rows.length, 100);
  assert.equal(result.total, 150);
});

test('a filter column must differ from the dimension and have few values', async t => {
  const rows = ['id,kind'];
  for (let index = 0; index < 80; index++) rows.push(`${index},${index % 2 ? 'a' : 'b'}`);
  const aggregate = await setup(t, rows);

  await assert.rejects(aggregate({ dimension: 'kind', filterColumn: 'kind' }), /不能和分组列相同/);
  await assert.rejects(aggregate({ dimension: 'kind', filterColumn: 'id' }), /超过 50 个/);
  const fine = await aggregate({ dimension: 'id', filterColumn: 'kind' });
  assert.deepEqual(fine.options, ['a', 'b']);
});
