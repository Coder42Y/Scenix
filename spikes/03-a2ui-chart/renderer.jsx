import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { A2uiSurface, createBinderlessComponentImplementation, useSignalValue } from '@a2ui/react';
import { CommonSchemas, MessageProcessor } from '@a2ui/web_core/v0_9';
import { basicCatalog } from '@a2ui/web_core/v0_9/basic_catalog';
import embed from 'vega-embed';
import { expressionInterpreter } from 'vega-interpreter';
import { z } from 'zod';

const surfaceId = 'orders';
const version = 'v0.9';
const datasetName = 'orders';
const orders = [
  { month: '1月', region: 'north', count: 10 },
  { month: '1月', region: 'south', count: 20 },
  { month: '2月', region: 'north', count: 18 },
  { month: '2月', region: 'south', count: 26 },
  { month: '3月', region: 'south', count: 58 },
];
const spec = {
  $schema: 'https://vega.github.io/schema/vega-lite/v6.json',
  data: { name: datasetName },
  width: 'container',
  height: 238,
  mark: { type: 'bar', color: '#376b58' },
  encoding: {
    x: { field: 'month', type: 'ordinal', title: '月份' },
    y: { field: 'count', type: 'quantitative', title: '订单' },
  },
};

const Chart = createBinderlessComponentImplementation({
  name: 'Chart',
  schema: z.object({
    spec: z.object({}).passthrough(),
    rows: CommonSchemas.DataBinding,
  }),
}, function Chart({ context }) {
  const { spec, rows } = context.componentModel.properties;
  const values = useSignalValue(context.dataContext.dataModel.getSignal(rows.path));
  const container = useRef(null);
  const [view, setView] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    const chart = embed(container.current, spec, {
      renderer: 'svg',
      actions: false,
      tooltip: false,
      ast: true,
      expr: expressionInterpreter,
    });
    chart.then(
      result => {
        if (active) setView(result.view);
      },
      failure => {
        if (active) setError(failure.message);
      },
    );
    return () => {
      active = false;
      chart.then(result => result.finalize(), () => {});
    };
  }, [spec]);

  useEffect(() => {
    if (!view) return;
    view.data(datasetName, values.map(row => ({ ...row }))).run();
  }, [view, values]);

  return (
    <>
      <div ref={container} data-chart />
      {error && <p role="alert">{error}</p>}
    </>
  );
});

const catalog = basicCatalog.derive({
  catalogId: 'https://scenix.local/catalogs/chart-v0.9.json',
  components: ['Column', 'Row', 'Text', 'Button', Chart],
});

function updateOrders(region) {
  const byMonth = new Map();
  for (const order of orders) {
    if (region === 'all' || order.region === region) {
      byMonth.set(order.month, (byMonth.get(order.month) ?? 0) + order.count);
    }
  }
  processor.processMessages([{
    version,
    updateDataModel: {
      surfaceId,
      path: '/rows',
      value: Array.from(byMonth, ([month, count]) => ({ month, count })),
    },
  }]);
}

const processor = new MessageProcessor([catalog], action => {
  const { region } = action.context;
  if (action.name !== 'filter_orders' || action.surfaceId !== surfaceId || !['all', 'north'].includes(region)) {
    throw new Error('未知的订单筛选操作。');
  }
  updateOrders(region);
});
processor.processMessages([
  { version, createSurface: { surfaceId, catalogId: catalog.id } },
  {
    version,
    updateComponents: {
      surfaceId,
      components: [
        { id: 'root', component: 'Column', children: ['filters', 'chart'] },
        { id: 'filters', component: 'Row', children: ['all', 'north'] },
        { id: 'all', component: 'Button', child: 'all-label', action: { event: { name: 'filter_orders', context: { region: 'all' } } } },
        { id: 'all-label', component: 'Text', text: '全部地区' },
        { id: 'north', component: 'Button', child: 'north-label', action: { event: { name: 'filter_orders', context: { region: 'north' } } } },
        { id: 'north-label', component: 'Text', text: '华北' },
        { id: 'chart', component: 'Chart', spec, rows: { path: '/rows' } },
      ],
    },
  },
]);
updateOrders('all');

createRoot(document.getElementById('root')).render(
  <main>
    <h1>月度订单</h1>
    <A2uiSurface surface={processor.model.surfacesMap.get(surfaceId)} />
  </main>,
);
