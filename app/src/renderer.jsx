import { useContext, useEffect, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { A2uiSurface } from '@a2ui/react';
import { MessageProcessor } from '@a2ui/web_core/v0_9';
import { Chart, Filter } from './charts.jsx';
import { makeCatalog } from './catalog.mjs';
import { ArtifactCard, ArtifactPanel, ArtifactProgress } from './artifact.jsx';
import { BuiltinRecovery, Startup } from './onboarding.jsx';
import { ChatEmpty, Composer, DataPicker, Icon, RuntimeControl, useMedia, windows } from './workbench.jsx';
import './styles.css';

// Windows assets are included by package-windows only, including their font licenses.
if (windows) {
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = './windows/shell.css';
  document.head.append(css);
}

// Native view transitions can animate the outgoing panel without keeping a second,
// focusable copy of it mounted. Hidden windows and reduced motion are immediate.
function changeLayout(update) {
  if (!windows || document.hidden || !document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    update();
    return;
  }
  document.startViewTransition(() => flushSync(update));
}

const dataFiles = '.csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const initialControls = { replacement: null, notice: '' };
// Only adapt instruction words in host feedback. Keep requests and model text intact.
const feedback = message => windows && typeof message === 'string'
  ? message.replace(/(^|[，。])请(?=重试|重新|检查|先|选择|使用|等待|将 CSV)/g, '$1')
  : message;
const cleanError = error => feedback(error.message.replace(/^Error invoking remote method '[^']+': Error: /, ''));

function Workspace({ workspaceId, active, activation, wideSessions, toggleWideSessions, renderSessions, setLocalHeading }) {
  const small = useMedia('(max-width: 720px)');
  const medium = useMedia('(max-width: 1100px)');
  const overlay = useMedia('(max-width: 860px)');
  const [drawer, setDrawer] = useState(false);
  const [draft, setDraft] = useState('');
  const [restored, setRestored] = useState(false);
  const [runtimeOptions, setRuntimeOptions] = useState(null);
  const [runtimeChanging, setRuntimeChanging] = useState(false);
  const runtimeChangeLock = useRef(false);
  const recoverBuiltin = useContext(BuiltinRecovery);
  const builtinNeedsRecovery = Boolean(recoverBuiltin);
  const [turns, setTurns] = useState([]);
  const [dataset, setDataset] = useState(null);
  const [surfaces, setSurfaces] = useState([]);
  const [owners, setOwners] = useState(new Map());
  const [artifacts, setArtifacts] = useState([]);
  const [progress, setProgress] = useState(new Map());
  const [savedArtifact, setSavedArtifact] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [hasSavedCanvas, setHasSavedCanvas] = useState(false);
  const [controls, setControls] = useState(initialControls);
  const [layouts, setLayouts] = useState(() => new Map());
  const [panelPending, setPanelPending] = useState(null);
  const [panelError, setPanelError] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  const [approval, setApproval] = useState(null);
  const [deciding, setDeciding] = useState(false);
  const [trusted, setTrusted] = useState(false);
  const [revocableScope, setRevocableScope] = useState(null);
  const lock = useRef(false);
  const thread = useRef(null);
  const body = useRef(null);
  const sessionButton = useRef(null);
  const attachment = useRef(null);
  const sessionsId = useId();
  const seenActivation = useRef(activation);
  const attempts = useRef(new Map());
  const selected = artifacts.find(item => item.id === selectedId) ?? (savedArtifact?.id === selectedId ? savedArtifact : null);
  const floatingSessions = small || (medium && Boolean(selected));
  const sessionsOpen = !fullscreen && (floatingSessions ? drawer : wideSessions);
  const chatCovered = Boolean(selected) && (fullscreen || overlay);
  const canImport = restored && !busy;

  async function execute(label, operation, reportError = setError) {
    if (lock.current) return;
    lock.current = true;
    setBusy(label);
    reportError('');
    try {
      await operation();
    } catch (failure) {
      reportError(cleanError(failure));
    } finally {
      lock.current = false;
      setBusy('');
    }
  }

  function send(input, label) {
    return execute('正在回复', async () => {
      const turnId = crypto.randomUUID();
      attempts.current.set(turnId, { input, label });
      setTurns(items => [...items, { id: turnId, question: label, answer: '' }]);
      await window.scenix.request(workspaceId, { ...input, turnId });
    });
  }

  function submit(event) {
    event.preventDefault();
    const text = draft.trim();
    if (!restored || !text || lock.current || runtimeChangeLock.current) return;
    setDraft('');
    void send({ kind: 'prompt', text }, text);
  }

  function importCsv(file) {
    return execute('正在导入数据', async () => {
      setDataset(await window.scenix.importCsv(workspaceId, file));
    }, failure => setError(failure && `${failure} 检查文件后重新导入。`));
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
      setArtifacts(snapshot.artifacts);
      applySurfaces(snapshot.surfaces);
      setRestored(true);
    }).catch(failure => setError(cleanError(failure)));
    window.scenix.request(workspaceId, { kind: 'canvas-status' }).then(setHasSavedCanvas, failure => setError(cleanError(failure)));
    window.scenix.request(workspaceId, { kind: 'permission-status' }).then(setTrusted, failure => setError(cleanError(failure)));
  }, [workspaceId]);

  useEffect(() => window.scenix.onEvent(event => {
    if (event.workspaceId !== workspaceId) return;
    switch (event.type) {
      case 'approval': setApproval(event.approval); break;
      case 'trust': setTrusted(event.enabled); break;
      case 'permission-scope': setRevocableScope(event.scope); break;
      case 'runtime-selection':
        setRuntimeOptions(previous => ({ ...previous, selection: event.selection, queuedSelection: event.queuedSelection }));
        break;
      case 'text': setTurns(items => items.map(turn => (
        turn.id === event.turnId ? { ...turn, answer: turn.answer + event.delta } : turn
      ))); break;
      case 'surface': applySurfaces([event]); break;
      case 'artifact-progress':
        setProgress(previous => new Map(previous).set(event.turnId, { status: event.status, error: feedback(event.error) }));
        break;
      case 'artifact': {
        const { artifact } = event;
        if (artifact.version === null) setSavedArtifact(artifact);
        else setArtifacts(previous => previous.some(item => item.id === artifact.id)
          ? previous.map(item => item.id === artifact.id ? artifact : item) : [...previous, artifact]);
        setProgress(previous => {
          if (!previous.has(artifact.turnId)) return previous;
          const next = new Map(previous);
          next.delete(artifact.turnId);
          return next;
        });
        break;
      }
    }
  }), [processor, workspaceId]);

  useEffect(() => {
    let mounted = true;
    window.scenix.request(workspaceId, { kind: 'runtime-options' }).then(options => {
      if (mounted) setRuntimeOptions(options);
    }, failure => {
      if (mounted) setError(cleanError(failure));
    });
    return () => { mounted = false; };
  }, [workspaceId, builtinNeedsRecovery]);

  async function updateRuntime(next) {
    if (!next || runtimeChangeLock.current) return;
    runtimeChangeLock.current = true;
    setRuntimeChanging(true);
    setError('');
    try {
      await window.scenix.request(workspaceId, { kind: 'runtime-choice', id: next.id, model: next.model, effort: next.effort });
    } catch (failure) {
      setError(cleanError(failure));
    } finally {
      runtimeChangeLock.current = false;
      setRuntimeChanging(false);
    }
  }

  const lastTurn = turns.at(-1)?.id;
  useEffect(() => {
    if (active && !chatCovered && thread.current) thread.current.scrollTop = thread.current.scrollHeight;
  }, [lastTurn, active, chatCovered, approval?.id]);

  useEffect(() => { if (!floatingSessions || !active) setDrawer(false); }, [floatingSessions, active]);

  function toggleSessions() {
    changeLayout(() => {
      if (floatingSessions) setDrawer(!drawer);
      else toggleWideSessions();
    });
  }

  function openArtifact(id) {
    if (id === selectedId) return;
    const reveal = () => {
      setSelectedId(id);
      setControls(initialControls);
      setPanelError(null);
      setDrawer(false);
      if (overlay && !selected) requestAnimationFrame(() => body.current?.querySelector('.artifact-panel .icon-button')?.focus());
    };
    if (selected) reveal();
    else changeLayout(reveal);
  }

  function closeArtifact() {
    const card = [...body.current.querySelectorAll('[data-artifact-id]')].find(button => button.dataset.artifactId === selectedId);
    changeLayout(() => {
      setSelectedId(null);
      setFullscreen(false);
      setDrawer(false);
      requestAnimationFrame(() => (card ?? body.current?.querySelector('.open-saved'))?.focus());
    });
  }

  function toggleFullscreen() {
    changeLayout(() => {
      setDrawer(false);
      setFullscreen(value => !value);
    });
  }

  useEffect(() => {
    if (!active || !approval) return;
    const reactivated = seenActivation.current !== activation;
    seenActivation.current = activation;
    if (chatCovered) {
      setFullscreen(false);
      if (overlay) setSelectedId(null);
    }
    if (reactivated) setDrawer(false);
  }, [active, activation, approval, chatCovered, overlay]);

  useEffect(() => {
    if (!active) return;
    function escape(event) {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.repeat) return;
      if (drawer) {
        setDrawer(false);
        sessionButton.current?.focus();
      } else if (fullscreen) toggleFullscreen();
      else if (selected) closeArtifact();
      else return;
      event.preventDefault();
    }
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [active, drawer, fullscreen, selectedId]);

  async function decide(choice) {
    setDeciding(true);
    try {
      await window.scenix.request(workspaceId, { kind: 'permission-decision', id: approval.id, choice });
    } catch (failure) {
      setError(cleanError(failure));
    } finally {
      setDeciding(false);
    }
  }

  function openSavedCanvas() {
    return execute('正在打开 Canvas', async () => {
      const { artifact, layout } = await window.scenix.request(workspaceId, { kind: 'open-canvas' });
      setSavedArtifact(artifact);
      setDataset(artifact.source);
      setLayouts(previous => {
        const next = new Map(previous);
        if (savedArtifact) next.delete(savedArtifact.id);
        return next.set(artifact.id, layout);
      });
      openArtifact(artifact.id);
      setControls({ ...initialControls, notice: '已保存' });
    });
  }

  function runPanel(label, operation) {
    const id = selectedId;
    return execute(label, async () => {
      setPanelPending({ id, label });
      setControls(previous => ({ ...previous, notice: '' }));
      try { await operation(); } finally { setPanelPending(null); }
    }, message => setPanelError(message ? { id, message, retry: () => runPanel(label, operation) } : null));
  }

  function panelRequest(kind, fields = {}) {
    return window.scenix.request(workspaceId, { kind, artifactId: selectedId, ...fields });
  }

  const selectedLayout = layouts.get(selectedId) ?? 'standard';
  const panelActions = {
    ...controls,
    layout: selectedLayout,
    setLayout: layout => {
      setLayouts(previous => new Map(previous).set(selectedId, layout));
      setControls(previous => ({ ...previous, notice: '' }));
    },
    setReplacement: replacement => setControls(previous => ({ ...previous, replacement })),
    filter: selection => runPanel('正在筛选', () => panelRequest('filter', { selection })),
    refresh: () => runPanel('正在刷新 Canvas', async () => {
      const source = controls.replacement
        ? await window.scenix.refreshCsv(workspaceId, selectedId, controls.replacement)
        : await panelRequest('refresh-canvas');
      setDataset(source);
      setControls(previous => ({ ...previous, replacement: null }));
    }),
    save: () => runPanel('正在保存 Canvas', async () => {
      await panelRequest('save-canvas', { layout: selectedLayout });
      setHasSavedCanvas(true);
      setControls(previous => ({ ...previous, notice: '已保存' }));
    }),
    exportCsv: () => runPanel('正在导出 CSV', async () => {
      if (await panelRequest('export-artifact')) setControls(previous => ({ ...previous, notice: '已导出 CSV' }));
    }),
  };

  const title = turns[0]?.question.split('\n')[0].slice(0, 80) || 'Scenix';
  useEffect(() => {
    if (windows && workspaceId === 'local') setLocalHeading(turns.length ? title : '');
  }, [workspaceId, title, turns.length, setLocalHeading]);
  const empty = turns.length === 0 && !dataset;
  return <div className="workspace" onDragOver={event => {
    if (event.dataTransfer.types.includes('Files')) event.preventDefault();
  }} onDrop={event => event.preventDefault()}>
    <header className="toolbar">
      <button type="button" ref={sessionButton} className="secondary sessions-toggle" aria-label="会话" aria-controls={sessionsId}
        disabled={fullscreen} aria-expanded={sessionsOpen} onClick={toggleSessions}><Icon name="sessions" /></button>
      <h1 title={title}>{title}</h1>
      {approval && <span className="approval-indicator">待审批</span>}
      <div className="toolbar-actions">
        <RuntimeControl options={runtimeOptions} changing={runtimeChanging} onChange={updateRuntime} onRecoverBuiltin={recoverBuiltin} />
      </div>
    </header>
    <div className={`workspace-body${sessionsOpen && !floatingSessions ? ' with-sessions' : ''}`} ref={body}>
      {active && renderSessions({ id: sessionsId, open: sessionsOpen, floating: floatingSessions, close: () => setDrawer(false) })}
      {sessionsOpen && floatingSessions && <button type="button" className="drawer-scrim" tabIndex={-1}
        aria-label="收起会话" onClick={() => setDrawer(false)} />}
      <div className={`work-area${selected ? ' has-artifact' : ''}${fullscreen ? ' artifact-fullscreen' : ''}`}
        inert={sessionsOpen && floatingSessions}>
        <main className={`chat${dragging ? ' dragging' : ''}`} aria-label="工作台" hidden={fullscreen} inert={chatCovered}
          onDragOver={event => { if (canImport && event.dataTransfer.types.includes('Files')) setDragging(true); }}
          onDragLeave={event => {
            if (!event.relatedTarget || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
          }} onDrop={event => {
            setDragging(false);
            const file = event.dataTransfer.files[0];
            if (file && canImport) void importCsv(file);
          }}>
          <div className="thread" ref={thread} aria-label="对话">
            <div className={`conversation${empty ? ' conversation-empty' : ''}`}>
              {empty && <ChatEmpty inputRef={attachment} dragging={dragging} canImport={canImport} accept={dataFiles} onImport={importCsv} />}
              {turns.map(turn => {
                const status = progress.get(turn.id);
                const attempt = attempts.current.get(turn.id);
                const results = artifacts.filter(item => item.turnId === turn.id);
                return <section className="turn" key={turn.id} data-live={windows && attempt ? 'true' : undefined}>
                  <p className="question">{turn.question}</p>
                  {windows && results.length > 0 && <div className="tool-result">
                    <Icon name="check" />本地汇总 · {results[0].source.name}
                  </div>}
                  {turn.answer && <p className="answer">{turn.answer}</p>}
                  {surfaces.filter(surface => owners.get(surface.id) === turn.id).map(surface => (
                    <fieldset key={surface.id} data-surface-id={surface.id} disabled={Boolean(busy)}><A2uiSurface surface={surface} /></fieldset>
                  ))}
                  {results.map(item => <ArtifactCard key={item.id} artifact={item}
                    active={selectedId === item.id} disabled={Boolean(busy)} onOpen={() => openArtifact(item.id)} />)}
                  {status && <ArtifactProgress progress={status} busy={Boolean(busy)} retry={attempt && (() => send(attempt.input, attempt.label))} />}
                </section>;
              })}
              {approval && <fieldset className="approval" aria-label="操作审批" disabled={deciding}>
                <legend>操作审批</legend><p>{approval.summary}</p>
                <div>
                  <button type="button" onClick={() => decide('once')}>允许一次</button>
                  {!approval.onceOnly && <button type="button" className="secondary" onClick={() => decide('always')}>始终允许所有操作</button>}
                  <button type="button" className="secondary" onClick={() => decide('deny')}>拒绝</button>
                </div>
              </fieldset>}
            </div>
          </div>
          <Composer draft={draft} setDraft={setDraft}
            attachment={windows && <DataPicker inputRef={attachment} label="导入 CSV" accept={dataFiles} disabled={!canImport} onPick={importCsv}>
              <Icon name="plus" />附件
            </DataPicker>} prompt={dataset ? '按类别汇总这份数据，找出异常变化' : '看看这份数据里有哪些值得关注的变化'}
            ready={restored} busy={Boolean(busy) || runtimeChanging} submit={submit}>
            <div className="composer-tools">
              {!windows && !empty && <DataPicker label="导入 CSV" accept={dataFiles} disabled={!canImport} onPick={importCsv}>导入 CSV / Excel</DataPicker>}
              {dataset && <span className="source" title={windows ? dataset.name : undefined}>{windows && <Icon name="sheet" />}<strong>{dataset.name}</strong><span>{dataset.rowCount.toLocaleString()} 行 · 本地数据</span></span>}
              {hasSavedCanvas && <button className="secondary open-saved" type="button" disabled={Boolean(busy)} onClick={openSavedCanvas}>打开已保存的 Canvas</button>}
              {(trusted || revocableScope) && <button className="secondary" type="button" disabled={Boolean(busy) && !revocableScope} onClick={() => {
                const revoke = () => window.scenix.request(workspaceId, { kind: 'permission-revoke', ...(revocableScope && { scope: revocableScope }) });
                if (revocableScope) void revoke().catch(failure => setError(cleanError(failure)));
                else void execute('正在恢复审批', revoke);
              }}>{revocableScope ? '撤销本轮权限' : '恢复逐次审批'}</button>}
            </div>
            {busy && !panelPending && <p role="status">{approval ? '等待审批' : busy}</p>}
            {error && <p role="alert">{error}</p>}
          </Composer>
        </main>
        {selected && <ArtifactPanel artifact={selected} artifacts={savedArtifact ? [...artifacts, savedArtifact] : artifacts}
          mode={fullscreen ? 'fullscreen' : 'split'} busy={Boolean(busy)} pending={panelPending?.id === selectedId ? panelPending.label : ''}
          issue={panelError?.id === selectedId ? panelError : null} notice={controls.notice} select={openArtifact} toggle={toggleFullscreen}
          close={closeArtifact} actions={panelActions} accept={dataFiles} />}
      </div>
    </div>
  </div>;
}

