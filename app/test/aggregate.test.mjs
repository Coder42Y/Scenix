import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runCsv } from '../src/csv-runtime.mjs';

async function setup(t, rows) {
  const directory = await mkdtemp(join(tmpdir(), 'scenix-aggregate-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, 'data.csv');
  await writeFile(source, rows.join('\n') + '\n');
  const database = join(directory, 'data.duckdb');
  await runCsv({ operation: 'import', database, source });
  return query => runCsv({ operation: 'aggregate', database, query, selected: null, includeOptions: true });
}

test('UTF-8 JSON preserves Unicode paths, labels and queries across the Python pipe', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'Scenix 中文 测试-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, '订单 明细.csv');
  const database = join(directory, '数据.duckdb');
  await writeFile(source, '地区,金额\n华北,12\n华东,8\n华北,3\n');
  const { profile } = await runCsv({ operation: 'import', database, source });
  assert.deepEqual(profile.columns.map(c => c.name), ['地区', '金额']);
  const { rows } = await runCsv({
    operation: 'aggregate', database, query: { dimension: '地区', metric: '金额' }, selected: null, includeOptions: false,
  });
  assert.deepEqual(Object.fromEntries(rows.map(row => [row.label, row.value])), { 华北: 15, 华东: 8 });
});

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

test('a date dimension can be bucketed by granularity', async t => {
  const aggregate = await setup(t, [
    'day,stamp,amount,kind',
    '2024-01-03,2024-01-03 08:00:00,1,a',
    '2024-01-20,2024-01-20 09:30:00,2,a',
    '2024-02-10,2024-02-10 10:00:00,4,b',
    '2024-04-01,2024-04-01 11:00:00,8,b',
    '2025-01-05,2025-01-05 12:00:00,16,a',
  ]);
  const labels = result => result.rows.map(row => [row.label, row.value]);

  assert.deepEqual(labels(await aggregate({ dimension: 'day', metric: 'amount', granularity: 'month' })), [
    ['2024-01', 3], ['2024-02', 4], ['2024-04', 8], ['2025-01', 16],
  ]);
  assert.deepEqual(labels(await aggregate({ dimension: 'day', metric: 'amount', granularity: 'quarter' })), [
    ['2024-Q1', 7], ['2024-Q2', 8], ['2025-Q1', 16],
  ]);
  assert.deepEqual(labels(await aggregate({ dimension: 'stamp', metric: 'amount', granularity: 'year' })), [
    ['2024', 15], ['2025', 16],
  ]);
  // 2024-01-03 和 2024-01-20 分属不同的周，标签是该周周一的日期。
  assert.deepEqual(labels(await aggregate({ dimension: 'day', granularity: 'week' })).slice(0, 2), [
    ['2024-01-01', 1], ['2024-01-15', 1],
  ]);

  const total = await aggregate({ dimension: 'day', metric: 'amount', granularity: 'month' });
  assert.equal(total.total, 4);
});

test('an Excel workbook imports its first sheet as typed columns', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'scenix-xlsx-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = fileURLToPath(new URL('./fixtures/sales.xlsx', import.meta.url));
  const database = join(directory, 'data.duckdb');
  const { profile } = await runCsv({ operation: 'import', database, source });

  assert.equal(profile.sheet, '销量');
  assert.equal(profile.rowCount, 4);
  const types = Object.fromEntries(profile.columns.map(column => [column.name, column.type]));
  assert.equal(types['日期'], 'DATE');
  assert.equal(types['地区'], 'VARCHAR');
  assert.equal(types['已付款'], 'BOOLEAN');
  assert.match(types['金额'], /DOUBLE|DECIMAL|BIGINT/);

  const monthly = await runCsv({
    operation: 'aggregate', database, selected: null, includeOptions: false,
    query: { dimension: '日期', metric: '金额', granularity: 'month' },
  });
  assert.deepEqual(monthly.rows, [{ label: '2024-01', value: 350.5 }, { label: '2024-02', value: 80 }]);

  // 华南的金额全为空，不计入 total，也不占 limit 配额。
  const byRegion = await runCsv({
    operation: 'aggregate', database, selected: null, includeOptions: false,
    query: { dimension: '地区', metric: '金额', limit: 2 },
  });
  assert.equal(byRegion.total, 2);
  assert.deepEqual(byRegion.rows, [{ label: '华东', value: 180 }, { label: '华北', value: 250.5 }]);
});

