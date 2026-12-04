import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  createAgentSession,
  DefaultResourceLoader,
  getAgentDir,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import Type from 'typebox';

const instructions = `你是 Scenix 的分析助手。用用户的语言回答。
用户要求分析已导入的 CSV 时，先用 csv_describe 确认列名和类型，再用 csv_dashboard 创建可筛选图表。按问题选择分组维度、数值列及合适的筛选列。省略 metric 表示计数；默认求和，用户问平均时把 aggregation 设为 avg。数值列如果工具提示无法计算，如实告诉用户，不要换成别的列或计数。csv_describe 的 cleaned 列表示已自动把带货币符号或千分位的文本转成了数值。用户没有提到筛选时不要设置 filterColumn；筛选列必须是取值较少的分类列，且不能和分组列相同。分组列优先选带可读标签的列，比如 yes/no 而不是 0/1。问题涉及最高、最多、排行时，把 sort 设为 value，需要时用 limit 控制显示个数。按日、周、月、季度或年汇总时，dimension 选日期列并设置 granularity；只有 DATE 或 TIMESTAMP 类型的列可以这样用，其他列不要设置。
一般交互界面通过 a2ui_render 生成。发送 A2UI v0.9 消息。createSurface 使用 catalogId https://scenix.local/catalogs/dashboard-v0.9.json，然后用 updateComponents 定义 root 组件。支持 Column、Row、Text、Button。Button 的 child 是 Text 的组件 ID，action 形如 {"event":{"name":"suggest_title"}}。使用 updateDataModel 更新原 surface。若没有交互需求，直接回复文字。只有用户要求导出时，才使用 export_dashboard_csv。`;

function textResult(text) {
  return { content: [{ type: 'text', text }], details: {} };
}

export async function loadModelBinding() {
  const explicitProvider = process.env.SCENIX_PROVIDER;
  const explicitModel = process.env.SCENIX_MODEL;
  if (Boolean(explicitProvider) !== Boolean(explicitModel)) {
    throw new Error('SCENIX_PROVIDER 和 SCENIX_MODEL 需要同时设置。');
  }

  const agentDir = getAgentDir();
  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, 'auth.json'),
    modelsPath: join(agentDir, 'models.json'),
  });
  const provider = explicitProvider ?? 'openai-codex';
  const modelId = explicitModel ?? 'gpt-6.2-sol';
  if (!explicitProvider && !modelRuntime.hasConfiguredAuth(provider)) {
    throw new Error('请先在 Pi 中连接 ChatGPT，再打开 Scenix。');
  }
  const model = modelRuntime.getModel(provider, modelId);
  if (!model) throw new Error(`Pi 找不到模型 ${provider}/${modelId}。`);
  return { agentDir, modelRuntime, model };
}

export async function openAgent({
  cwd, binding, sessionPath, csv, render, dashboard, exportDashboard, sampleEnabled, onText, onPayload, onResponse,
}) {
  const { agentDir, modelRuntime, model } = binding;
  const currentSamples = new Map();
  // 同一轮里仪表盘已经显示后，不再允许 a2ui_render 重复展示同样的内容。
  let dashboardShown = false;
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
    systemPrompt: instructions,
    extensionFactories: [pi => {
      pi.on('context', event => ({
        messages: event.messages.map(message => {
          if (message.role !== 'toolResult' || message.toolName !== 'csv_describe' || !sampleEnabled()) return message;
          const sample = currentSamples.get(message.details?.sampleToken);
          if (!sample) return message;
          return { ...message, content: [{ type: 'text', text: JSON.stringify(sample) }] };
        }),
      }));
      pi.on('agent_end', () => {
        currentSamples.clear();
        dashboardShown = false;
      });
      pi.on('before_provider_request', event => {
        onPayload(event.payload);
      });
      pi.on('after_provider_response', event => {
        onResponse(event.status);
      });
      pi.registerTool({
        name: 'a2ui_render',
        label: '渲染界面',
        description: '批量发送 A2UI v0.9 界面消息。更改时更新原有 surface。',
        parameters: Type.Object({ messages: Type.Array(Type.Record(Type.String(), Type.Unknown())) }),
        execute: async (_id, { messages }) => {
          if (dashboardShown) throw new Error('仪表盘已经显示，请直接用文字回答，不要再用 a2ui_render 重复展示。');
          render(messages);
          return textResult('已更新界面。');
        },
      });
      pi.registerTool({
        name: 'csv_describe',
        label: '查看 CSV 结构',
        description: '返回本地 CSV 的列名、列类型、总行数和用户启用的少量样本。',
        parameters: Type.Object({}),
        execute: async () => {
          const profile = await csv.describe();
          const result = textResult(JSON.stringify(profile));
          if (sampleEnabled()) {
            const sampleToken = randomUUID();
            currentSamples.set(sampleToken, { ...profile, sampleRows: await csv.sample() });
            result.details = { sampleToken };
          }
          return result;
        },
      });
      pi.registerTool({
        name: 'csv_dashboard',
        label: '生成 CSV 图表',
        description: '在本地按 dimension 分组聚合。metric 是需要汇总的数值列，省略时统计行数。aggregation 默认 sum 求和，问平均时用 avg。filterColumn 是可选筛选列，只在用户要求筛选时设置。sort 为 value 时按数值从高到低取前 limit 个（默认 20），默认按名称排序最多显示 100 个。granularity 把日期列按日、周、月、季度或年汇总。',
        parameters: Type.Object({
          title: Type.String(),
          dimension: Type.String(),
          metric: Type.Optional(Type.String()),
          filterColumn: Type.Optional(Type.String()),
          aggregation: Type.Optional(Type.Union([Type.Literal('sum'), Type.Literal('avg')])),
          granularity: Type.Optional(Type.Union(['day', 'week', 'month', 'quarter', 'year'].map(unit => Type.Literal(unit)))),
          sort: Type.Optional(Type.Union([Type.Literal('label'), Type.Literal('value')])),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
        }),
        execute: async (_id, query) => {
          const groups = await dashboard(query);
          dashboardShown = true;
          return textResult(`已显示仪表盘，共 ${groups} 个分组。`);
        },
      });
      if (exportDashboard) {
        pi.registerTool({
          name: 'export_dashboard_csv',
          label: '导出仪表盘',
          description: '将当前仪表盘的聚合结果导出为项目内的新 CSV 文件。',
          parameters: Type.Object({}),
          executionMode: 'serial',
          execute: async () => textResult(`已导出 ${await exportDashboard()}。`),
        });
      }
    }],
  });
  await resourceLoader.reload();

  const tools = ['a2ui_render', 'csv_describe', 'csv_dashboard'];
  if (exportDashboard) tools.push('export_dashboard_csv');
  const { session } = await createAgentSession({
    cwd,
    agentDir,
    modelRuntime,
    model,
    resourceLoader,
    settingsManager,
    sessionManager: SessionManager.open(sessionPath, undefined, cwd),
    thinkingLevel: 'off',
    tools,
  });
  session.subscribe(event => {
    if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
      onText(event.assistantMessageEvent.delta);
    }
  });
  return session;
}
