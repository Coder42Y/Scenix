// 读取最新一次基准结果，重绘每条用例的图表，生成 design-html 的源文件。
// 用法：node bench/report.mjs → docs/bench/design.src.html，再用 design-html 的 build.py 构建。
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as vega from 'vega';
import * as vegaLite from 'vega-lite';
import { chartDatasetName } from '../src/catalog.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const outDir = join(root, '..', 'docs', 'bench');
const optionCap = 50;
const rowCap = 100;
const gallery = ['tips-day-tip', 'taxis-zone-tip', 'weather-month-rain', 'titanic-alive-class', 'flights-year', 'riots-neighborhood'];

const latest = (await readdir(join(root, 'bench', 'results'))).filter(name => name.endsWith('.json')).sort().at(-1);
const results = JSON.parse(await readFile(join(root, 'bench', 'results', latest), 'utf8'));
const cases = new Map(JSON.parse(await readFile(join(root, 'bench', 'cases.json'), 'utf8')).map(item => [item.id, item]));

function flags(result) {
  const testCase = cases.get(result.id);
  const final = result.queries.at(-1);
  if (!final) return { final, none: true };
  const { query } = final;
  return {
    final,
    testCase,
    truncated: final.rows >= rowCap,
    filterSame: query.filterColumn === query.dimension,
    filterWide: final.options.length >= optionCap,
    unasked: Boolean(query.filterColumn) && !testCase.prompt.includes('筛选'),
  };
}

const rated = results.map(result => ({ result, ...flags(result) }));
for (const item of rated) {
  item.severe = Boolean(item.truncated || item.filterSame || item.filterWide);
  item.strict = item.result.pass && !item.severe;
}
const count = predicate => rated.filter(predicate).length;
const total = rated.length;
const loose = count(item => item.result.pass);
const strict = count(item => item.strict);
const truncated = count(item => item.truncated);
const same = count(item => item.filterSame);
const wide = count(item => item.filterWide);
const unasked = count(item => item.unasked);
const noFilterAsked = count(item => item.testCase && !item.testCase.prompt.includes('筛选'));

async function renderSvg(final) {
  const [chart] = final.tree.updateComponents.components.filter(component => component.component === 'Chart');
  const compiled = vegaLite.compile({ ...chart.spec, width: 440 }).spec;
  const view = new vega.View(vega.parse(compiled), { renderer: 'none' });
  view.data(chartDatasetName, final.data.map(row => ({ ...row })));
  const svg = await view.toSVG();
  return svg.replace(/^<svg([^>]*?) width="(\d+)" height="(\d+)"/, (_, rest, width, height) => (
    `<svg${rest} viewBox="0 0 ${width} ${height}" style="width:100%;height:auto"`
  ));
}

const escape = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const json = value => JSON.stringify(value).replaceAll('</script>', '<\\/script>');
const percent = (part, whole) => `${Math.round((part / whole) * 100)}%`;

const notes = {
  'tips-day-tip': '正常情况：4 根柱子，标签清楚，筛选列「time」只有 2 个选项。',
  'taxis-zone-tip': '问题是「小费最高的区域」：图按区域名排序并截到前 100 个，真正最高的区域可能被截掉；标签挤成一团。',
  'weather-month-rain': '问题是「按月看」：没有日期分桶，图是 1,461 天里按日期排序的前 100 天，标题却写着「月度」。',
  'titanic-alive-class': '分组列选了 survived，横轴只有 0 和 1，读者看不出哪个是存活；列 alive 本来有「yes / no」。',
  'flights-year': '筛选列选了 year，和分组列同一列，下拉框每个选项只对应一根柱子。',
  'riots-neighborhood': '问题是「最多」：38 个街区按字母序排列，多数只有 1 人，读者得自己在图里找最高的柱子；没有按人数排序。',
};

const figures = [];
for (const id of gallery) {
  const item = rated.find(entry => entry.result.id === id);
  const { query, rows, options } = item.final;
  const svg = await renderSvg(item.final);
  const label = `${item.testCase.dataset} 的图表：分组 ${query.dimension}，${rows} 个分组`;
  figures.push(`<figure class="diagram">
  <p><strong>${escape(item.testCase.prompt.replace('分析这份 CSV：', ''))}</strong></p>
  <p class="meta">${escape(item.testCase.dataset)} · 分组列 ${escape(query.dimension)} · 数值列 ${escape(query.metric ?? '计数')} · 筛选列 ${escape(query.filterColumn ?? '无')}（${options.length} 个选项）</p>
  <div role="img" aria-label="${escape(label)}">${svg}</div>
  <figcaption>${escape(notes[id])}</figcaption>
</figure>`);
}

