import { app, BrowserWindow, ipcMain } from 'electron';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { A2uiClientActionSchema, MessageProcessor } from '@a2ui/web_core/v0_9';
import { basicCatalog } from '@a2ui/web_core/v0_9/basic_catalog';
import {
  createAgentSession,
  DefaultResourceLoader,
  getAgentDir,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import Type from 'typebox';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const initialPrompt = `这是一份虚构的周度销售样本：第 1 周 120 单，第 2 周 155 单，第 3 周 181 单。
调用 a2ui_render 创建一张面板，标题显示“待命名仪表盘”，按钮显示“为这组数据想个标题”。
用户点击后，根据这份样本想一个简短中文标题，再调用工具，只更新原面板的 /title。
首次调用发送以下三个 A2UI v0.9 消息。点击后只发 updateDataModel 消息：
${JSON.stringify([
  { version: 'v0.9', createSurface: { surfaceId: 'demo', catalogId: basicCatalog.id } },
  {
    version: 'v0.9',
    updateComponents: {
      surfaceId: 'demo',
      components: [
        { id: 'root', component: 'Column', children: ['title', 'button'] },
        { id: 'title', component: 'Text', text: { path: '/title' } },
        { id: 'button', component: 'Button', child: 'label', action: { event: { name: 'suggest_title' } } },
        { id: 'label', component: 'Text', text: '为这组数据想个标题' },
      ],
    },
  },
  { version: 'v0.9', updateDataModel: { surfaceId: 'demo', path: '/title', value: '待命名仪表盘' } },
])}`;

let window;
const processor = new MessageProcessor([basicCatalog]);
let session;
let busy = false;
let revision = 0;

async function openSession() {
  const provider = process.env.SCENIX_PROVIDER;
  const modelId = process.env.SCENIX_MODEL;
  if (!provider || !modelId) {
    throw new Error('请在启动前设置 SCENIX_PROVIDER 和 SCENIX_MODEL。');
  }

  const agentDir = getAgentDir();
  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, 'auth.json'),
    modelsPath: join(agentDir, 'models.json'),
  });
  const model = modelRuntime.getModel(provider, modelId);
  if (!model) throw new Error(`Pi 找不到模型 ${provider}/${modelId}。`);

  const settingsManager = SettingsManager.inMemory({ retry: { enabled: false } });
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    noExtensions: true,
    disabledBuiltinExtensions: ['mcp'],
    noSkills: true,
    noPromptTemplates: true,
    noContextFiles: true,
    systemPrompt: '你是 Scenix 的演示助手。用中文交流，按要求通过 a2ui_render 显示和更新界面。',
    extensionFactories: [pi => {
      pi.registerTool({
        name: 'a2ui_render',
        label: 'A2UI',
        description: '发送一批 A2UI 界面消息。更新已有面板时沿用 surfaceId。',
        parameters: Type.Object({ messages: Type.Array(Type.Record(Type.String(), Type.Unknown())) }),
        async execute(_id, { messages }) {
          processor.processMessages(messages);
          revision++;
          window.webContents.send('scenix:surface', messages);
          return { content: [{ type: 'text', text: '界面消息已发送。' }], details: {} };
        },
      });
    }],
  });
  await resourceLoader.reload();
  const result = await createAgentSession({
    cwd,
    agentDir,
    modelRuntime,
    model,
    resourceLoader,
    settingsManager,
    sessionManager: SessionManager.inMemory(),
    thinkingLevel: 'off',
    tools: ['a2ui_render'],
  });
  result.session.subscribe(event => {
    if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
      window.webContents.send('scenix:text', event.assistantMessageEvent.delta);
    }
  });
  return result.session;
}

ipcMain.handle('scenix:run', async (_event, input) => {
  if (busy) throw new Error('请等当前操作结束。');
  busy = true;
  try {
    let prompt = initialPrompt;
    if (input !== null) {
      const action = A2uiClientActionSchema.parse(input);
      if (action.name !== 'suggest_title' || !processor.model.surfacesMap.has(action.surfaceId)) {
        throw new Error('未知的面板操作。');
      }
      prompt = `用户点击了 A2UI 按钮：${JSON.stringify(action)}。根据之前的数据拟标题，用 a2ui_render 更新这个面板的 /title。`;
    }
    session ??= await openSession();
    const previousRevision = revision;
    await session.prompt(prompt);
    const lastMessage = session.messages.at(-1);
    if (lastMessage?.role === 'assistant' && lastMessage.stopReason === 'error') {
      throw new Error(lastMessage.errorMessage);
    }
    if (revision === previousRevision) throw new Error('模型这轮没有更新 A2UI 面板。');
  } finally {
    busy = false;
  }
});

app.on('before-quit', () => session?.dispose());
app.on('window-all-closed', () => app.quit());
app.whenReady().then(async () => {
  window = new BrowserWindow({
    width: 640,
    height: 540,
    webPreferences: {
      preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)),
      contextIsolation: true,
      sandbox: true,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  await window.loadFile(fileURLToPath(new URL('../index.html', import.meta.url)));
});
