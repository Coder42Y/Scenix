import { app, BrowserWindow, dialog, ipcMain, nativeTheme, Notification, safeStorage, shell } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { A2uiClientActionSchema, A2uiMessageListSchema, MessageProcessor } from '@a2ui/web_core/v0_9';
import { z } from 'zod';
import { loadFixtureBinding, openAgent } from './agent.mjs';
import { registeredRootIdentity } from './read-policy.mjs';
import { createPermissions, createRunQueue, writeApprovedExport } from './project-runtime.mjs';
import { notifyWorkspacePhase } from './workspace-notifications.mjs';
import { createCsvStore, staleCanvasSource } from './csv-store.mjs';
import { CsvError } from './csv-runtime.mjs';
import { createRuntimeDiscoveryHandler, discoverRuntimes, requireAppFrame } from './runtime-discovery.mjs';
import { createOnboarding } from './onboarding.mjs';
import { createBuiltinOnboarding } from './builtin-onboarding.mjs';
import { createCredentialStore } from './credential-store.mjs';
import { startToolServer } from './mcp-server.mjs';
import { openCliWorkspace } from './workspace-runtime.mjs';
import { buildDashboardHandoff, canvasAnalysisKey, createHandoffSummaryStore, resolveCodexPolicy, turnFactSchema } from './runtimes/codex-handoff.mjs';
import { readLocalJson, writeLocalJson } from './local-json.mjs';
import { canvasLayout, createCanvasStore, dashboardQuery, dashboardSnapshot } from './canvas-store.mjs';
import { basicComponents, chartApi, coverageNote, dashboardId, dashboardTree, filterApi, makeCatalog, version } from './catalog.mjs';

const unattended = process.env.SCENIX_UNATTENDED_TEST === '1';
// Match the Start menu shortcut so Windows routes notifications to Scenix.
if (process.platform === 'win32') app.setAppUserModelId('com.coder42y.scenix');
if (unattended && process.platform === 'darwin') app.setActivationPolicy('accessory');
const requestSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('prompt'), turnId: z.string(), text: z.string().trim().min(1).max(18000) }),
  z.object({ kind: z.literal('action'), turnId: z.string(), action: A2uiClientActionSchema }),
  z.object({ kind: z.literal('import'), path: z.string() }),
  z.object({ kind: z.literal('filter'), artifactId: z.string(), selection: z.string().nullable() }),
  z.object({ kind: z.literal('canvas-status') }),
  z.object({ kind: z.literal('open-canvas') }),
  z.object({ kind: z.literal('save-canvas'), artifactId: z.string(), layout: canvasLayout }),
  z.object({ kind: z.literal('refresh-canvas'), artifactId: z.string(), path: z.string().optional() }),
  z.object({ kind: z.literal('export-artifact'), artifactId: z.string() }),
  z.object({ kind: z.literal('restore') }),
  z.object({ kind: z.literal('runtime-options') }),
  z.object({ kind: z.literal('runtime-choice'), id: z.string().max(40), model: z.string().max(200), effort: z.string().max(20) }).strict(),
  z.object({ kind: z.literal('share-samples'), enabled: z.boolean() }),
  z.object({ kind: z.literal('permission-status') }),
  z.object({ kind: z.literal('permission-revoke'), scope: z.string().uuid().optional() }),
  z.object({ kind: z.literal('permission-decision'), id: z.string(), choice: z.enum(['once', 'always', 'deny']) }),
]);

const referenceSchema = dashboardSnapshot.shape.source;
const historySchema = z.object({
  samples: z.boolean(),
  source: referenceSchema.optional(),
  turns: z.array(z.object({ id: z.string(), question: z.string(), answer: z.string(), fact: turnFactSchema.optional().catch(undefined) })),
  surfaces: z.array(z.object({ turnId: z.string(), messages: A2uiMessageListSchema })),
  artifacts: z.array(z.object({ id: z.string(), turnId: z.string(), snapshot: dashboardSnapshot })).default([]),
});
const projectListSchema = z.array(z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  label: z.string(),
  folder: z.string(),
  folderIdentity: z.string().max(128).regex(/^\d+:\d+:\d+$/).optional().catch(undefined),
}));

