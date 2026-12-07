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
import { canvasLayout, createCanvasStore, dashboardQuery } from './canvas-store.mjs';
import {
  basicComponents, catalogId, chartApi, coverageNote, dashboardId, dashboardRows, dashboardTree, filterApi, makeCatalog, version,
} from './catalog.mjs';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const unattended = process.env.SCENIX_UNATTENDED_TEST === '1';
if (unattended && process.platform === 'darwin') app.setActivationPolicy('accessory');
const requestSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('prompt'), turnId: z.string(), text: z.string().trim().min(1).max(18000) }),
  z.object({ kind: z.literal('action'), turnId: z.string(), action: A2uiClientActionSchema }),
  z.object({ kind: z.literal('import'), path: z.string() }),
  z.object({ kind: z.literal('filter'), surfaceId: z.literal(dashboardId), selection: z.string().nullable() }),
  z.object({ kind: z.literal('canvas-status') }),
  z.object({ kind: z.literal('open-canvas') }),
  z.object({ kind: z.literal('save-canvas'), layout: canvasLayout }),
  z.object({ kind: z.literal('refresh-canvas'), path: z.string().optional() }),
  z.object({ kind: z.literal('restore') }),
  z.object({ kind: z.literal('pi-status') }),
  z.object({ kind: z.literal('share-samples'), enabled: z.boolean() }),
  z.object({ kind: z.literal('permission-status') }),
  z.object({ kind: z.literal('permission-revoke') }),
  z.object({ kind: z.literal('permission-decision'), id: z.string(), choice: z.enum(['once', 'always', 'deny']) }),
]);

