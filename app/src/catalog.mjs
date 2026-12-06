import { CommonSchemas } from '@a2ui/web_core/v0_9';
import { basicCatalog } from '@a2ui/web_core/v0_9/basic_catalog';
import { z } from 'zod';

export const version = 'v0.9';
export const catalogId = 'https://scenix.local/catalogs/dashboard-v0.9.json';
export const dashboardId = 'csv-dashboard';
export const chartDatasetName = 'orders';
export const basicComponents = ['Column', 'Row', 'Text', 'Button'];
const granularityNames = { day: '日', week: '周', month: '月', quarter: '季度', year: '年' };

export const chartApi = {
  name: 'Chart',
  schema: z.object({
    spec: z.object({}).passthrough(),
    rows: CommonSchemas.DataBinding,
  }),
};

export const filterApi = {
  name: 'Filter',
  schema: z.object({
    column: z.string(),
    options: z.array(z.string()),
    selection: CommonSchemas.DataBinding,
  }),
};

export function makeCatalog(chart, filter) {
  return basicCatalog.derive({ catalogId, components: [...basicComponents, chart, filter] });
}

export function dashboardRows(rows, selection, note) {
  return {
    version,
    updateDataModel: { surfaceId: dashboardId, path: '/', value: { rows, selection, note } },
  };
}

// 分组被截断时提示读者，避免把前 N 个误读成全部。
export function coverageNote(query, shown, total) {
  if (total <= shown) return '';
  const order = query.sort === 'value' ? '按数值从高到低' : query.granularity ? '按时间顺序' : '按名称排序';
  return `${order}，仅显示前 ${shown} 个分组，共 ${total} 个。`;
}

export function dashboardTree(query, options, title) {
  const children = ['title', 'chart', 'note'];
  const components = [
    { id: 'root', component: 'Column', children },
    { id: 'title', component: 'Text', text: title, variant: 'h3' },
    { id: 'note', component: 'Text', text: { path: '/note' }, variant: 'caption' },
    {
      id: 'chart',
      component: 'Chart',
      rows: { path: '/rows' },
      spec: {
        $schema: 'https://vega.github.io/schema/vega-lite/v6.json',
        data: { name: chartDatasetName },
        width: 'container',
        height: 225,
        mark: { type: 'bar', color: 'var(--c1)' },
        encoding: {
          x: { field: 'label', type: 'ordinal', title: query.granularity ? `${query.dimension}（按${granularityNames[query.granularity]}）` : query.dimension, sort: null },
          y: { field: 'value', type: 'quantitative', title: '数值' },
        },
      },
    },
  ];
  if (query.filterColumn) {
    children.splice(1, 0, 'filter');
    components.push({
      id: 'filter',
      component: 'Filter',
      column: query.filterColumn,
      options,
      selection: { path: '/selection' },
    });
  }
  return { version, updateComponents: { surfaceId: dashboardId, components } };
}
