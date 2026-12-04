import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { A2uiSurface } from '@a2ui/react';
import { MessageProcessor } from '@a2ui/web_core/v0_9';
import { Chart, Filter, FilterContext } from './charts.jsx';
import { dashboardId, makeCatalog } from './catalog.mjs';
import './styles.css';

const dataFiles = '.csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function Workspace({ workspaceId }) {
  const [draft, setDraft] = useState('');
  const [restored, setRestored] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [samples, setSamples] = useState(true);
  const [providerRequest, setProviderRequest] = useState(null);
  const [turns, setTurns] = useState([]);
  const [dataset, setDataset] = useState(null);
  const [surfaces, setSurfaces] = useState([]);
  const [owners, setOwners] = useState(new Map());
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  const [canvasOpen, setCanvasOpen] = useState(false);
  const [hasSavedCanvas, setHasSavedCanvas] = useState(false);
  const [canvasSaved, setCanvasSaved] = useState(false);
  const [layout, setLayout] = useState('standard');
  const [replacement, setReplacement] = useState(null);
  const [approval, setApproval] = useState(null);
  const [deciding, setDeciding] = useState(false);
  const [trusted, setTrusted] = useState(false);
  const lock = useRef(false);
  const thread = useRef(null);

  async function execute(label, operation) {
    if (lock.current) return;
    lock.current = true;
    setBusy(label);
    setError('');
    try {
      await operation();
    } catch (failure) {
      setError(failure.message.replace(/^Error invoking remote method '[^']+': Error: /, ''));
    } finally {
      lock.current = false;
      setBusy('');
    }
  }

  function send(input, label) {
    return execute('正在回复', async () => {
      const turnId = crypto.randomUUID();
      setTurns(items => [...items, { id: turnId, question: label, answer: '' }]);
      await window.scenix.request(workspaceId, { ...input, turnId });
    });
  }

  function submit(event) {
    event.preventDefault();
    const text = draft.trim();
    if (!restored || !text || lock.current) return;
    setDraft('');
    void send({ kind: 'prompt', text }, text);
  }

  function importCsv(file) {
    return execute('正在导入数据', async () => {
      setDataset(await window.scenix.importCsv(workspaceId, file));
      setCanvasOpen(false);
      setReplacement(null);
    });
  }

  const [processor] = useState(() => new MessageProcessor(
    [makeCatalog(Chart, Filter)],
    action => send({ kind: 'action', action }, '面板操作'),
  ));

  function applySurfaces(batches) {
    const ownershipChanges = [];
    for (const { turnId, messages } of batches) {
      processor.processMessages(messages);
      for (const message of messages) {
        if (message.createSurface) ownershipChanges.push([message.createSurface.surfaceId, turnId, true]);
        if (message.deleteSurface) ownershipChanges.push([message.deleteSurface.surfaceId, undefined, false]);
      }
    }
    setOwners(previous => {
      const next = new Map(previous);
      for (const [id, turnId, added] of ownershipChanges) {
        if (added) next.set(id, turnId);
        else next.delete(id);
      }
      return next;
    });
    setSurfaces(Array.from(processor.model.surfacesMap.values()));
  }

  useEffect(() => {
    window.scenix.request(workspaceId, { kind: 'restore' }).then(snapshot => {
      setTurns(snapshot.turns);
      setDataset(snapshot.source ?? null);
      setSamples(snapshot.samples);
      applySurfaces(snapshot.surfaces);
      setRestored(true);
    }).catch(failure => setError(failure.message));
    window.scenix.request(workspaceId, { kind: 'canvas-status' }).then(setHasSavedCanvas, failure => setError(failure.message));
    window.scenix.request(workspaceId, { kind: 'permission-status' }).then(setTrusted, failure => setError(failure.message));
  }, [workspaceId]);

  useEffect(() => window.scenix.onEvent(event => {
    if (event.workspaceId !== workspaceId) return;
    if (event.type === 'provider-payload') {
      setProviderRequest({ body: event.payload, status: null });
      return;
    }
    if (event.type === 'provider-response') {
      setProviderRequest(previous => previous && { ...previous, status: event.status });
      return;
    }
    if (event.type === 'approval') {
      setApproval(event.approval);
      return;
    }
    if (event.type === 'trust') {
      setTrusted(event.enabled);
      return;
    }
    if (event.type === 'text') {
      setTurns(items => items.map(turn => (
        turn.id === event.turnId ? { ...turn, answer: turn.answer + event.delta } : turn
      )));
      return;
    }
    if (event.type !== 'surface') return;
    applySurfaces([event]);
    if (event.messages.some(message => message.updateDataModel?.surfaceId === dashboardId)) {
      setCanvasSaved(false);
    }
  }), [processor, workspaceId]);

  const lastTurn = turns.at(-1)?.id;
  useEffect(() => {
    thread.current.scrollTop = thread.current.scrollHeight;
  }, [lastTurn]);

  function filter(selection) {
    return execute('正在筛选', async () => {
      const source = await window.scenix.request(workspaceId, { kind: 'filter', surfaceId: dashboardId, selection });
      setDataset(source);
    });
  }

  function openSavedCanvas() {
    return execute('正在打开 Canvas', async () => {
      const saved = await window.scenix.request(workspaceId, { kind: 'open-canvas' });
      setLayout(saved.layout);
      setDataset(saved.source);
      setPrivacyOpen(false);
      setCanvasOpen(true);
      setCanvasSaved(true);
    });
  }

  function saveCanvas() {
    return execute('正在保存 Canvas', async () => {
      await window.scenix.request(workspaceId, { kind: 'save-canvas', layout });
      setHasSavedCanvas(true);
      setCanvasSaved(true);
    });
  }

  function refreshCanvas() {
    return execute('正在刷新 Canvas', async () => {
      const source = replacement
        ? await window.scenix.refreshCsv(workspaceId, replacement)
        : await window.scenix.request(workspaceId, { kind: 'refresh-canvas' });
      setDataset(source);
      setReplacement(null);
    });
  }

  async function decide(choice) {
    setDeciding(true);
    try {
      await window.scenix.request(workspaceId, { kind: 'permission-decision', id: approval.id, choice });
    } catch (failure) {
      setError(failure.message);
    } finally {
      setDeciding(false);
    }
  }

  function updateSamples(enabled) {
    return execute('正在更新数据设置', async () => {
      setSamples(enabled);
      try {
        await window.scenix.request(workspaceId, { kind: 'share-samples', enabled });
      } catch (failure) {
        setSamples(samples);
        throw failure;
      }
    });
  }

  const dashboard = surfaces.find(surface => surface.id === dashboardId);

  return (
    <div
      className={dragging ? 'workspace dragging' : 'workspace'}
      onDragOver={event => {
        event.preventDefault();
        if (!lock.current && event.dataTransfer.types.includes('Files')) setDragging(true);
      }}
      onDragLeave={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false);
      }}
      onDrop={event => {
        event.preventDefault();
        setDragging(false);
        const file = event.dataTransfer.files[0];
        if (file) void importCsv(file);
      }}
    >
      <header className="toolbar">
        <h1>Scenix</h1>
        <div className="toolbar-actions">
          <button className="secondary" type="button" aria-expanded={privacyOpen} onClick={() => {
            setPrivacyOpen(!privacyOpen);
            setCanvasOpen(false);
          }}>已发给模型的内容</button>
          {trusted && (
            <button className="secondary" type="button" disabled={Boolean(busy)} onClick={() => {
              void execute('正在恢复审批', () => window.scenix.request(workspaceId, { kind: 'permission-revoke' }));
            }}>恢复逐次审批</button>
          )}
          {hasSavedCanvas && !canvasOpen && (!dashboard || !owners.get(dashboardId)) && (
            <button className="secondary" type="button" disabled={Boolean(busy)} onClick={openSavedCanvas}>打开已保存的 Canvas</button>
          )}
          <label className="import">
            <span>导入 CSV / Excel</span>
            <input
            type="file"
            aria-label="导入 CSV"
            accept={dataFiles}
            disabled={Boolean(busy)}
            onChange={event => {
              const file = event.target.files[0];
              if (file) void importCsv(file);
              event.target.value = '';
            }}
            />
          </label>
        </div>
      </header>
      {dataset && (
        <div className="source">
          <strong>{dataset.name}</strong><span>{dataset.rowCount.toLocaleString()} 行 · 本地数据</span>
        </div>
      )}
      <div className="workspace-body">
        <FilterContext.Provider value={filter}>
          <main className="thread" ref={thread} aria-label="对话">
            <div className="conversation">
              {turns.length === 0 && (
                <section className="empty">
                  <h2>{dataset ? '想从这份 CSV 了解什么？' : '分析工作台'}</h2>
                  <p>{dataset ? '试试按日期统计数值，或对比不同类别。' : '拖入 CSV 或 Excel 开始分析，也可以直接输入问题。'}</p>
                </section>
              )}
              {turns.map(turn => (
                <section className="turn" key={turn.id}>
                  <p className="question">{turn.question}</p>
                  {turn.answer && <p className="answer">{turn.answer}</p>}
                  {surfaces.filter(surface => owners.get(surface.id) === turn.id).map(surface => (
                    <fieldset key={surface.id} data-surface-id={surface.id} disabled={Boolean(busy)}>
                      <A2uiSurface surface={surface} />
                      {surface.id === dashboardId && !canvasOpen && (
                        <button className="secondary" type="button" onClick={() => {
                          setPrivacyOpen(false);
                          setCanvasOpen(true);
                        }}>展开到 Canvas</button>
                      )}
                    </fieldset>
                  ))}
                </section>
              ))}
            </div>
          </main>
          {canvasOpen && dashboard && (
            <aside className={`canvas canvas-${layout}`} aria-label="Canvas">
              <header className="canvas-heading">
                <h2>Canvas</h2>
                <button className="secondary" type="button" onClick={() => setCanvasOpen(false)}>收起</button>
              </header>
              <fieldset className="canvas-controls" disabled={Boolean(busy)}>
                <label>
                  布局
                  <select aria-label="布局" value={layout} onChange={event => {
                    setLayout(event.target.value);
                    setCanvasSaved(false);
                  }}>
                    <option value="standard">标准</option>
                    <option value="wide">宽屏</option>
                  </select>
                </label>
                <label className="import">
                  <span>{replacement ? '已选择替换文件' : '替换数据文件'}</span>
                  <input type="file" aria-label="替换 Canvas CSV" accept={dataFiles} onChange={event => {
                    setReplacement(event.target.files[0] ?? null);
                    event.target.value = '';
                  }} />
                </label>
                <button className="secondary" type="button" onClick={refreshCanvas}>刷新</button>
                <button className="secondary" type="button" onClick={saveCanvas}>保存</button>
                {canvasSaved && <span className="saved-note">已保存</span>}
              </fieldset>
              <fieldset className="canvas-surface" disabled={Boolean(busy)} data-canvas-surface={dashboard.id}>
                <A2uiSurface surface={dashboard} />
              </fieldset>
            </aside>
          )}
          {privacyOpen && (
            <aside className="canvas request-inspector" aria-label="已发给模型的内容">
              <header className="canvas-heading">
                <h2>已发给模型的内容</h2>
                <button className="secondary" type="button" onClick={() => setPrivacyOpen(false)}>收起</button>
              </header>
              <label className="sample-setting">
                <input type="checkbox" checked={samples} disabled={Boolean(busy) || !restored}
                  onChange={event => updateSamples(event.target.checked)} />
                发送少量样本行
              </label>
              <p className="inspector-note">
                {providerRequest
                  ? providerRequest.status === null ? '等待服务返回' : `最近一条请求 · HTTP ${providerRequest.status}`
                  : '本次打开应用后暂无模型请求'}
              </p>
              <textarea aria-label="请求内容" spellCheck={false} readOnly value={providerRequest?.body ?? ''} />
            </aside>
          )}
        </FilterContext.Provider>
      </div>
      <footer className="composer">
        {approval && (
          <fieldset className="approval" aria-label="操作审批" disabled={deciding}>
            <legend>操作审批</legend>
            <p>{approval.summary}</p>
            <div>
              <button type="button" onClick={() => decide('once')}>允许一次</button>
              <button type="button" className="secondary" onClick={() => decide('always')}>始终允许所有操作</button>
              <button type="button" className="secondary" onClick={() => decide('deny')}>拒绝</button>
            </div>
          </fieldset>
        )}
        {busy && <p role="status">{approval ? '等待审批' : busy}</p>}
        {error && <p role="alert">{error}</p>}
        <form onSubmit={submit}>
          <textarea
            aria-label="问题"
            placeholder="输入问题"
            maxLength={18000}
            value={draft}
            onChange={event => setDraft(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) submit(event);
            }}
          />
          <button type="submit" disabled={!restored || Boolean(busy) || !draft.trim()}>发送</button>
        </form>
      </footer>
    </div>
  );
}