const referenceSchema = z.object({ name: z.string(), rowCount: z.number().int().nonnegative(), path: z.string() });
const historySchema = z.object({
  samples: z.boolean(),
  source: referenceSchema.optional(),
  turns: z.array(z.object({ id: z.string(), question: z.string(), answer: z.string() })),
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

function createWorkspace({ project, queue, getModel, publish }) {
  const csv = createCsvStore(project.folder);
  const home = app.getPath('userData');
  const canvas = createCanvasStore(join(home, project.folder ? `canvas-${project.id}.json` : 'canvas.json'));
  const permissions = createPermissions({ path: join(home, `permissions-${project.id}`), publish });
  const catalog = makeCatalog(chartApi, filterApi);
  let processor = new MessageProcessor([catalog]);
  let agent;
  let activeTurn;
  let activeEntry;
  let unrecoveredA2uiRejection = false;
  let panel;
  let busy = false;
  const historyPath = join(home, `workspace-${project.id}.json`);
  const sessionDir = join(home, 'sessions');
  const sessionPath = join(sessionDir, `${project.id}.jsonl`);
  let history;
  const ready = async () => {
    if (history) return;
    const snapshot = await readLocalJson(historyPath, historySchema, { samples: true, turns: [], surfaces: [] });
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

  async function showDashboard(input) {
    const query = dashboardQuery.parse(input);
    await ensureCsv();
    const { rows, options, total } = await csv.aggregate(query, null, true);
    renderDashboard({
      query,
      options,
      source: csv.source(),
      tree: dashboardTree(query, options, query.title),
      dataModel: { rows, selection: null, note: coverageNote(query, rows.length, total) },
    });
    unrecoveredA2uiRejection = false;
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

  async function exportDashboard() {
    const { dataModel } = openPanel();
    const filename = `scenix-dashboard-${randomUUID().slice(0, 8)}.csv`;
    await permissions.request(`将仪表盘的聚合结果导出到 ${project.label}/${filename}。`);
    if (await realpath(project.folder) !== project.folder) throw new Error('项目文件夹已经变更。');
    const rows = dataModel.rows.map(({ label, value }) => `${csvCell(label)},${value}`);
    await writeFile(join(project.folder, filename), ['类别,数值', ...rows].join('\n') + '\n', { flag: 'wx' });
    return filename;
  }

  async function request(input) {
    const value = requestSchema.parse(input);
    if (value.kind === 'pi-status') {
      try {
        const { model } = await getModel();
        return { state: 'ready', model: model.id, thinking: piThinkingLevel };
      } catch (failure) {
        return { state: failure.code === 'PI_NOT_CONFIGURED' ? 'empty' : 'error' };
      }
    }
    if (value.kind === 'permission-decision') return await permissions.decide(value);
    if (value.kind === 'permission-status') return await permissions.trusted();
    if (value.kind === 'permission-revoke') return await permissions.revoke();
    await (loading ??= ready());
    if (value.kind === 'restore') {
      return {
        samples: history.samples,
        source: history.source && sourceDetails(history.source),
        turns: history.turns,
        surfaces: history.surfaces,
      };
    }
    if (busy) throw new Error('请等待当前操作完成。');
    busy = true;
    try {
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
      if (value.kind === 'canvas-status') return await canvas.exists();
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
      if (value.kind === 'action' && !processor.model.surfacesMap.has(value.action.surfaceId)) {
        throw new Error('这个面板已关闭。');
      }

      const phase = phase => publish({ type: 'phase', phase });
      activeEntry = { id: value.turnId, question: value.kind === 'prompt' ? value.text : '面板操作', answer: '' };
      history.turns.push(activeEntry);
      try {
        await queue.run(async () => {
          phase('running');
          activeTurn = value.turnId;
          await mkdir(sessionDir, { recursive: true, mode: 0o700 });
          agent ??= await openAgent({
            cwd: project.folder ?? cwd,
            binding: await getModel(),
            sessionPath,
            csv: agentCsv,
            render: payload => {
              try {
                renderModelOutput(payload);
              } catch (error) {
                unrecoveredA2uiRejection = true;
                throw error;
              }
            },
            dashboard: showDashboard,
            exportDashboard: project.folder ? exportDashboard : undefined,
            sampleEnabled: () => history.samples,
            onText: delta => {
              activeEntry.answer += delta;
              publish({ type: 'text', turnId: activeTurn, delta });
            },
            onPayload: payload => publish({ type: 'provider-payload', turnId: activeTurn, payload: JSON.stringify(payload, null, 2) }),
            onResponse: status => publish({ type: 'provider-response', status }),
          });
          const prompt = value.kind === 'prompt'
            ? value.text
            : `用户执行了界面操作 ${JSON.stringify(value.action)}。结合当前对话理解这个操作，必要时更新原 surface。`;
          await agent.prompt(prompt);
          const last = agent.messages.at(-1);
          if (last?.role === 'assistant' && last.stopReason === 'error') throw new Error(last.errorMessage);
          // Pi returns tool errors to the model; a normal stop does not mean a chart was produced.
          if (unrecoveredA2uiRejection) throw new Error('未能生成图表，请重试。');
        }, () => phase('queued'));
        phase('complete');
      } catch (error) {
        phase('failed');
        throw error;
      } finally {
        await persist();
      }
    } finally {
      busy = false;
      activeTurn = undefined;
      activeEntry = undefined;
      unrecoveredA2uiRejection = false;
    }
  }

  return {
    request,
    close() {
      permissions.close();
      agent?.dispose();
      return csv.close();
    },
  };
}

app.whenReady().then(async () => {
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
  const getModel = () => binding ??= loadModelBinding().catch(error => {
    binding = undefined;
    throw error;
  });

  function send(event) {
    if (!window.isDestroyed()) window.webContents.send('scenix:event', event);
  }

  function addProject(project) {
    if (projects.has(project.id)) return { id: project.id, label: project.label };
    const workspace = createWorkspace({
      project, queue, getModel,
      publish(event) {
        send({ ...event, workspaceId: project.id });
        const summary = { awaiting: '有一项操作等待审批', complete: '处理完成', failed: '处理失败' };
        if (!unattended && event.type === 'phase' && project.id !== active && summary[event.phase] && Notification.isSupported()) {
          const notification = new Notification({ title: `Scenix · ${project.label}`, body: summary[event.phase] });
          notification.on('click', () => {
            window.show();
            send({ type: 'activate', workspaceId: project.id });
          });
          notification.show();
        }
      },
    });
    projects.set(project.id, workspace);
    return { id: project.id, label: project.label };
  }

  function getWorkspace(event, id) {
    if (event.sender !== window.webContents || !projects.has(id)) throw new Error('未知的项目会话。');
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
