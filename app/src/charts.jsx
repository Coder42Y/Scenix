import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { createBinderlessComponentImplementation, useSignalValue } from '@a2ui/react';
import embed from 'vega-embed';
import { expressionInterpreter } from 'vega-interpreter';
import { chartApi, chartDatasetName, filterApi } from './catalog.mjs';

export const FilterContext = createContext(null);

export const Chart = createBinderlessComponentImplementation(chartApi, function Chart({ context }) {
  const { spec, rows } = context.componentModel.properties;
  const values = useSignalValue(context.dataContext.dataModel.getSignal(rows.path));
  const container = useRef(null);
  const [chart, setChart] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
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
        },
        title: { color: 'var(--text)' },
        legend: { labelColor: 'var(--text-muted)', titleColor: 'var(--text)' },
        view: { stroke: 'var(--border)' },
      },
    });
    pending.then(
      result => {
        if (!active) {
          result.finalize();
          return;
        }
        embedded = result;
        setChart({ spec, view: result.view });
      },
      failure => {
        if (active) setError(failure.message);
      },
    );
    return () => {
      active = false;
      embedded?.finalize();
    };
  }, [spec]);

  useEffect(() => {
    if (chart?.spec === spec) {
      chart.view.data(chartDatasetName, values.map(row => ({ ...row }))).run();
    }
  }, [chart, spec, values]);

  return (
    <>
      <div ref={container} data-chart />
      {error && <p role="alert">{error}</p>}
    </>
  );
});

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
