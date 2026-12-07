import { useEffect, useId, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { A2uiSurface } from '@a2ui/react';
import { MessageProcessor } from '@a2ui/web_core/v0_9';
import { Chart, Filter, FilterContext } from './charts.jsx';
import { dashboardId, makeCatalog } from './catalog.mjs';
import { DataPicker, Icon, PrivacyInspector, RuntimeControl, runtimeName, useMedia } from './workbench.jsx';
import './styles.css';

const dataFiles = '.csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function Workspace({ workspaceId, activation, narrowSessions, sessionsOpen, toggleSessions, closeSessionDrawer }) {
  const compactChat = useMedia('(max-width: 1100px)');
  const [wideChat, setWideChat] = useState(true);
  const [overlay, setOverlay] = useState(null);
  const chatOpen = compactChat ? overlay === 'chat' : wideChat;
  const privacyOpen = overlay === 'privacy';
  const seenActivation = useRef(activation);
  const chatId = useId();
  const privacyId = useId();
  const chatButton = useRef(null);
  const privacyButton = useRef(null);
  const [canvasError, setCanvasError] = useState('');
  const [draft, setDraft] = useState('');
  const [restored, setRestored] = useState(false);
  const [samples, setSamples] = useState(true);
  const [sampleError, setSampleError] = useState('');
  const [observation, setObservation] = useState(null);
  const [runtime, setRuntime] = useState(null);
  const composer = useRef(null);

  function applyRuntime(snapshot) {
    setRuntime(previous => previous && previous.revision > snapshot.revision
      ? (snapshot.options && !previous.options ? { ...previous, options: snapshot.options } : previous)
      : { ...previous, ...snapshot });
  }

  async function refreshRuntime() {
    applyRuntime(await window.scenix.request(workspaceId, { kind: 'runtime-status' }));
  }

  async function selectRuntime(runtimeId) {
    const { outcome, snapshot } = await window.scenix.request(workspaceId, {
      kind: 'runtime-select', runtimeId, expectedRevision: runtime.revision,
    });
    applyRuntime(snapshot);
    if (outcome === 'conflict') throw new Error('Runtime 状态已更新，请重新选择。');
    if (outcome === 'unavailable') throw new Error('目标 Runtime 当前不可用。');
  }

  async function confirmRuntime() {
    try {
      const { outcome, snapshot } = await window.scenix.request(workspaceId, {
        kind: 'runtime-confirm', expectedRevision: runtime.revision,
      });
      applyRuntime(snapshot);
      if (outcome === 'conflict') throw new Error('Runtime 状态已更新，请重新确认。');
      setError('');
      composer.current?.focus();
    } catch (failure) { setError(failure.message); }
  }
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

  async function execute(label, operation, reportError = setError) {
    if (lock.current) return;
    lock.current = true;
    setBusy(label);
    reportError('');
    try {
      await operation();
    } catch (failure) {
      reportError(failure.message.replace(/^Error invoking remote method '[^']+': Error: /, ''));
    } finally {
      lock.current = false;
      setBusy('');
    }
  }

  function send(input) {
    return execute('正在回复', async () => {
      const turnId = crypto.randomUUID();
      await window.scenix.request(workspaceId, { ...input, turnId });
      if (input.kind === 'prompt') setDraft(value => value.trim() === input.text ? '' : value);
    });
  }

  function submit(event) {
    event.preventDefault();
    const text = draft.trim();
    if (!restored || !text || lock.current || runtime?.recovery || runtime?.blocked) return;
    void send({ kind: 'prompt', text });
  }

  function importCsv(file) {
    return execute('正在导入数据', async () => {
      setDataset(await window.scenix.importCsv(workspaceId, file));
      setCanvasOpen(false);
      setReplacement(null);
    }, failure => setCanvasError(failure && `${failure} 检查文件后重新导入。`));
  }

  const [processor] = useState(() => new MessageProcessor(
    [makeCatalog(Chart, Filter)],
    action => send({ kind: 'action', action }),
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
      applyRuntime(snapshot.runtime);
      if (snapshot.evidence) setObservation(previous => previous ?? snapshot.evidence);
      applySurfaces(snapshot.surfaces);
      setRestored(true);
    }).catch(failure => setCanvasError(failure.message));
    window.scenix.request(workspaceId, { kind: 'canvas-status' }).then(setHasSavedCanvas, failure => setCanvasError(failure.message));
    window.scenix.request(workspaceId, { kind: 'permission-status' }).then(setTrusted, failure => setError(failure.message));
  }, [workspaceId]);

  useEffect(() => window.scenix.onEvent(event => {
    if (event.workspaceId !== workspaceId) return;
    if (event.type === 'runtime-state') {
      applyRuntime(event.snapshot);
      return;
    }
    if (event.type === 'runtime-evidence') {
      setObservation(event.observation);
      return;
    }
    if (event.type === 'turn-accepted') {
      setTurns(items => [...items, event.turn]);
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
    if (chatOpen) thread.current.scrollTop = thread.current.scrollHeight;
  }, [lastTurn, chatOpen]);

  // Selection changes (including a notification reactivating the current project)
  // reveal an existing request for approval without making any decision for it.
  useEffect(() => {
    if (activation === undefined || activation === seenActivation.current) return;
    seenActivation.current = activation;
    if (!approval) return;
    if (compactChat) {
      closeSessionDrawer();
      setOverlay('chat');
    } else setWideChat(true);
  }, [activation, approval, compactChat]);

  function filter(selection) {
    return execute('正在筛选', async () => {
      const source = await window.scenix.request(workspaceId, { kind: 'filter', surfaceId: dashboardId, selection });
      setDataset(source);
    }, expanded ? setCanvasError : setError);
  }

  function openSavedCanvas() {
    return execute('正在打开 Canvas', async () => {
      const saved = await window.scenix.request(workspaceId, { kind: 'open-canvas' });
      setLayout(saved.layout);
      setDataset(saved.source);
      setCanvasOpen(true);
      setCanvasSaved(true);
    }, setCanvasError);
  }

  function saveCanvas() {
    return execute('正在保存 Canvas', async () => {
      await window.scenix.request(workspaceId, { kind: 'save-canvas', layout });
      setHasSavedCanvas(true);
      setCanvasSaved(true);
    }, setCanvasError);
  }

  function refreshCanvas() {
    return execute('正在刷新 Canvas', async () => {
      const source = replacement
        ? await window.scenix.refreshCsv(workspaceId, replacement)
        : await window.scenix.request(workspaceId, { kind: 'refresh-canvas' });
      setDataset(source);
      setReplacement(null);
    }, setCanvasError);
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
      await window.scenix.request(workspaceId, { kind: 'share-samples', enabled });
      setSamples(enabled);
    }, failure => {
      if (!failure) {
        setSampleError('');
        return;
      }
      const next = /^ENOSPC:/.test(failure) ? '本地磁盘空间不足，释放空间后再切换开关。'
        : /^(EACCES|EPERM|EROFS|EISDIR|ENOTDIR):/.test(failure) ? '本地设置文件无法写入，检查工作台数据目录后再切换开关。'
        : '现有设置仍生效，稍后再切换开关。';
      setSampleError(`样本分享设置未保存。${next}`);
    });
  }

  const dashboard = surfaces.find(surface => surface.id === dashboardId);
  const canImport = restored && !busy;
  const expanded = canvasOpen && dashboard;
  function togglePrivacy() {
    if (!privacyOpen) closeSessionDrawer();
    setOverlay(privacyOpen ? null : 'privacy');
  }
  function closePrivacy() {
    setOverlay(null);
    privacyButton.current?.focus();
  }
  function toggleChat() {
    if (compactChat) {
      if (!chatOpen) closeSessionDrawer();
      setOverlay(chatOpen ? null : 'chat');
    } else {
      setWideChat(!chatOpen);
    }
  }
  function closeChat() {
    if (compactChat) setOverlay(null);
    else setWideChat(false);
    chatButton.current?.focus();
  }

  return (
    <div className="workspace" onDragOver={event => {
      if (event.dataTransfer.types.includes('Files')) event.preventDefault();
    }} onDrop={event => event.preventDefault()}>
      <header className="toolbar">
        <button type="button" className="secondary sessions-toggle" aria-label={sessionsOpen ? '收起会话列表' : '展开会话列表'}
          aria-controls="sessions" aria-expanded={sessionsOpen} onClick={() => {
            if (narrowSessions && !sessionsOpen) setOverlay(null);
            toggleSessions();
          }}><Icon name="sessions" /></button>
        <h1>Scenix</h1>
        <div className="toolbar-actions">
          <RuntimeControl status={runtime} refresh={refreshRuntime} select={selectRuntime} drawerOpen={narrowSessions && sessionsOpen} />
          <button className="secondary privacy-toggle" type="button" ref={privacyButton}
            aria-controls={privacyOpen ? privacyId : undefined} aria-expanded={privacyOpen}
            onClick={togglePrivacy}>已发给模型的内容</button>
          <button className="secondary" type="button" ref={chatButton} aria-controls={chatId}
            aria-expanded={chatOpen} onClick={toggleChat}>对话{approval && <span className="approval-indicator">待审批</span>}</button>
        </div>
      </header>
      <div className={`workspace-body${chatOpen ? ' chat-open' : ''}`}>
        <FilterContext.Provider value={filter}>
          <main className={`canvas canvas-${layout}${dragging ? ' dragging' : ''}`} aria-label="工作台"
            onDragOver={event => {
              if (canImport && event.dataTransfer.types.includes('Files')) setDragging(true);
            }}
            onDragLeave={event => {
              if (!event.relatedTarget || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
            }}
            onDrop={event => {
              event.preventDefault();
              setDragging(false);
              const file = event.dataTransfer.files[0];
              if (file && canImport) void importCsv(file);
            }}>
            <header className="canvas-heading">
              <div>
                <h2>Canvas</h2>
                {dataset && <div className="source"><strong>{dataset.name}</strong><span>{dataset.rowCount.toLocaleString()} 行 · 本地数据</span></div>}
              </div>
              <DataPicker label="导入 CSV" accept={dataFiles} disabled={!canImport} onPick={importCsv}>导入 CSV / Excel</DataPicker>
            </header>
            {canvasError && <p className="data-error" role="alert">{canvasError}</p>}
            {expanded ? (
              <aside aria-label="Canvas" className="expanded-canvas">
                <fieldset className="canvas-controls" disabled={Boolean(busy)}>
                  <label>布局
                    <select aria-label="布局" value={layout} onChange={event => {
                      setLayout(event.target.value);
                      setCanvasSaved(false);
                    }}>
                      <option value="standard">标准</option>
                      <option value="wide">宽屏</option>
                    </select>
                  </label>
                  <DataPicker label="替换 Canvas CSV" accept={dataFiles} disabled={Boolean(busy)} onPick={setReplacement}>
                    {replacement ? '已选择替换文件' : '替换数据文件'}
                  </DataPicker>
                  <button className="secondary" type="button" onClick={refreshCanvas}>刷新</button>
                  <button className="secondary" type="button" onClick={saveCanvas}>保存</button>
                  <button className="secondary" type="button" onClick={() => setCanvasOpen(false)}>收起</button>
                  {canvasSaved && <span className="saved-note">已保存</span>}
                </fieldset>
                <fieldset className="canvas-surface" disabled={Boolean(busy)} data-canvas-surface={dashboard.id}>
                  <A2uiSurface surface={dashboard} />
                </fieldset>
              </aside>
            ) : (
              <section className="canvas-empty">
                <Icon name="file" />
                <h3>{dragging ? '松开以导入数据' : dashboard ? '分析结果已就绪' : dataset ? '数据已导入' : '拖入 CSV 或 Excel'}</h3>
                <p>{busy === '正在导入数据' ? busy : dashboard ? '可将对话中的图表展开到这里。' : dataset ? '在对话中输入问题，查看分析结果。' : '也可以使用「导入 CSV / Excel」选择本地文件。'}</p>
                {dashboard && <button className="secondary" type="button" onClick={() => setCanvasOpen(true)}>查看仪表盘</button>}
                {hasSavedCanvas && <button className="secondary" type="button" disabled={Boolean(busy)} onClick={openSavedCanvas}>打开已保存的 Canvas</button>}
              </section>
            )}
          </main>
          <section className="chat" id={chatId} aria-label="对话栏" hidden={!chatOpen} onKeyDown={event => {
            if (compactChat && event.key === 'Escape') closeChat();
          }}>
            <header className="panel-heading chat-heading">
              <h2>对话</h2>
              <button className="secondary" type="button" onClick={closeChat}>收起对话</button>
            </header>
            <div className="thread" ref={thread} aria-label="对话">
              <div className="conversation">
                {turns.length === 0 && (
                  <section className="empty">
                    <h2>{dataset ? '想从这份数据了解什么？' : '分析工作台'}</h2>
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
                            setCanvasOpen(true);
                            if (compactChat) closeChat();
                          }}>展开到 Canvas</button>
                        )}
                      </fieldset>
                    ))}
                  </section>
                ))}
              </div>
            </div>
            <footer className="composer">
              {trusted && (
                <button className="secondary" type="button" disabled={Boolean(busy)} onClick={() => {
                  void execute('正在恢复审批', () => window.scenix.request(workspaceId, { kind: 'permission-revoke' }));
                }}>恢复逐次审批</button>
              )}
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
              {runtime?.pendingRuntimeId && <p aria-live="polite">正在使用 {runtimeName(runtime.selectedRuntimeId)}／本轮完成后切换到 {runtimeName(runtime.pendingRuntimeId)}</p>}
              {runtime?.recovery && <div><p role="alert">未切换：{runtimeName(runtime.recovery.runtimeId)}{runtime.recovery.reason === 'unavailable' ? ' 已不可用' : ' 切换失败'}。草稿未发送。</p>
                <button type="button" className="secondary" onClick={confirmRuntime}>确认继续使用 {runtimeName(runtime.selectedRuntimeId)}</button></div>}
              {runtime?.blocked && <p role="alert">上一轮未能安全结算。暂不能发送。</p>}
              {error && <p role="alert">{error}</p>}
              <form onSubmit={submit}>
                <textarea ref={composer} aria-label="问题" placeholder="输入问题" maxLength={18000} value={draft}
                  onChange={event => setDraft(event.target.value)} onKeyDown={event => {
                    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) submit(event);
                  }} />
                <button type="submit" disabled={!restored || Boolean(busy) || Boolean(runtime?.recovery || runtime?.blocked) || !draft.trim()}>发送</button>
              </form>
            </footer>
          </section>
          {privacyOpen && (
            <div onKeyDown={event => { if (event.key === 'Escape') closePrivacy(); }}>
              <PrivacyInspector id={privacyId} close={closePrivacy} samples={samples} updateSamples={updateSamples}
                sampleError={sampleError} busy={Boolean(busy)} restored={restored} observation={observation} runtime={runtime} />
            </div>
          )}
        </FilterContext.Provider>
      </div>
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
  const narrowSessions = useMedia('(max-width: 720px)');
  const [wideSessions, setWideSessions] = useState(true);
  const [drawerSessions, setDrawerSessions] = useState(false);
  const sessionsOpen = narrowSessions ? drawerSessions : wideSessions;
  const setSessionsOpen = narrowSessions ? setDrawerSessions : setWideSessions;
  const [projects, setProjects] = useState([]);
  const [selection, setSelection] = useState({ id: 'local', activation: 0 });
  const active = selection.id;
  const [phases, setPhases] = useState(new Map());
  const [error, setError] = useState('');
  const [choosing, setChoosing] = useState(false);
  const rail = useRef(null);
  function focusSessionTrigger() {
    document.querySelector('.project-pane:not([hidden]) .sessions-toggle')?.focus();
  }

  useEffect(() => {
    if (!narrowSessions || !drawerSessions) return;
    rail.current?.querySelector('[aria-current="true"]')?.focus();
    function escape(event) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      setDrawerSessions(false);
      focusSessionTrigger();
    }
    function outside(event) {
      const target = event.target;
      if (rail.current?.contains(target) || target.closest?.('.sessions-toggle')) return;
      setDrawerSessions(false);
      if (document.activeElement === document.body || rail.current?.contains(document.activeElement)) focusSessionTrigger();
    }
    document.addEventListener('keydown', escape);
    document.addEventListener('click', outside);
    return () => {
      document.removeEventListener('keydown', escape);
      document.removeEventListener('click', outside);
    };
  }, [narrowSessions, drawerSessions]);
  useEffect(() => {
    if (narrowSessions && selection.activation) focusSessionTrigger();
  }, [selection]);

  function activate(id) {
    setSelection(previous => ({ id, activation: previous.activation + 1 }));
    setDrawerSessions(false);
    void window.scenix.activate(id);
  }

  useEffect(() => {
    if (!narrowSessions) setDrawerSessions(false);
  }, [narrowSessions]);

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
    <div className={`shell${window.scenix.platform === 'darwin' ? ' mac-window' : ''}${sessionsOpen ? ' sessions-open' : ''}`}>
      <nav ref={rail} id="sessions" className="projects" hidden={!sessionsOpen} aria-label="会话">
        <h2>会话</h2>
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
          <Workspace workspaceId={project.id} activation={active === project.id ? selection.activation : undefined}
            narrowSessions={narrowSessions} sessionsOpen={sessionsOpen} toggleSessions={() => setSessionsOpen(!sessionsOpen)}
            closeSessionDrawer={() => setDrawerSessions(false)} />
        </section>
      ))}
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);