const labels = { queued: '排队', running: '运行中', awaiting: '待审批', complete: '完成', failed: '出错' };

function App() {
  const [wideSessions, setWideSessions] = useState(true);
  const [projects, setProjects] = useState([]);
  const [localHeading, setLocalHeading] = useState('');
  const [selection, setSelection] = useState({ id: 'local', activation: 0 });
  const [phases, setPhases] = useState(new Map());
  const [error, setError] = useState('');
  const [choosing, setChoosing] = useState(false);

  function activate(id) {
    setSelection(previous => ({ id, activation: previous.activation + 1 }));
    void window.scenix.activate(id);
  }

  useEffect(() => {
    window.scenix.projects().then(setProjects, failure => setError(cleanError(failure)));
  }, []);

  useEffect(() => window.scenix.onEvent(event => {
    if (event.type === 'phase') setPhases(previous => new Map(previous).set(event.workspaceId, event.phase));
    if (event.type === 'activate') activate(event.workspaceId);
  }), []);

  async function create() {
    setChoosing(true);
    setError('');
    try {
      const project = await window.scenix.newProject();
      if (!project) return;
      setProjects(previous => previous.some(item => item.id === project.id) ? previous : [...previous, project]);
      activate(project.id);
    } catch (failure) {
      setError(cleanError(failure));
    } finally {
      setChoosing(false);
    }
  }

  function renderSessions({ id, open, floating, close }) {
    return <nav id={id} className={`projects${floating ? ' projects-floating' : ''}`} hidden={!open} aria-label="会话">
      <button type="button" className="secondary new-project" disabled={choosing} onClick={create}>{windows && <Icon name="plus" />}新建对话</button>
      {projects.map(project => <button type="button" key={project.id} aria-current={selection.id === project.id ? 'true' : undefined}
        onClick={() => { close(); activate(project.id); }}>
        <span>{windows && project.id === 'local' && localHeading ? localHeading : project.label}</span>
        {phases.has(project.id) ? <small data-phase={phases.get(project.id)}>{labels[phases.get(project.id)]}</small>
          : windows && <small aria-hidden="true">空闲</small>}
      </button>)}
      {error && <p role="alert">{error}</p>}
    </nav>;
  }

  return <div className={`shell${window.scenix.platform === 'darwin' ? ' mac-window' : ''}`}>
    {projects.length === 0 && <main className="startup">{error ? <p role="alert">{error}</p> : <p>正在打开 Scenix…</p>}</main>}
    {projects.map(project => <section key={project.id} className="project-pane" hidden={selection.id !== project.id} aria-label={project.label}>
      <Workspace setLocalHeading={setLocalHeading} workspaceId={project.id} active={selection.id === project.id} activation={selection.activation}
        wideSessions={wideSessions} toggleWideSessions={() => setWideSessions(open => !open)} renderSessions={renderSessions} />
    </section>)}
  </div>;
}

createRoot(document.getElementById('root')).render(<Startup><App /></Startup>);
