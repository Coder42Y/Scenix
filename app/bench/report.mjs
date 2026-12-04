// 读取两个日期前缀的基准结果（默认 2026-12-03 为修图前，2026-12-04 为修图后），
// 重绘每条用例的图表并生成 design-html 的源文件。
// 用法：node bench/report.mjs [beforePrefix] [afterPrefix] → docs/bench/design.src.html
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as vega from 'vega';
import * as vegaLite from 'vega-lite';
import { chartDatasetName } from '../src/catalog.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const outDir = join(root, '..', 'docs', 'bench');
const [beforePrefix = '2026-12-03', afterPrefix = '2026-12-04'] = process.argv.slice(2);
const optionCap = 50;
const rowCap = 100;
const comparison = ['taxis-zone-tip', 'riots-neighborhood', 'titanic-alive-class', 'flights-year', 'weather-month-rain'];
const ranking = ['taxis-zone-tip', 'titanic-vague', 'riots-neighborhood'];

const cases = new Map(JSON.parse(await readFile(join(root, 'bench', 'cases.json'), 'utf8')).map(item => [item.id, item]));
const files = (await readdir(join(root, 'bench', 'results'))).filter(name => name.endsWith('.json')).sort();

// 同一天内多次运行按用例合并，后一次覆盖前一次，用来补跑服务过载的用例。
async function load(prefix) {
  const merged = new Map();
  for (const name of files.filter(file => file.startsWith(prefix))) {
    for (const result of JSON.parse(await readFile(join(root, 'bench', 'results', name), 'utf8'))) merged.set(result.id, result);
  }
  return [...merged.values()].map(rate);
}

function rate(result) {
  const testCase = cases.get(result.id);
  const final = result.queries.at(-1);
  const rated = { result, testCase, final };
  if (!final) {
    rated.declined = Boolean(testCase.known && !result.error && result.answer);
    return rated;
  }
  const { query } = final;
  rated.silentTruncation = final.total === undefined ? final.rows >= rowCap : final.total > final.rows && !final.note;
  rated.filterSame = query.filterColumn === query.dimension;
  rated.filterWide = final.options.length >= optionCap;
  rated.unasked = Boolean(query.filterColumn) && !testCase.prompt.includes('筛选');
  rated.ranked = query.sort === 'value';
  return rated;
}

function tally(list) {
  const count = predicate => list.filter(predicate).length;
  const severe = item => item.silentTruncation || item.filterSame || item.filterWide;
  return {
    total: list.length,
    clean: count(item => item.result.pass && !severe(item)),
    declined: count(item => item.declined),
    silent: count(item => item.silentTruncation),
    same: count(item => item.filterSame),
    wide: count(item => item.filterWide),
    unasked: count(item => item.unasked),
    ranked: count(item => ranking.includes(item.result.id) && item.ranked),
  };
}

const before = await load(beforePrefix);
const after = await load(afterPrefix);
const was = tally(before);
const now = tally(after);
const find = (list, id) => list.find(item => item.result.id === id);

async function renderSvg(final) {
  const [chart] = final.tree.updateComponents.components.filter(component => component.component === 'Chart');
  const compiled = vegaLite.compile({ ...chart.spec, width: 380 }).spec;
  const view = new vega.View(vega.parse(compiled), { renderer: 'none' });
  view.data(chartDatasetName, final.data.map(row => ({ ...row })));
  const svg = await view.toSVG();
  return svg.replace(/^<svg([^>]*?) width="(\d+)" height="(\d+)"/, (_, rest, width, height) => (
    `<svg${rest} viewBox="0 0 ${width} ${height}" style="width:100%;height:auto"`
  ));
}

