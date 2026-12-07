import { app, BrowserWindow, dialog, ipcMain, Notification } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { A2uiClientActionSchema, A2uiMessageListSchema, MessageProcessor } from '@a2ui/web_core/v0_9';
import { z } from 'zod';
import { loadModelBinding, openAgent, piThinkingLevel } from './agent.mjs';
import { createPermissions, createRunQueue } from './project-runtime.mjs';
import { createCsvStore } from './csv-store.mjs';
import { readLocalJson, writeLocalJson } from './local-json.mjs';
import { canvasLayout, createCanvasStore, dashboardQuery, sourceReference } from './canvas-store.mjs';
import { createRuntimeState, initialRuntime, runtimeDocument } from './runtime-state.mjs';
import { buildHandoff, canvasAnalysisKey, canvasClarification, createEvidence, summaryDocument, summarySchema, turnFact } from './handoff.mjs';
import {
  basicComponents, catalogId, chartApi, coverageNote, dashboardId, dashboardRows, dashboardTree, filterApi, makeCatalog, version,
} from './catalog.mjs';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const unattended = process.env.SCENIX_UNATTENDED_TEST === '1';
if (unattended && process.platform === 'darwin') app.setActivationPolicy('accessory');
const requestSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('prompt'), turnId: z.string().uuid(), text: z.string().trim().min(1).max(18000) }),
  z.strictObject({ kind: z.literal('action'), turnId: z.string().uuid(), action: A2uiClientActionSchema }),
  z.object({ kind: z.literal('import'), path: z.string() }),
  z.object({ kind: z.literal('filter'), surfaceId: z.literal(dashboardId), selection: z.string().nullable() }),
  z.object({ kind: z.literal('canvas-status') }),
  z.object({ kind: z.literal('open-canvas') }),
  z.object({ kind: z.literal('save-canvas'), layout: canvasLayout }),
  z.object({ kind: z.literal('refresh-canvas'), path: z.string().optional() }),
  z.strictObject({ kind: z.literal('restore') }),
  z.strictObject({ kind: z.literal('runtime-status') }),
  z.strictObject({ kind: z.literal('runtime-select'), runtimeId: z.enum(['pi', 'codex', 'fixture-cli']), expectedRevision: z.number().int().nonnegative() }),
  z.strictObject({ kind: z.literal('runtime-confirm'), expectedRevision: z.number().int().nonnegative() }),
  z.object({ kind: z.literal('pi-status') }),
  z.object({ kind: z.literal('share-samples'), enabled: z.boolean() }),
  z.object({ kind: z.literal('permission-status') }),
  z.object({ kind: z.literal('permission-revoke') }),
  z.strictObject({ kind: z.literal('permission-decision'), id: z.string().uuid(), choice: z.enum(['once', 'always', 'deny']) }),
]);

const historySchema = z.object({
  samples: z.boolean(),
  source: sourceReference.optional(),
  turns: z.array(z.object({ id: z.string(), question: z.string(), answer: z.string(), fact: turnFact.optional() })),
  surfaces: z.array(z.object({ turnId: z.string(), messages: A2uiMessageListSchema })),
});
const projectListSchema = z.array(z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  label: z.string(),
  folder: z.string(),
}));

function sourceDetails({ name, rowCount }) {
  return { name, rowCount };
}

function csvCell(value) {
  const cell = /^[=+@\-\t\r]/.test(value) ? "'" + value : value;
  return '"' + cell.replaceAll('"', '""') + '"';
}

