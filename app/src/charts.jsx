import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { createBinderlessComponentImplementation, useSignalValue } from '@a2ui/react';
import embed from 'vega-embed';
import { expressionInterpreter } from 'vega-interpreter';
import { chartApi, chartDatasetName, filterApi } from './catalog.mjs';

export const FilterContext = createContext(null);

export const Chart = createBinderlessComponentImplementation(chartApi, function Chart({ context }) {
  const { spec, rows } = context.componentModel.properties;
  const values = useSignalValue(context.dataContext.dataModel.getSignal(rows.path));
  return <ChartView specJson={JSON.stringify(spec)} values={values} />;
});

export function ChartView({ specJson, values }) {
  const container = useRef(null);
  const [chart, setChart] = useState(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    const spec = JSON.parse(specJson);
    // A dashboard panel already labels the axes in its heading. Keep the field
    // titles on the encodings so the SVG retains accessible data descriptions.
    const panel = window.scenix.platform === 'win32' && spec.mark?.type === 'bar'
      && spec.encoding?.x?.field === 'label' && spec.encoding?.y?.field === 'value';
    if (panel) {
      spec.encoding.x.axis = { title: null, labelAngle: 0, labelOverlap: 'greedy', labelLimit: 100 };
      spec.encoding.y.axis = { title: null };
      spec.encoding.y.stack = null;
      spec.mark.cornerRadiusEnd = 4;
    }
    let embedded;
    setError('');
    const pending = embed(container.current, spec, {
      renderer: 'svg',
      actions: false,
      tooltip: false,
      ast: true,
      expr: expressionInterpreter,
      config: {
        background: 'transparent',
        axis: {
          labelColor: 'var(--text-muted)', titleColor: 'var(--text)', gridColor: 'var(--border)',
          domainColor: 'var(--text-muted)', tickColor: 'var(--text-muted)',
          ...(panel && { ticks: false, domain: false, labelPadding: 8, labelFont: 'JetBrains Mono', labelFontSize: 11 }),
        },
        title: { color: 'var(--text)' },
        legend: { labelColor: 'var(--text-muted)', titleColor: 'var(--text)' },
        view: { stroke: panel ? null : 'var(--border)' },
      },
    });
    pending.then(
      result => {
        if (!active) {
          result.finalize();
          return;
        }
        embedded = result;
        setChart({ specJson, retry, view: result.view });
      },
      failure => {
        if (active) setError(failure.message);
      },
    );
    return () => {
      active = false;
      embedded?.finalize();
    };
  }, [specJson, retry]);

  useEffect(() => {
    if (chart?.specJson === specJson && chart.retry === retry) {
      try {
        chart.view.data(chartDatasetName, (values ?? []).map(row => ({ ...row }))).run();
      } catch (failure) {
        setError(failure.message);
      }
    }
  }, [chart, specJson, values, retry]);

  return (
    <>
      <div ref={container} data-chart />
      {error && <div className="chart-error">
        <p role="alert">图表未能显示：{error}</p>
        <button className="secondary" type="button" onClick={() => setRetry(attempt => attempt + 1)}>重试图表</button>
      </div>}
    </>
  );
}

export const Filter = createBinderlessComponentImplementation(filterApi, function Filter({ context }) {
  const { column, options, selection } = context.componentModel.properties;
  const selected = useSignalValue(context.dataContext.dataModel.getSignal(selection.path));
  const filter = useContext(FilterContext);

  return (
    <label className="filter">
      <span>{column}</span>
      <select
        aria-label={column}
        value={JSON.stringify(selected)}
        onChange={event => filter(JSON.parse(event.target.value))}
      >
        <option value="null">全部</option>
        {options.map(option => <option key={option} value={JSON.stringify(option)}>{option}</option>)}
      </select>
    </label>
  );
});