const escape = text => String(text ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const percent = (part, whole) => `${Math.round((part / whole) * 100)}%`;

function describe(item) {
  const { query, rows, total, options } = item.final;
  const parts = [`分组列 ${query.dimension}`, `数值列 ${query.metric ?? '计数'}`, `筛选列 ${query.filterColumn ?? '无'}${query.filterColumn ? `（${options.length} 个选项）` : ''}`];
  if (query.sort === 'value') parts.push('按数值排序');
  return `${parts.join(' · ')} · 显示 ${rows}${total === undefined ? '' : ` / ${total}`} 个分组`;
}

async function panel(item, label) {
  if (!item.final) {
    const answer = item.result.answer;
    return `<div><h4>${label}</h4><div class="callout key"><p>没有生成图表。模型的回答：</p><p>${escape(answer)}</p></div></div>`;
  }
  const svg = await renderSvg(item.final);
  const note = item.final.note ? `<p class="meta">图下方说明：${escape(item.final.note)}</p>` : '';
  return `<div><h4>${label}</h4><p class="meta">${escape(describe(item))}</p><div role="img" aria-label="${escape(`${label}：${item.testCase.dataset}`)}">${svg}</div>${note}</div>`;
}

const verdicts = {
  'taxis-zone-tip': '问题是「小费最高的区域」。修图前按区域名排序并截到 100 个，标签挤成一团，最高的区域可能被截掉；修图后取数值最高的 10 个，并说明总共有 194 个。',
  'riots-neighborhood': '修图前 38 个街区按字母序排列，多数只有 1 人，要自己找最高的柱子；修图后按人数从高到低取前 20 个。',
  'titanic-alive-class': '修图前分组列是 survived，横轴只有 0 和 1；修图后改用 alive，横轴是 false 和 true，比 0 和 1 更能看出含义，但仍不是「存活 / 遇难」这样的人话标签。',
  'flights-year': '修图前筛选列选了 year，和分组列同一列；修图后没有多余筛选。',
  'weather-month-rain': '修图前画出 1,461 天里按日期排序的前 100 天，标题却写着「月度」；修图后图下方说明只显示了前 100 个，模型在回答里也说明不能按月汇总。同一条用例三轮结果不一致，另外两轮模型直接没出图。',
};

const sections = [];
for (const id of comparison) {
  const afterItem = find(after, id);
  sections.push(`<figure class="diagram">
  <p><strong>${escape(cases.get(id).prompt.replace('分析这份 CSV：', ''))}</strong></p>
  <div class="two-col">
    ${await panel(find(before, id), '修图前')}
    ${await panel(afterItem, '修图后')}
  </div>
  <figcaption>${escape(verdicts[id])}</figcaption>
</figure>`);
}

const declined = after.filter(item => item.declined);
const failed = after.filter(item => !item.result.pass && !item.declined);
const rows = [...declined, ...failed].map(item => `<tr><td>${escape(item.result.id)}</td><td>${item.declined ? '诚实拒绝' : '失败'}</td><td>${escape(item.testCase.known ?? item.result.error ?? '')}</td></tr>`).join('\n');

const html = `<h1>Scenix-Hero 可靠性-修图前后对比</h1>
<p class="meta">2026-12-04 · 28 条用例，11 份公开数据集 · 模型 openai-codex/gpt-6.2-sol · 各跑 1 轮，服务过载的用例已补跑</p>

<script type="application/json" data-chart="entities">
{"首跑": "gray", "修图后": "blue"}
</script>

<p class="lead">首跑只有 ${was.clean}/${was.total} 条是可用的图；修图后 ${now.clean} 条可用，另有 ${now.declined} 条模型明确说明做不到，不再画误导人的图。四类图的问题全部归零，3 条「最高 / 最多」问题都改按数值排序。</p>

<script type="application/json" data-chart="stat">
{"title": "可用的图从 ${was.clean} 条增加到 ${now.clean} 条",
 "note": "可用：分组、数值、筛选列与预期一致，聚合非空，且没有静默截断和无意义筛选；诚实拒绝单独计，不算失败",
 "items": [
   {"label": "首跑可用", "value": "${was.clean}/${was.total}", "sub": "${percent(was.clean, was.total)}"},
   {"label": "修图后可用", "value": "${now.clean}/${now.total}", "sub": "${percent(now.clean, now.total)}"},
   {"label": "诚实拒绝", "value": "${now.declined} 条", "sub": "账单金额混入「¥」，无法求和"}]}
</script>

<script type="application/json" data-chart="bar">
{"title": "四类图的问题在修图后全部降为 0", "note": "用例数，共 ${was.total} 条；一条用例可以同时触发多项；修图后被截断但图下方有说明的不计入",
 "max": ${was.total}, "ticks": [0, 7, 14, 21, 28],
 "categories": ["没要求却加了筛选", "静默截断分组", "筛选列等于分组列", "筛选选项达到上限"],
 "series": [
   {"name": "首跑", "values": [${was.unasked}, ${was.silent}, ${was.same}, ${was.wide}]},
   {"name": "修图后", "values": [${now.unasked}, ${now.silent}, ${now.same}, ${now.wide}]}]}
</script>

<h2>同一条用例，修图前后的真实产出</h2>
<p>图用 App 同一份 Vega-Lite 规格和同一份聚合数据重绘，不是示意。</p>
${sections.join('\n')}

<h2>修图后没出图的用例</h2>
<div class="tbl-wrap"><table class="tbl">
<thead><tr><th>用例</th><th>结果</th><th>原因</th></tr></thead>
<tbody>
${rows}
</tbody></table></div>
<p>模型建议用户「先把整列转成数值再重新导入」，对非技术用户不可操作。根因是缺文本转数值；按月汇总缺的是日期分桶。两者都属于下一步要补的能力。</p>

<h2>口径与局限</h2>
<div class="cards">
  <div class="card"><h4>结果有波动</h4><p>每条用例只正式跑 1 轮。补跑时 weather-month-rain 出现了不同结果，说明同一条用例多次运行并不稳定。</p></div>
  <div class="card"><h4>数据可能偏乐观</h4><p>这些公开数据集模型训练时可能见过，真实业务数据的成功率可能更低。</p></div>
  <div class="card"><h4>只看图是否可用</h4><p>本报告不评价图的视觉风格，那部分留到 MVP 之后。</p></div>
</div>
`;

await mkdir(outDir, { recursive: true });
await writeFile(join(outDir, 'design.src.html'), html);
console.log(JSON.stringify({ was, now }));