function createWorkspace({ project, queue, getModel, controlledCli, publish }) {
  const csv = createCsvStore(project.folder);
  const home = app.getPath('userData');
  const canvas = createCanvasStore(join(home, project.folder ? `canvas-${project.id}.json` : 'canvas.json'));
  const catalog = makeCatalog(chartApi, filterApi);
  let processor = new MessageProcessor([catalog]);
  let runtime;
  let activeLease;
  let activeTurn;
  let activeAgent;
  let activeEntry;
  let panel;
  let closed = false;
  const gates = new Map();
  const evidence = createEvidence(observation => publish({ type: 'runtime-evidence', observation }));
  const historyPath = join(home, `workspace-${project.id}.json`);
  const runtimePath = join(home, `runtime-${project.id}.json`);
  const summaryPath = join(home, `handoff-${project.id}.json`);
  const sessionDir = join(home, 'sessions');
  let history;
  // The only approved product binding on this baseline is in-process Pi. Installed
  // CLI executables are not evidence of a safe, configured Scenix binding.
  async function piStatus() {
    try {
      const { model } = await getModel();
      return { state: 'ready', model: model.id, thinking: piThinkingLevel };
    } catch (failure) {
      return { state: failure.code === 'PI_NOT_CONFIGURED' ? 'empty' : 'error' };
    }
  }
  const available = async id => id === 'pi' ? (await piStatus()).state === 'ready'
    : id === controlledCli?.id && controlledCli.available();
  async function status() {
    const pi = await piStatus();
    return { ...runtime.snapshot(), options: [
      { id: 'pi', label: 'Pi', ...pi, available: pi.state === 'ready' },
      { id: 'codex', label: 'Codex', available: false },
      ...(controlledCli ? [{ id: controlledCli.id, label: controlledCli.label, available: controlledCli.available() }] : []),
    ] };
  }
  function permissionGate(binding = runtime.snapshot()) {
    const { bindingEpoch, runtimeId = binding.selectedRuntimeId } = binding;
    const key = runtimeId === 'pi' && bindingEpoch === 0 ? '' : `-${runtimeId}-${bindingEpoch}`;
    if (!gates.has(key)) gates.set(key, createPermissions({
      path: join(home, `permissions-${project.id}${key}`),
      current: owner => !closed && runtime.current(owner),
      publish(event) {
        if (event.type === 'phase' && activeLease) runtime.setPhase(activeLease, event.phase);
        publish(event);
      },
    }));
    return gates.get(key);
  }
  const ready = async () => {
    if (history) return;
    const snapshot = await readLocalJson(historyPath, historySchema, { samples: true, turns: [], surfaces: [] });
    const stored = await readLocalJson(runtimePath, runtimeDocument, { ...initialRuntime, hasContext: snapshot.turns.length > 0 });
    runtime = createRuntimeState({ workspaceId: project.id, stored, available, seen: snapshot.turns.map(turn => turn.id),
      save: value => writeLocalJson(runtimePath, value),
      publish: snapshot => publish({ type: 'runtime-state', revision: snapshot.revision, snapshot }) });
    for (const batch of snapshot.surfaces) processor.processMessages(batch.messages);
    history = snapshot;
  };
  let loading;
  const persist = () => writeLocalJson(historyPath, history);

  let openingCsv;
  async function ensureCsv() {
    const path = history.source?.path;
    if (!path || csv.source()?.path === path) return;
    openingCsv ??= csv.import(path).then(({ source }) => {
      history.source = source;
    }).finally(() => {
      openingCsv = undefined;
    });
    await openingCsv;
  }

  const agentCsv = {
    async describe() {
      await ensureCsv();
      return csv.describe();
    },
    sample: () => csv.sample(),
  };

  function renderModelOutput(payload) {
    const messages = A2uiMessageListSchema.parse(payload);
    for (const message of messages) {
      const update = message.createSurface ?? message.updateComponents ?? message.updateDataModel ?? message.deleteSurface;
      if (message.version !== version || update.surfaceId === dashboardId) {
        throw new Error('请使用 v0.9 界面消息。CSV 面板通过 csv_dashboard 更新。');
      }
      if (message.updateComponents?.components.some(component => !basicComponents.includes(component.component))) {
        throw new Error('请使用 Column、Row、Text 或 Button。');
      }
    }

    try {
      processor.processMessages(messages);
    } catch (error) {
      processor = new MessageProcessor([catalog]);
      for (const batch of history.surfaces) processor.processMessages(batch.messages);
      throw error;
    }
    history.surfaces.push({ turnId: activeTurn, messages });
    publish({ type: 'surface', turnId: activeTurn, messages });
  }

  function renderDashboard(next, { dataOnly = false } = {}) {
    const messages = [];
    if (!panel) messages.push({ version, createSurface: { surfaceId: dashboardId, catalogId } });
    if (!dataOnly) messages.push(next.tree);
    messages.push(dashboardRows(next.dataModel.rows, next.dataModel.selection, next.dataModel.note));
    panel = next;
    publish({ type: 'surface', turnId: activeTurn, messages });
  }

  async function showDashboard(input, preserveFilter = false) {
    const query = dashboardQuery.parse(input);
    await ensureCsv();
    const selection = preserveFilter && panel?.source.path === csv.source()?.path && panel?.query.filterColumn === query.filterColumn
      ? panel?.dataModel.selection ?? null : null;
    const { rows, options, total, selection: appliedSelection } = await csv.aggregate(query, selection, true);
    renderDashboard({
      query,
      options,
      source: csv.source(),
      tree: dashboardTree(query, options, query.title),
      dataModel: { rows, selection: appliedSelection, note: coverageNote(query, rows.length, total) },
    });
    if (activeEntry) activeEntry.fact = {
      workspaceId: project.id, completed: 'updated-canvas', analysisKey: canvasAnalysisKey(csv.source(), query),
    };
    return rows.length;
  }

  function openPanel() {
    if (!panel) throw new Error('请先生成或打开仪表盘。');
    return panel;
  }

  async function refreshCsv(path, selection) {
    const { query } = openPanel();
    const { source, projection } = await csv.import(path, query, selection);
    const { rows, options } = projection;
    renderDashboard({
      query,
      source,
      options,
      tree: dashboardTree(query, options, query.title),
      dataModel: { rows, selection: projection.selection, note: coverageNote(query, rows.length, projection.total) },
    });
    history.source = source;
    await persist();
    return sourceDetails(source);
  }

  async function setFilter({ selection }) {
    const activePanel = openPanel();
    if (selection !== null && !activePanel.options.includes(selection)) {
      throw new Error('无法应用这个筛选值。');
    }
    if (csv.source()?.path !== activePanel.source.path) {
      return await refreshCsv(activePanel.source.path, selection);
    }
    const { rows, total } = await csv.aggregate(activePanel.query, selection);
    const note = coverageNote(activePanel.query, rows.length, total);
    renderDashboard({ ...activePanel, dataModel: { rows, selection, note } }, { dataOnly: true });
    return sourceDetails(activePanel.source);
  }

  async function exportDashboard(lease) {
    const { dataModel } = openPanel();
    const filename = `scenix-dashboard-${randomUUID().slice(0, 8)}.csv`;
    await permissionGate(lease).request(`将仪表盘的聚合结果导出到 ${project.label}/${filename}。`, lease);
    if (closed || !runtime.current(lease)) throw new Error('会话已关闭。');
    if (await realpath(project.folder) !== project.folder) throw new Error('项目文件夹已经变更。');
    const rows = dataModel.rows.map(({ label, value }) => `${csvCell(label)},${value}`);
    await writeFile(join(project.folder, filename), ['类别,数值', ...rows].join('\n') + '\n', { flag: 'wx' });
    return filename;
  }

  async function request(input) {
    const value = requestSchema.parse(input);
    if (value.kind === 'pi-status') return await piStatus();
    await (loading ??= ready());
    if (value.kind === 'runtime-status') return await status();
    if (value.kind === 'runtime-select') return await runtime.select(value.runtimeId, value.expectedRevision);
    if (value.kind === 'runtime-confirm') return await runtime.confirm(value.expectedRevision);
    if (value.kind === 'permission-decision') {
      if (!activeLease) throw new Error('这项操作已结束。');
      return await permissionGate(activeLease).decide(value);
    }
    if (value.kind === 'permission-status') return await permissionGate().trusted();
    if (value.kind === 'canvas-status') return await canvas.exists();
    if (value.kind === 'restore') {
      return {
        samples: history.samples,
        source: history.source && sourceDetails(history.source),
        turns: history.turns.map(({ id, question, answer }) => ({ id, question, answer })),
        surfaces: history.surfaces,
        runtime: await status(),
        evidence: evidence.snapshot(),
      };
    }
    if (value.kind === 'prompt' || value.kind === 'action') return await runTurn(value);
    await runtime.beginLocal();
    try {
      if (value.kind === 'permission-revoke') return await permissionGate().revoke();
      if (value.kind === 'share-samples') {
        await writeLocalJson(historyPath, { ...history, samples: value.enabled });
        history.samples = value.enabled;
        return;
      }
      if (value.kind === 'import') {
        const { source } = await csv.import(value.path);
        if (panel) {
          panel = undefined;
          publish({ type: 'surface', messages: [{ version, deleteSurface: { surfaceId: dashboardId } }] });
        }
        history.source = source;
        await persist();
        return sourceDetails(source);
      }
      if (value.kind === 'open-canvas') {
        const { format, layout, ...snapshot } = await canvas.load();
        await writeLocalJson(historyPath, { ...history, source: snapshot.source });
        history.source = snapshot.source;
        renderDashboard(snapshot);
        return { layout, source: sourceDetails(snapshot.source) };
      }
      if (value.kind === 'save-canvas') {
        return await canvas.save({ ...openPanel(), format: 1, layout: value.layout });
      }
      if (value.kind === 'refresh-canvas') {
        const activePanel = openPanel();
        return await refreshCsv(value.path ?? activePanel.source.path, activePanel.dataModel.selection);
      }
      if (value.kind === 'filter') return await setFilter(value);
    } finally {
      await runtime.finishLocal();
    }
  }

  async function runTurn(value) {
    if (value.kind === 'action' && !processor.model.surfacesMap.has(value.action.surfaceId)) throw new Error('这个面板已关闭。');
    const lease = await runtime.begin(value.turnId, value.kind);
    activeLease = lease;
    let callbacksOpen = true;
    const owns = () => !closed && runtime.current(lease);
    const current = () => callbacksOpen && owns();
    const phase = phase => {
      runtime.setPhase(lease, phase);
      publish({ type: 'phase', phase });
    };
    const entry = { id: lease.turnId, question: value.kind === 'prompt' ? value.text : '面板操作', answer: '' };
    activeEntry = entry;
    history.turns.push(entry);
    publish({ type: 'turn-accepted', turn: { ...entry } });
    let success = false;
    let summary;
    try {
      await queue.run(async () => {
        if (!current() || !(await available(lease.runtimeId)) || !current()) throw new Error('选中的 Runtime 已不可用。');
        phase('running');
        activeTurn = lease.turnId;
        await mkdir(sessionDir, { recursive: true, mode: 0o700 });
        const native = runtime.nativeSessionTurn(lease);
        const filename = native ? `${project.id}-${lease.bindingEpoch}-${native}.jsonl` : `${project.id}.jsonl`;
        let handoff;
        let analysisKey;
        if (runtime.snapshot().handoffNeeded) {
          const saved = await readLocalJson(summaryPath, summaryDocument, null);
          let columns = [];
          if (panel && history.source?.path === panel.source.path) {
            // A restored Canvas has persisted rows but no in-memory database yet.
            // Load its actual source through the same project-bound CSV store.
            const profile = await agentCsv.describe().catch(() => null);
            if (profile && csv.source()?.path === panel.source.path) {
              columns = profile.columns;
              analysisKey = canvasAnalysisKey(csv.source(), panel.query);
            }
          }
          handoff = buildHandoff({ workspaceId: project.id, analysisKey, columns, panel,
            turns: history.turns.map(turn => turn.fact).filter(Boolean), summary: saved });
        }
        const guarded = handler => (...args) => {
          if (!current() || (handoff && !summary)) throw new Error('本轮交接尚未整理或已结束。');
          return handler(...args);
        };
        const canvasUnavailable = Boolean(panel && handoff && !handoff.canvas);
        const needsCanvas = handler => guarded((...args) => {
          if (canvasUnavailable) throw new Error(canvasClarification);
          return handler(...args);
        });
        const adapter = {
          cwd: project.folder ?? cwd, sessionPath: join(sessionDir, filename),
          csv: { describe: guarded(agentCsv.describe), sample: guarded(() => history.samples ? agentCsv.sample() : []) },
          render: guarded(renderModelOutput), dashboard: needsCanvas(input => showDashboard(input, Boolean(handoff))),
          exportDashboard: project.folder ? needsCanvas(() => exportDashboard(lease)) : undefined,
          sampleEnabled: () => history.samples, handoff, current, canvasUnavailable,
          acceptSummary: input => {
            if (!current() || !handoff || summary) throw new Error('本轮不接收交接摘要。');
            const parsed = summarySchema.parse(input);
            if (parsed.completed === 'updated-canvas' && !handoff.canvas) throw new Error('没有可验证的旧 Canvas。');
            summary = { ...parsed, workspaceId: project.id, analysisKey };
          },
          onText: delta => {
            if (!current()) return;
            entry.answer += delta;
            publish({ type: 'text', turnId: lease.turnId, delta });
          },
        };
        if (lease.runtimeId === 'pi') {
          activeAgent = await openAgent({ ...adapter, binding: await getModel(),
            onPayload: payload => evidence.record(lease, 'provider', payload),
            onResponse: (requestId, status) => evidence.response(lease, requestId, status),
          });
        } else if (lease.runtimeId === controlledCli?.id && controlledCli.available()) {
          activeAgent = await controlledCli.open({ ...adapter,
            onCliInput: payload => { if (current()) evidence.record(lease, 'cli', payload); },
          });
        } else throw new Error('选中的 Runtime 已不可用。');
        if (!current()) throw new Error('会话已关闭。');
        const prompt = value.kind === 'prompt' ? value.text
          : `用户执行了界面操作 ${JSON.stringify(value.action)}。结合当前对话理解这个操作，必要时更新原 surface。`;
        await activeAgent.prompt(prompt);
        if (handoff && !summary) throw new Error('Runtime 未完成本轮交接整理，请重新提交。');
      }, () => phase('queued'));
      success = true;
    } finally {
      // Do not settle the binding while its tool or approval is still live.
      let persisted = false;
      callbacksOpen = false;
      try {
        if (!success) delete entry.fact;
        activeAgent?.dispose();
        if (permissionGate(lease).pending) throw new Error('旧轮仍有未结算的审批。');
        await persist();
        if (success && summary && owns()) await writeLocalJson(summaryPath, summary);
        persisted = true;
      } finally {
        activeAgent = undefined;
        activeTurn = undefined;
        activeEntry = undefined;
        activeLease = undefined;
        if (owns()) {
          if (persisted) await runtime.finish(lease, success);
          else runtime.failClosed(lease);
          publish({ type: 'phase', phase: success && persisted ? 'complete' : 'failed' });
        }
      }
    }
  }

  return {
    request,
    close() {
      closed = true;
      for (const gate of gates.values()) gate.close();
      activeAgent?.dispose();
      return csv.close();
    },
  };
}