function sourceDetails({ name, rowCount }) {
  return { name, rowCount };
}

function csvCell(value) {
  const cell = /^[=+@\-\t\r]/.test(value) ? "'" + value : value;
  return '"' + cell.replaceAll('"', '""') + '"';
}

function artifactView({ id, turnId, snapshot }, version) {
  const { query, source, tree, dataModel } = snapshot;
  return { id, turnId, version, title: query.title, source: sourceDetails(source), tree, dataModel,
    ...(process.platform === 'win32' && { dimension: query.dimension, metric: query.metric, aggregation: query.aggregation }),
  };
}

function rowsCsv({ rows }) {
  return ['类别,数值', ...rows.map(({ label, value }) => `${csvCell(label)},${value}`)].join('\n') + '\n';
}

function createWorkspace({ project, queue, getBinding, runtimeChoices, builtin, getServer, isolatedCodex, codexAllowed, publish, saveExport }) {
  const csv = createCsvStore(project.folder);
  const home = app.getPath('userData');
  const canvas = createCanvasStore(join(home, project.folder ? `canvas-${project.id}.json` : 'canvas.json'));
  const permissions = createPermissions({ path: join(home, `permissions-${project.id}`), publish });
  const catalog = makeCatalog(chartApi, filterApi);
  let processor = new MessageProcessor([catalog]);
  const agents = new Map();
  let selection;
  let queuedSelection;
  let needsExplicitPrompt = false;
  let pendingCodexHandoff = false;
  let activeTurn;
  let revocableScope;
  let activeEntry;
  let a2uiRejected = false;
  let dashboardShownThisTurn = false;
  let latestId;
  let savedArtifact;
  let busy = false;
  const historyPath = join(home, `workspace-${project.id}.json`);
  const summaryStore = createHandoffSummaryStore(join(home, `handoff-${project.id}.json`));
  const sessionDir = join(home, 'sessions');
  const sessionPath = join(sessionDir, `${project.id}.jsonl`);
  let history;
  const ready = async () => {
    if (history) return;
    const snapshot = await readLocalJson(historyPath, historySchema, { samples: true, turns: [], surfaces: [], artifacts: [] });
    for (const batch of snapshot.surfaces) processor.processMessages(batch.messages);
    latestId = snapshot.artifacts.findLast(item => item.snapshot.source.path === snapshot.source?.path)?.id;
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
    }).catch(() => {
      throw new CsvError('无法重新打开数据文件。请检查文件是否可读，或重新导入。');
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
    // Clear an earlier rejection only after a nonempty retry actually renders.
    if (messages.length > 0) a2uiRejected = false;
  }

  function artifactFor(id) {
    const artifact = (id === savedArtifact?.id ? savedArtifact : undefined)
      ?? history.artifacts.find(item => item.id === id);
    if (!artifact) throw new Error('请先生成或打开仪表盘。');
    return artifact;
  }

  async function updateArtifact(artifact, next, source = history.source) {
    const previous = artifact.snapshot;
    const previousSource = history.source;
    artifact.snapshot = next;
    history.source = source;
    try {
      if (artifact !== savedArtifact || source !== previousSource) await persist();
    } catch (error) {
      artifact.snapshot = previous;
      history.source = previousSource;
      throw error;
    }
    const index = history.artifacts.indexOf(artifact);
    publish({ type: 'artifact', artifact: artifactView(artifact, index < 0 ? null : index + 1) });
  }

  async function showDashboard(input) {
    const turnId = activeTurn;
    publish({ type: 'artifact-progress', turnId, status: 'loading' });
    try {
      const query = dashboardQuery.parse(input);
      await ensureCsv();
      const { rows, options, total } = await csv.aggregate(query, null, true);
      const artifact = { id: randomUUID(), turnId, snapshot: {
        query, options, source: csv.source(), tree: dashboardTree(query, options, query.title),
        dataModel: { rows, selection: null, note: coverageNote(query, rows.length, total) },
      } };
      history.artifacts.push(artifact);
      latestId = artifact.id;
      publish({ type: 'artifact', artifact: artifactView(artifact, history.artifacts.length) });
      dashboardShownThisTurn = true;
      return rows.length;
    } catch (error) {
      publish({ type: 'artifact-progress', turnId, status: 'error', error: error.message });
      throw error;
    }
  }

  async function refreshCsv(artifact, path) {
    const { query, source: original, dataModel } = artifact.snapshot;
    const { source, projection } = await csv.import(path ?? original.path, query, dataModel.selection);
    const { rows, options } = projection;
    await updateArtifact(artifact, {
      query, source, options, tree: dashboardTree(query, options, query.title),
      dataModel: { rows, selection: projection.selection, note: coverageNote(query, rows.length, projection.total) },
    }, source);
    latestId = artifact.id;
    return sourceDetails(source);
  }

  async function setFilter({ artifactId, selection }) {
    const artifact = artifactFor(artifactId);
    const snapshot = artifact.snapshot;
    const current = csv.source();
    const useCurrent = current?.path === snapshot.source.path;
    if (!snapshot.source.stamp || (useCurrent && current.stamp !== snapshot.source.stamp)) throw staleCanvasSource();
    if (selection !== null && !snapshot.options.includes(selection)) {
      throw new Error('无法应用这个筛选值。');
    }
    const temporary = useCurrent ? null : createCsvStore(project.folder);
    try {
      // Verify the temporary import's stamp before running the saved query against it.
      if (temporary) await temporary.import(snapshot.source.path, undefined, null, { expectedStamp: snapshot.source.stamp });
      const result = await (temporary ?? csv).aggregate(snapshot.query, selection, Boolean(temporary));
      await updateArtifact(artifact, { ...snapshot, dataModel: {
        rows: result.rows,
        selection: temporary ? result.selection : selection,
        note: coverageNote(snapshot.query, result.rows.length, result.total),
      } });
    } finally {
      await temporary?.close();
    }
  }

  function exportDashboard(signal, checkActive, onceOnly, onDeny) {
    const { dataModel } = artifactFor(latestId).snapshot;
    const filename = `scenix-dashboard-${randomUUID().slice(0, 8)}.csv`;
    return writeApprovedExport({ permissions, project, filename, contents: () => rowsCsv(dataModel), signal, checkActive, onceOnly, onDeny });
  }

  function setRevocableScope(scope) {
    if (scope === revocableScope) return;
    revocableScope = scope;
    publish({ type: 'permission-scope', scope: scope ?? null });
  }

  function verifiedHandoff() {
    const source = csv.source();
    const snapshot = latestId && artifactFor(latestId).snapshot;
    // Compare the current import's revision, not just a persisted path.
    if (!source?.stamp || history.source !== source || snapshot?.source.stamp !== source.stamp) return { version: 1 };
    return buildDashboardHandoff({ query: snapshot.query, columns: csv.describe().columns, stamp: source.stamp });
  }

  const runtimeState = () => ({ selection, queuedSelection });
  const publishRuntime = () => publish({ type: 'runtime-selection', ...runtimeState() });
  const sameSelection = (left, right) => left?.id === right.id && left.model === right.model && left.effort === right.effort;

  function applySelection(next) {
    if (selection?.id !== next.id) {
      needsExplicitPrompt = true;
      pendingCodexHandoff = Boolean(isolatedCodex && next.id === 'codex' &&
        (selection?.id === 'builtin' || selection?.id === 'fixture'));
    }
    selection = next;
  }

  async function request(input) {
    const value = requestSchema.parse(input);
    if (value.kind === 'permission-decision') return await permissions.decide(value);
    if (value.kind === 'permission-status') return await permissions.trusted();
    if (value.kind === 'permission-revoke') {
      // Project policy requests can arrive after a different turn has started.
      if (value.scope === undefined) return await permissions.revoke();
      if (value.scope !== revocableScope) throw new Error('这项操作已结束。');
      agents.get('codex')?.revoke();
      setRevocableScope(undefined);
      // Stop before any async trust change. In ask there is nothing to persist.
      if (await permissions.trusted()) await permissions.revoke();
      return;
    }
    const choices = runtimeChoices();
    selection ??= choices[0];
    if (value.kind === 'runtime-options') {
      const options = await Promise.all(choices.map(async item => {
        const binding = getBinding(item.id);
        const models = item.id === 'builtin'
          ? await builtin.models(binding.provider, await binding.store.read(binding.provider))
          : binding?.engines ?? [];
        return { ...item, models };
      }));
      return { ...runtimeState(), choices: options };
    }
    if (value.kind === 'runtime-choice') {
      if (!choices.some(item => item.id === value.id)) throw new Error('请选择已配置的 Runtime。');
      const binding = getBinding(value.id);
      const models = value.id === 'builtin'
        ? await builtin.models(binding.provider, await binding.store.read(binding.provider))
        : binding?.engines ?? [];
      if (!models.some(model => model.id === value.model && model.levels.includes(value.effort))) throw new Error('请选择可用的模型和思考强度。');
      if (!runtimeChoices().some(item => item.id === value.id)) throw new Error('请选择已配置的 Runtime。');
      const next = { id: value.id, model: value.model, effort: value.effort };
      if (busy) queuedSelection = sameSelection(selection, next) ? undefined : next;
      else applySelection(next);
      publishRuntime();
      return;
    }
    await (loading ??= ready());
    if (value.kind === 'restore') {
      return {
        samples: history.samples,
        source: history.source && sourceDetails(history.source),
        turns: history.turns.map(({ id, question, answer }) => ({ id, question, answer })),
        surfaces: history.surfaces,
        artifacts: history.artifacts.map((artifact, index) => artifactView(artifact, index + 1)),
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
        latestId = undefined;
        history.source = source;
        await persist();
        return sourceDetails(source);
      }
      if (value.kind === 'canvas-status') return await canvas.exists();
      if (value.kind === 'open-canvas') {
        const { format, layout, ...snapshot } = await canvas.load();
        await writeLocalJson(historyPath, { ...history, source: snapshot.source });
        history.source = snapshot.source;
        savedArtifact = { id: randomUUID(), snapshot };
        latestId = savedArtifact.id;
        return { layout, artifact: artifactView(savedArtifact, null) };
      }
      if (value.kind === 'save-canvas') {
        return await canvas.save({ ...artifactFor(value.artifactId).snapshot, format: 1, layout: value.layout });
      }
      if (value.kind === 'refresh-canvas') {
        return await refreshCsv(artifactFor(value.artifactId), value.path);
      }
      if (value.kind === 'export-artifact') {
        const { dataModel } = artifactFor(value.artifactId).snapshot;
        if (!dataModel.rows.length) throw new Error('当前筛选没有可导出的结果。');
        return await saveExport(rowsCsv(dataModel));
      }
      if (value.kind === 'filter') return await setFilter(value);
      if (value.kind === 'action') {
        if (needsExplicitPrompt) throw new Error('切换 Runtime 后请先从输入框继续。');
        if (!processor.model.surfacesMap.has(value.action.surfaceId)) throw new Error('这个面板已关闭。');
      }
      let handoff;
      if (pendingCodexHandoff && history.turns.length) {
        const snapshot = latestId && artifactFor(latestId).snapshot;
        if (!csv.source() && snapshot?.source.stamp && snapshot.source.stamp === history.source?.stamp) {
          await ensureCsv().catch(() => {});
        }
        const { canvas: query } = verifiedHandoff();
        handoff = query ? buildDashboardHandoff({ query, columns: csv.describe().columns, stamp: csv.source().stamp,
          saved: await summaryStore.load(), turns: history.turns }) : { version: 1 };
      }

      const phase = phase => publish({ type: 'phase', phase });
      activeEntry = { id: value.turnId, question: value.kind === 'prompt' ? value.text : '面板操作', answer: '' };
      history.turns.push(activeEntry);
      try {
        await queue.run(async () => {
          phase('running');
          activeTurn = value.turnId;
          await mkdir(sessionDir, { recursive: true, mode: 0o700 });
          const chosen = selection;
          if (!chosen) throw new Error('请先完成 Runtime 配置。');
          const configured = getBinding(chosen.id);
          if (!configured) throw new Error('请选择已配置的 Runtime。');
          const toolOptions = {
            csv: agentCsv, render: renderModelOutput, dashboard: showDashboard,
            exportDashboard: project.folder ? exportDashboard : undefined,
            sampleEnabled: () => history.samples,
          };
          const onText = delta => {
            activeEntry.answer += delta;
            publish({ type: 'text', turnId: activeTurn, delta });
          };
          const requestRead = (summary, signal) => permissions.request(summary, { onceOnly: true, signal });
          let agent = agents.get(chosen.id);
          if (chosen.id === 'fixture' || chosen.id === 'builtin') {
            const binding = chosen.id === 'fixture' ? await configured() : await builtin.bind({ ...configured, ...chosen });
            if (!agent) {
              agent = await openAgent({
                cwd: project.folder ?? home, projectFolder: project.folder, folderIdentity: project.folderIdentity,
                binding, sessionPath, ...toolOptions,
                requestRead, onText,
                onA2uiRejected: () => { a2uiRejected = true; },
              });
              agents.set(chosen.id, agent);
            }
            if (chosen.id === 'builtin') {
              const model = agent.model;
              if (model?.id !== binding.model.id) await agent.setModel(binding.model, { persist: false });
              if (agent.thinkingLevel !== binding.thinkingLevel) agent.setThinkingLevel(binding.thinkingLevel, { persist: false });
            }
          } else {
            if (!agent) {
              agent = openCliWorkspace({ binding: configured, project, profile: home, getServer, toolOptions, onText, requestRead,
                codexAllowed, isolatedCodex: chosen.id === 'codex' ? isolatedCodex : undefined });
              agents.set(chosen.id, agent);
            }
          }
          const prompt = value.kind === 'prompt'
            ? value.text
            : `用户执行了界面操作 ${JSON.stringify(value.action)}。结合当前对话理解这个操作，必要时更新原 surface。`;
          let summary;
          if (chosen.id === 'builtin' || chosen.id === 'fixture') {
            await agent.prompt(prompt);
            const last = agent.messages.at(-1);
            if (last?.role === 'assistant' && last.stopReason === 'error') throw new Error('模型未完成请求。请检查模型配置、登录和网络后重试。');
          } else {
            if (isolatedCodex && chosen.id === 'codex' && project.folder) setRevocableScope(randomUUID());
            try {
              summary = await agent.prompt(prompt, chosen, handoff);
            } finally {
              setRevocableScope(undefined);
            }
          }
          // A normal stop does not mean the rejected render was recovered.
          if (a2uiRejected && !dashboardShownThisTurn) throw new Error('未能生成图表，请重试。');
          if (isolatedCodex && (dashboardShownThisTurn || summary)) {
            const analysisKey = canvasAnalysisKey(csv.source()?.stamp, verifiedHandoff().canvas);
            if (dashboardShownThisTurn && analysisKey) activeEntry.fact = { completed: 'updated-canvas', analysisKey };
            if (summary) {
              await summaryStore.save(summary, analysisKey).catch(() => { throw new Error('未能保存本地交接摘要，请重试。'); });
            }
          }
        }, () => phase('queued'));
        needsExplicitPrompt = false;
        pendingCodexHandoff = false;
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
      a2uiRejected = false;
      dashboardShownThisTurn = false;
      // Approval is part of the old operation. Only its settled IPC request can
      // apply the target, and applying it must not run a prompt or any tool.
      if (queuedSelection) {
        const next = queuedSelection;
        queuedSelection = undefined;
        if (runtimeChoices().some(item => item.id === next.id)) applySelection(next);
        publishRuntime();
      }
    }
  }

  return {
    request,
    close() {
      permissions.close();
      for (const agent of agents.values()) agent.dispose();
      return csv.close();
    },
  };
}

app.whenReady().then(async () => {
  // Keep native Windows caption buttons in the same row as the workbench toolbar.
  const caption = () => ({
    height: 52,
    color: nativeTheme.shouldUseDarkColors ? '#141414' : '#fefefe',
    symbolColor: nativeTheme.shouldUseDarkColors ? '#f2f2f2' : '#171717',
  });
  const window = new BrowserWindow({
    ...(process.platform === 'win32' && { titleBarStyle: 'hidden', titleBarOverlay: caption(), autoHideMenuBar: true }),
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
  if (process.platform === 'win32') {
    const updateCaption = () => window.setTitleBarOverlay(caption());
    nativeTheme.on('updated', updateCaption);
    window.once('closed', () => nativeTheme.off('updated', updateCaption));
  }
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  const projects = new Map();
  const profile = app.getPath('userData');
  const projectPath = join(profile, 'projects.json');
  const remembered = await readLocalJson(projectPath, projectListSchema, []);
  const queue = createRunQueue(3);
  let active = 'local';
  let fixtureBinding;
  let server;
  const getServer = () => server ??= startToolServer();
  const fixtureRequested = unattended && process.env.SCENIX_PROVIDER === 'fixture' && process.env.SCENIX_MODEL === 'fixture';
  const page = new URL('../index.html', import.meta.url);
  const builtin = createBuiltinOnboarding({ agentDir: profile, openBrowser: url => {
    if (unattended) return Promise.reject(new Error('Fixture mode cannot open a browser.'));
    return shell.openExternal(url);
  } });
  const checkEncryption = () => {
    if (!safeStorage.isEncryptionAvailable() || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
      throw new Error('系统凭据加密不可用。');
    }
  };
  const credentials = createCredentialStore({ path: join(profile, 'credentials.json'), cipher: {
    encrypt(value) { checkEncryption(); return safeStorage.encryptString(value); },
    decrypt(value) { checkEncryption(); return safeStorage.decryptString(value); },
  } });
  const { codexAllowed, isolatedCodex } = await resolveCodexPolicy({
    isPackaged: app.isPackaged, platform: process.platform, arch: process.arch, env: process.env,
  });
  const discover = () => discoverRuntimes({ codexAllowed, isolatedCodex, ...(unattended && {
    directories: process.env.SCENIX_FIXTURE_CLI_DIR ? [process.env.SCENIX_FIXTURE_CLI_DIR] : [], cwd: profile,
  }) });
  const onboarding = await createOnboarding({ path: join(profile, 'onboarding.json'), credentials, builtin, discover });
  // In unattended tests only, pair the existing loopback Pi fixture with a
  // separately pinned Codex launcher. Real onboarding and launcher checks stay in force.
  const fixtureHandoff = Boolean(fixtureRequested && isolatedCodex && process.env.SCENIX_FIXTURE_CLI_DIR);
  const fixture = fixtureRequested && (!process.env.SCENIX_FIXTURE_CLI_DIR || fixtureHandoff);
  const runtimeChoices = () => fixture ? [
    { id: 'fixture', model: 'fixture', effort: 'off' },
    ...(fixtureHandoff ? onboarding.choices().filter(item => item.id === 'codex') : []),
  ] : onboarding.choices().filter(item => item.id !== 'codex' || codexAllowed);
  const getBinding = id => {
    if (id === 'codex' && !codexAllowed) return undefined;
    return id === 'fixture' && fixture ? () => fixtureBinding ??= loadFixtureBinding({
      allowProjectReads: !app.isPackaged && process.env.SCENIX_FIXTURE_DISK_ACCESS === 'allow',
    }) : onboarding.binding(id);
  };

  function send(event) {
    if (!window.isDestroyed()) window.webContents.send('scenix:event', event);
  }

  function addProject(project) {
    if (projects.has(project.id)) return { id: project.id, label: project.label };
    const workspace = createWorkspace({
      project, queue, getBinding, runtimeChoices, builtin, getServer, isolatedCodex, codexAllowed,
      async saveExport(contents) {
        const { canceled, filePath } = await dialog.showSaveDialog(window, {
          title: '导出 CSV', defaultPath: join(project.folder ?? '', 'scenix-dashboard.csv'),
          filters: [{ name: 'CSV', extensions: ['csv'] }],
        });
        if (canceled || !filePath) return false;
        const parent = await realpath(dirname(filePath));
        if (project.folder) {
          const path = relative(project.folder, parent);
          if (await realpath(project.folder) !== project.folder || path === '..' || path.startsWith('..' + sep) || isAbsolute(path)) {
            throw new Error('请将 CSV 导出到项目文件夹内。');
          }
        }
        try {
          await writeFile(join(parent, basename(filePath)), contents, { encoding: 'utf8', flag: 'wx' });
        } catch (failure) {
          if (failure.code === 'EEXIST') throw new Error('目标文件已存在，请使用新文件名。');
          throw failure;
        }
        return true;
      },
      publish(event) {
        send({ ...event, workspaceId: project.id });
        if (!unattended) notifyWorkspacePhase({ Notification, window, active, project, event, send });
      },
    });
    projects.set(project.id, workspace);
    return { id: project.id, label: project.label };
  }

  function getWorkspace(event, id) {
    requireAppFrame(event, window.webContents, page.href);
    if (!runtimeChoices().length || !projects.has(id)) throw new Error('请先完成配置并打开项目会话。');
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
    const project = { id, label: basename(folder) || folder, folder, folderIdentity: await registeredRootIdentity(folder) };
    if (!projects.has(id)) {
      await writeLocalJson(projectPath, [...remembered, project]);
      remembered.push(project);
    }
    return addProject(project);
  });
  const discoveryChannel = 'scenix:runtime-discovery';
  const setupChannel = 'scenix:onboarding';
  ipcMain.handle(discoveryChannel, createRuntimeDiscoveryHandler({ webContents: window.webContents, pageUrl: page.href, discover }));
  ipcMain.handle(setupChannel, async (event, action, input) => {
    requireAppFrame(event, window.webContents, page.href);
    if (action === 'status') return fixture ? { ready: true } : onboarding.status();
    if (action === 'catalog') return onboarding.catalog();
    if (action === 'cancel') return onboarding.cancel();
    if (action === 'authenticate') {
      if (unattended) throw new Error('替身环境不允许认证真实账号。');
      return onboarding.authenticate(input);
    }
    if (action === 'finish') return onboarding.finish(input);
    throw new Error('未知的首次配置操作。');
  });
  window.on('closed', () => {
    for (const channel of ['scenix:request', 'scenix:activate', 'scenix:project', 'scenix:projects', discoveryChannel, setupChannel]) ipcMain.removeHandler(channel);
    onboarding.cancel();
    queue.close();
    for (const workspace of projects.values()) void workspace.close();
    void server?.then(instance => instance.close()).catch(() => {});
  });
  await window.loadFile(fileURLToPath(page));
});
app.on('window-all-closed', () => app.quit());
