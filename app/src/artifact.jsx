import { ChartView } from './charts.jsx';
import { DataPicker, Icon } from './workbench.jsx';

export function ArtifactCard({ artifact, active, disabled, onOpen }) {
  return <button type="button" className="artifact-card" data-artifact-id={artifact.id} data-surface-id="csv-dashboard"
    aria-pressed={active} onClick={onOpen} disabled={disabled}>
    <span className="artifact-icon"><Icon name="chart" /></span>
    <span className="artifact-summary">
      <strong>{artifact.title}</strong>
      <small>{artifact.source.name} · 2 项指标 · {artifact.tree.updateComponents.components.filter(item => item.component === 'Chart').length} 张图表 · 数据表</small>
    </span>
    {active ? <span className="artifact-viewing">查看中</span> : <Icon name="next" />}
  </button>;
}

export function ArtifactProgress({ progress, busy, retry }) {
  if (progress.status === 'loading') return <div className="artifact-card artifact-progress" aria-busy="true">
    <span className="artifact-icon"><Icon name="loading" /></span>
    <span>正在生成可视化…</span>
  </div>;
  return <div className="artifact-card artifact-progress">
    <span className="artifact-icon error-text" aria-hidden="true">●</span>
    <span className="artifact-summary"><strong>可视化生成失败</strong><small>{progress.error}</small></span>
    {retry && <button className="secondary" type="button" disabled={busy} onClick={retry}>重试</button>}
  </div>;
}

export function ArtifactPanel({ artifact, artifacts, mode, busy, pending, issue, notice, select, toggle, close, actions, accept }) {
  const components = artifact.tree.updateComponents.components;
  const charts = components.filter(item => item.component === 'Chart');
  const filter = components.find(item => item.component === 'Filter');
  const { rows, selection, note } = artifact.dataModel;
  const fullscreenLabel = mode === 'fullscreen' ? '退出全屏' : '全屏';
  return <aside className="artifact-panel" aria-label="可视化产出">
    <header className="artifact-header">
      <div className="artifact-heading">
        {artifacts.length > 1 ? <select className="artifact-version" aria-label="切换可视化版本" value={artifact.id}
          disabled={busy} onChange={event => select(event.target.value)}>
          {artifacts.map(item => <option key={item.id} value={item.id}>
            {item.version ? `v${item.version}` : '已保存的 Canvas'} · {item.title}
          </option>)}
        </select> : <h2 title={artifact.title}>{artifact.title}</h2>}
        <span className="artifact-source" title={artifact.source.name}>{artifact.source.name}</span>
      </div>
      <div className="artifact-actions">
        <button className="secondary" type="button" disabled={busy || rows.length === 0} onClick={actions.exportCsv}>导出 CSV</button>
        <button className="secondary icon-button" type="button" aria-label={fullscreenLabel} title={fullscreenLabel} onClick={toggle}>
          <Icon name={mode === 'fullscreen' ? 'minimize' : 'maximize'} />
        </button>
        <button className="secondary icon-button" type="button" aria-label="关闭" title="关闭" onClick={close}><Icon name="close" /></button>
      </div>
    </header>
    <div className="artifact-scroll" aria-busy={Boolean(pending)}>
      <fieldset className="canvas-controls" disabled={busy} aria-label="Canvas 操作">
        <label>布局
          <select value={actions.layout} onChange={event => actions.setLayout(event.target.value)}>
            <option value="standard">标准</option><option value="wide">宽屏</option>
          </select>
        </label>
        <DataPicker label="替换 Canvas CSV" accept={accept} disabled={busy} onPick={actions.setReplacement}>
          {actions.replacement ? '已选择替换文件' : '替换数据文件'}
        </DataPicker>
        <button className="secondary" type="button" onClick={actions.refresh}>刷新</button>
        <button className="secondary" type="button" onClick={actions.save}>保存</button>
        {notice && <span className="saved-note" aria-live="polite">{notice}</span>}
      </fieldset>
      {filter && <label className="filter">
        <span>{filter.column}</span>
        <select aria-label={filter.column} disabled={busy} value={JSON.stringify(selection)}
          onChange={event => actions.filter(JSON.parse(event.target.value))}>
          <option value="null">全部</option>
          {filter.options.map(option => <option key={option} value={JSON.stringify(option)}>{option}</option>)}
        </select>
      </label>}
      {issue && <div className="artifact-error">
        <p role="alert">{issue.message}</p>
        <button className="secondary" type="button" disabled={busy} onClick={issue.retry}>重试</button>
      </div>}
      {pending && <div className="artifact-skeleton" aria-live="polite">{pending}…</div>}
      <div className={`artifact-content${actions.layout === 'wide' ? ' artifact-content-wide' : ''}`}>
        {rows.length === 0 ? <p className="artifact-empty">当前筛选没有结果。试试其他筛选值。</p> : <>
          <dl className="artifact-kpis">
            <div><dt>源文件行数</dt><dd>{artifact.source.rowCount.toLocaleString()}</dd></div>
            <div><dt>当前显示分组</dt><dd>{rows.length.toLocaleString()}</dd></div>
          </dl>
          <div className="artifact-charts">
            {charts.map(chart => <section className="artifact-chart" key={chart.id} aria-label={artifact.title}>
              <ChartView specJson={JSON.stringify(chart.spec)} values={rows} />
            </section>)}
          </div>
          <div className="artifact-table">
            <table><caption>聚合结果</caption><thead><tr><th scope="col">类别</th><th scope="col">数值</th></tr></thead>
              <tbody>{rows.map(row => <tr key={row.label}><td>{row.label}</td><td>{row.value}</td></tr>)}</tbody>
            </table>
          </div>
        </>}
        {note && <p className="artifact-note">{note}</p>}
      </div>
    </div>
  </aside>;
}