app.whenReady().then(async () => {
  const controlled = !app.isPackaged && unattended && process.env.SCENIX_TEST_CONTROLLED_RUNTIME === '1' &&
    process.env.SCENIX_PROVIDER === 'fixture' && process.env.SCENIX_MODEL === 'fixture'
    ? (await import('../test/controlled-runtime.mjs')).createControlledRuntime() : undefined;
  if (controlled) globalThis.__scenixTestRuntime = controlled.controls;
  const window = new BrowserWindow({
    width: 1280,
    height: 790,
    ...(process.platform === 'darwin' && { titleBarStyle: 'hiddenInset' }),
    minWidth: 430,
    minHeight: 580,
    show: !unattended,
    focusable: !unattended,
    webPreferences: {
      preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)),
      contextIsolation: true,
      sandbox: true,
      focusOnNavigation: !unattended,
      disableWakeLocks: unattended,
      backgroundThrottling: !unattended,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  const projects = new Map();
  const projectPath = join(app.getPath('userData'), 'projects.json');
  const remembered = await readLocalJson(projectPath, projectListSchema, []);
  const queue = createRunQueue(3);
  let active = 'local';
  let binding;
  const getModel = () => binding ??= loadModelBinding().then(value => {
    if (controlled && (value.model.provider !== 'fixture' || new URL(value.model.baseUrl).hostname !== '127.0.0.1')) {
      throw new Error('Controlled runtime requires the loopback Pi fixture.');
    }
    return value;
  }).catch(error => {
    binding = undefined;
    throw error;
  });

  function send(event) {
    if (!window.isDestroyed()) window.webContents.send('scenix:event', event);
  }

  function addProject(project) {
    if (projects.has(project.id)) return { id: project.id, label: project.label };
    const workspace = createWorkspace({
      project, queue, getModel, controlledCli: controlled?.cli,
      publish(event) {
        send({ ...event, workspaceId: project.id });
        const summary = { awaiting: '有一项操作等待审批', complete: '处理完成', failed: '处理失败' };
        if (event.type !== 'phase' || project.id === active || !summary[event.phase]) return;
        const activate = () => {
          if (window.isDestroyed()) return;
          if (!unattended) window.show();
          send({ type: 'activate', workspaceId: project.id });
        };
        if (controlled) controlled.notify(project.label, event.phase, activate);
        else if (!unattended && Notification.isSupported()) {
          const notification = new Notification({ title: `Scenix · ${project.label}`, body: summary[event.phase] });
          notification.on('click', activate);
          notification.show();
        }
      },
    });
    projects.set(project.id, workspace);
    return { id: project.id, label: project.label };
  }

  function getWorkspace(event, id) {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || !projects.has(id)) {
      throw new Error('未知的项目会话。');
    }
    return projects.get(id);
  }

  addProject({ id: 'local', label: '当前会话' });
  for (const project of remembered) addProject(project);
  ipcMain.handle('scenix:projects', event => {
    getWorkspace(event, active);
    return [{ id: 'local', label: '当前会话' }, ...remembered.map(({ id, label }) => ({ id, label }))];
  });
  ipcMain.handle('scenix:request', (event, id, input) => getWorkspace(event, id).request(input));
  ipcMain.handle('scenix:activate', (event, id) => {
    getWorkspace(event, id);
    active = id;
  });
  ipcMain.handle('scenix:project', async event => {
    getWorkspace(event, active);
    const result = await dialog.showOpenDialog(window, { title: '选择项目文件夹', properties: ['openDirectory'] });
    if (result.canceled) return null;
    const folder = await realpath(result.filePaths[0]);
    const id = createHash('sha256').update(folder).digest('hex');
    const project = { id, label: basename(folder) || folder, folder };
    if (!projects.has(id)) {
      await writeLocalJson(projectPath, [...remembered, project]);
      remembered.push(project);
    }
    return addProject(project);
  });
  window.on('closed', () => {
    for (const channel of ['scenix:request', 'scenix:activate', 'scenix:project', 'scenix:projects']) ipcMain.removeHandler(channel);
    queue.close();
    for (const workspace of projects.values()) void workspace.close();
  });
  await window.loadFile(fileURLToPath(new URL('../index.html', import.meta.url)));
});
app.on('window-all-closed', () => app.quit());