const labels = {
  queued: '排队',
  running: '运行中',
  awaiting: '待审批',
  complete: '完成',
  failed: '出错',
};

function App() {
  const [projects, setProjects] = useState([]);
  const [active, setActive] = useState('local');
  const [phases, setPhases] = useState(new Map());
  const [error, setError] = useState('');
  const [choosing, setChoosing] = useState(false);

  function activate(id) {
    setActive(id);
    void window.scenix.activate(id);
  }

  useEffect(() => {
    window.scenix.projects().then(setProjects, failure => setError(failure.message));
  }, []);

  useEffect(() => window.scenix.onEvent(event => {
    if (event.type === 'phase') {
      setPhases(previous => new Map(previous).set(event.workspaceId, event.phase));
    }
    if (event.type === 'activate') activate(event.workspaceId);
  }), []);

  async function create() {
    setChoosing(true);
    setError('');
    try {
      const project = await window.scenix.newProject();
      if (!project) return;
      setProjects(previous => (
        previous.some(item => item.id === project.id) ? previous : [...previous, project]
      ));
      activate(project.id);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setChoosing(false);
    }
  }

  return (
    <div className="shell">
      <nav className="projects" aria-label="会话">
        <button type="button" className="secondary new-project" disabled={choosing || projects.length === 0} onClick={create}>新建项目</button>
        {projects.map(project => (
          <button type="button" key={project.id} aria-current={active === project.id ? 'true' : undefined} onClick={() => activate(project.id)}>
            <span>{project.label}</span>
            {phases.has(project.id) && <small data-phase={phases.get(project.id)}>{labels[phases.get(project.id)]}</small>}
          </button>
        ))}
        {error && <p role="alert">{error}</p>}
      </nav>
      {projects.map(project => (
        <section key={project.id} className="project-pane" hidden={active !== project.id} aria-label={project.label}>
          <Workspace workspaceId={project.id} />
        </section>
      ))}
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);