const flagged = rated.filter(item => item.severe || item.testCase?.known || item.none);
const labelOf = item => [
  item.none ? '没有生成图表' : '',
  item.truncated ? `分组被截断在 ${rowCap} 个` : '',
  item.filterSame ? '筛选列等于分组列' : '',
  item.filterWide ? `筛选选项达到 ${optionCap} 个上限` : '',
].filter(Boolean).join('；');
const rows = flagged.map(item => `<tr><td>${escape(item.result.id)}</td><td>${escape(labelOf(item) || '图表正常')}</td><td>${escape(item.testCase?.known ?? '')}</td></tr>`).join('\n');

const html = `<h1>Scenix-Hero 可靠性-基准首跑</h1>
<p class="meta">2026-12-03 · 28 条用例，11 份公开数据集 · 模型 openai-codex/gpt-6.2-sol · 数据来自 ${escape(latest)}</p>

<script type="application/json" data-chart="entities">
{"宽松口径": "gray", "严格口径": "blue"}
</script>

<p class="lead">按「列选对、有数据、无报错」判，${loose}/${total} 条通过，列选择几乎不是问题。真正的风险在图本身：${truncated} 条的分组被静默截断，${same + wide} 条的筛选控件没有意义，另有 3 类已知能力缺口。</p>

<script type="application/json" data-chart="stat">
{"title": "宽松口径下 ${percent(loose, total)} 通过，收紧后降到 ${percent(strict, total)}",
 "note": "宽松口径：分组、数值、筛选列与预期一致且聚合非空；严格口径：另外要求分组不被截断、筛选列有意义",
 "items": [
   {"label": "宽松通过", "value": "${loose}/${total}"},
   {"label": "严格通过", "value": "${strict}/${total}", "sub": "已排除截断与无意义筛选"},
   {"label": "分组被截断", "value": "${truncated} 条", "sub": "上限 ${rowCap} 个分组"}]}
</script>

<script type="application/json" data-chart="bar">
{"title": "收紧判定后，通过数从 ${loose} 条降到 ${strict} 条", "note": "用例数，共 ${total} 条", "max": ${total}, "ticks": [0, 7, 14, 21, 28],
 "items": [{"name": "宽松口径", "sub": "列选对且有数据", "value": ${loose}}, {"name": "严格口径", "sub": "另要求图可用", "value": ${strict}}]}
</script>

<h2>图的问题比选列的问题更多</h2>
<p>模型选列很稳，但 <code>csv_dashboard</code> 把「怎么画」全部写死了，下面这些问题和模型选得对不对无关。</p>

<script type="application/json" data-chart="bar">
{"title": "最常见的问题是没被要求却加了筛选，其次是分组被截断", "note": "用例数；一条用例可以同时触发多项；共 ${total} 条",
 "max": ${total}, "ticks": [0, 7, 14, 21, 28], "colors": "orange",
 "items": [
   {"name": "没要求筛选却加了", "sub": "用户话术里没有「筛选」", "value": ${unasked}},
   {"name": "分组被截断", "sub": "达到 ${rowCap} 个上限", "value": ${truncated}},
   {"name": "筛选列等于分组列", "value": ${same}},
   {"name": "筛选选项达到上限", "sub": "超过 ${optionCap} 个只显示前 ${optionCap}", "value": ${wide}}]}
</script>
<p>其中 ${noFilterAsked} 条话术根本没提筛选；模型几乎总是补一个，这在列选对时无害，选错时就变成上面两类无意义筛选。</p>

<h2>六张真实产出的图</h2>
<p>下面的图用 App 同一份 Vega-Lite 规格和同一份聚合数据重绘，不是示意。</p>
${figures.join('\n')}

<h2>需要处理的用例</h2>
<div class="tbl-wrap"><table class="tbl">
<thead><tr><th>用例</th><th>现象</th><th>已知原因</th></tr></thead>
<tbody>
${rows}
</tbody></table></div>

<h2>建议的下一步</h2>
<div class="cards">
  <div class="card"><h4>1. 先修图</h4><p>支持按值排序、取前 N 个并标注「仅显示前 N 个」；筛选列不得等于分组列；选项超限时不显示筛选。</p></div>
  <div class="card"><h4>2. 再补能力</h4><p>日期分桶（按月、按周）、均值、带数字的文本列清洗，对应本轮 3 个已知缺口。</p></div>
  <div class="card"><h4>3. 最后扩基准</h4><p>加入对「图可读性」的自动检查：分组数、标签长度、筛选选项数，每次改动后复跑。</p></div>
</div>
`;

await mkdir(outDir, { recursive: true });
await writeFile(join(outDir, 'design.src.html'), html);
console.log(`loose ${loose}/${total}, strict ${strict}/${total}, truncated ${truncated}, same ${same}, wide ${wide}, unasked ${unasked}, noFilterAsked ${noFilterAsked}`);
