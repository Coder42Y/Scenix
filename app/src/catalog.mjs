import { CommonSchemas } from '@a2ui/web_core/v0_9';
import { basicCatalog } from '@a2ui/web_core/v0_9/basic_catalog';
import { z } from 'zod';

export const version = 'v0.9';
export const catalogId = 'https://scenix.local/catalogs/dashboard-v0.9.json';
export const dashboardId = 'csv-dashboard';
export const chartDatasetName = 'orders';
export const basicComponents = ['Column', 'Row', 'Text', 'Button'];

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

export function dashboardRows(rows, selection) {
  return {
    version,
    updateDataModel: { surfaceId: dashboardId, path: '/', value: { rows, selection } },
  };
}

export function dashboardTree(query, options, title) {
  const children = ['title', 'chart'];
  const components = [
    { id: 'root', component: 'Column', children },
    { id: 'title', component: 'Text', text: title, variant: 'h3' },
    {
      id: 'chart',
      component: 'Chart',
      rows: { path: '/rows' },
      spec: {
        $schema: 'https://vega.github.io/schema/vega-lite/v6.json',
        data: { name: chartDatasetName },
        width: 'container',
        height: 225,
        mark: { type: 'bar', color: '#376b58' },
        encoding: {
          x: { field: 'label', type: 'ordinal', title: query.dimension, sort: null },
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