async function importCsv(t, rows) {
  const directory = await mkdtemp(join(tmpdir(), 'scenix-clean-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, 'data.csv');
  await writeFile(source, rows.join('\n') + '\n');
  const database = join(directory, 'data.duckdb');
  const { profile } = await runCsv({ operation: 'import', database, source });
  const aggregate = query => runCsv({ operation: 'aggregate', database, query, selected: null, includeOptions: false });
  return { profile, aggregate, type: name => profile.columns.find(column => column.name === name)?.type };
}

test('a text column of formatted numbers is cleaned so it can be summed', async t => {
  const { profile, type, aggregate } = await importCsv(t, [
    'day,amount,note',
    '"周一","¥1,234.50",a',
    '"周一","$100",b',
    '"周二","2,000",c',
    '"周二","  ",d',
    '"周三","N/A",e',
    '"周三","￥ 50",f',
  ]);
  assert.equal(type('amount'), 'DOUBLE');
  assert.deepEqual(profile.cleaned, ['amount']);
  const result = await aggregate({ dimension: 'day', metric: 'amount' });
  assert.deepEqual(result.rows, [
    { label: '周一', value: 1334.5 }, { label: '周三', value: 50 }, { label: '周二', value: 2000 },
  ]);
});

test('a column with anything unparseable, or an ambiguous format, is left alone', async t => {
  const mixed = await importCsv(t, ['id,amount', '1,¥100', '2,¥200', '3,abc']);
  assert.equal(mixed.type('amount'), 'VARCHAR');
  assert.equal(mixed.profile.cleaned, undefined);

  const european = await importCsv(t, ['id,amount', '1,"1.234,56"', '2,"2.000,00"']);
  assert.equal(european.type('amount'), 'VARCHAR');
  await assert.rejects(
    european.aggregate({ dimension: 'id', metric: 'amount' }),
    /需要是数值才能求和.*如实告诉用户/s,
  );

  const codes = await importCsv(t, ['id,code', '1,007', '2,010', '3,123']);
  assert.equal(codes.profile.cleaned, undefined);
});

test('the average of a metric can be requested instead of the sum', async t => {
  const { aggregate } = await importCsv(t, ['kind,price', 'a,10', 'a,20', 'b,5']);
  assert.deepEqual((await aggregate({ dimension: 'kind', metric: 'price', aggregation: 'avg' })).rows, [
    { label: 'a', value: 15 }, { label: 'b', value: 5 },
  ]);
  assert.deepEqual((await aggregate({ dimension: 'kind', metric: 'price' })).rows, [
    { label: 'a', value: 30 }, { label: 'b', value: 5 },
  ]);
  await assert.rejects(aggregate({ dimension: 'kind', aggregation: 'avg' }), /需要指定数值列/);
});

test('a header-only first sheet is skipped in favour of the next sheet with data', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'scenix-sheets-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, 'book.xlsx');
  const builder = join(directory, 'build.py');
  await writeFile(builder, [
    'import sys',
    'from openpyxl import Workbook',
    'book = Workbook()',
    'empty = book.active',
    'empty.title = "空表"',
    'empty.append(["只有表头"])',
    'data = book.create_sheet("数据")',
    'data.append(["地区", "金额"])',
    'data.append(["华东", 1])',
    'data.append(["华北", 2])',
    'book.save(sys.argv[1])',
  ].join('\n'));
  await new Promise((resolve, reject) => {
    execFile('uv', ['run', '--no-project', '--with', 'openpyxl==3.1.5', 'python', builder, source], { timeout: 60000 }, error => (
      error ? reject(error) : resolve()
    ));
  });

  const { profile } = await runCsv({ operation: 'import', database: join(directory, 'data.duckdb'), source });
  assert.equal(profile.sheet, '数据');
  assert.equal(profile.rowCount, 2);
});

test('a limit below one is rejected instead of falling back to the default', async t => {
  const aggregate = await setup(t, ['kind,amount', 'a,1', 'b,2']);
  await assert.rejects(aggregate({ dimension: 'kind', limit: 0 }), /至少为 1/);
  await assert.rejects(aggregate({ dimension: 'kind', limit: -3 }), /至少为 1/);
  assert.equal((await aggregate({ dimension: 'kind', limit: 1 })).rows.length, 1);
});

test('granularity only applies to date columns', async t => {
  const aggregate = await setup(t, ['day,kind,amount', '2024-01-03,a,1', '2024-02-03,b,2']);
  await assert.rejects(aggregate({ dimension: 'kind', granularity: 'month' }), /不是日期列/);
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
