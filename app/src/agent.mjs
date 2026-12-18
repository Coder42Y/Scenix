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
import { createTools } from './tools.mjs';
import { textReadTool } from './read-policy.mjs';

export const instructions = `你是 Scenix 的分析助手。用用户的语言回答。
用户要求分析已导入的 CSV 时，先用 csv_describe 确认列名和类型，再用 csv_dashboard 创建可筛选图表。按问题选择分组维度、数值列及合适的筛选列。省略 metric 表示计数；默认求和，用户问平均时把 aggregation 设为 avg。数值列如果工具提示无法计算，如实告诉用户，不要换成别的列或计数。csv_describe 的 cleaned 列表示已自动把带货币符号或千分位的文本转成了数值。用户没有提到筛选时不要设置 filterColumn；筛选列必须是取值较少的分类列，且不能和分组列相同。分组列优先选带可读标签的列，比如 yes/no 而不是 0/1。问题涉及最高、最多、排行时，把 sort 设为 value，需要时用 limit 控制显示个数。按日、周、月、季度或年汇总时，dimension 选日期列并设置 granularity；只有 DATE 或 TIMESTAMP 类型的列可以这样用，其他列不要设置。
一般交互界面通过 a2ui_render 生成。发送 A2UI v0.9 消息。createSurface 使用 catalogId https://scenix.local/catalogs/dashboard-v0.9.json，然后用 updateComponents 定义 root 组件。支持 Column、Row、Text、Button。Button 的 child 是 Text 的组件 ID，action 形如 {"event":{"name":"suggest_title"}}。使用 updateDataModel 更新原 surface。若没有交互需求，直接回复文字。只有用户要求导出时，才使用 export_dashboard_csv。`;

function textResult(text) {
  return { content: [{ type: 'text', text }], details: {} };
}

export async function loadFixtureBinding({ allowProjectReads = false } = {}) {
  if (process.env.SCENIX_UNATTENDED_TEST !== '1' || process.env.SCENIX_PROVIDER !== 'fixture' ||
      process.env.SCENIX_MODEL !== 'fixture' || !process.env.PI_CODING_AGENT_DIR) {
    throw new Error('模型替身只能用于隔离的测试配置。');
  }
  const agentDir = getAgentDir();
  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, 'auth.json'),
    modelsPath: join(agentDir, 'models.json'),
  });
  const model = modelRuntime.getModel('fixture', 'fixture');
  if (!model || new URL(model.baseUrl).hostname !== '127.0.0.1') throw new Error('找不到回环模型替身。');
  return { agentDir, modelRuntime, model, diskAccess: allowProjectReads ? 'allow' : 'ask' };
}

export async function openAgent({
  cwd, projectFolder, folderIdentity, binding, sessionPath, csv, render, dashboard, exportDashboard, sampleEnabled, onText, onPayload, onResponse,
  requestRead, onA2uiRejected,
}) {
  const { agentDir, modelRuntime, model, thinkingLevel = 'off', diskAccess } = binding;
  const currentSamples = new Map();
  const toolset = createTools({ csv, render, dashboard, exportDashboard, sampleEnabled });
  if (diskAccess === 'ask' || diskAccess === 'allow') {
    toolset.tools.push(textReadTool({ cwd, projectFolder, folderIdentity, policy: diskAccess, ask: requestRead }));
  }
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
        toolset.endTurn();
      });
      pi.on('before_provider_request', event => {
        if (!onPayload) return;
        const redacted = JSON.stringify(event.payload, (key, value) =>
          /^(?:authorization|headers|(?:api|x-api)[_-]?key|(?:access|refresh|bearer)[_-]?token|password)$/i.test(key) ? '[已隐藏]' : value, 2);
        onPayload(redacted ?? '');
      });
      pi.on('after_provider_response', event => {
        onResponse?.(event.status);
      });
      for (const tool of toolset.tools) {
        pi.registerTool({
          name: tool.name,
          label: tool.label,
          description: tool.description,
          parameters: tool.parameters,
          ...(tool.serial ? { executionMode: 'serial' } : {}),
          execute: async (_id, args) => {
            const { text, sample } = await tool.execute(args);
            const result = textResult(text);
            if (sample) {
              const sampleToken = randomUUID();
              currentSamples.set(sampleToken, sample);
              result.details = { sampleToken };
            }
            return result;
          },
        });
      }
    }],
  });
  await resourceLoader.reload();

  const tools = toolset.tools.map(tool => tool.name);
  const { session } = await createAgentSession({
    cwd,
    agentDir,
    modelRuntime,
    model,
    resourceLoader,
    settingsManager,
    sessionManager: SessionManager.open(sessionPath, undefined, cwd),
    thinkingLevel,
    tools,
  });
  session.subscribe(event => {
    if (event.type === 'message_end' && event.message.role === 'assistant' && event.message.stopReason === 'error') {
      event.message.errorMessage = '模型未完成请求。请检查模型配置、登录和网络后重试。';
    }
    if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
      onText(event.assistantMessageEvent.delta);
    }
    // Pi also emits this result when argument validation rejects a call before execute().
    if (event.type === 'tool_execution_end' && event.toolName === 'a2ui_render' && event.isError) {
      onA2uiRejected?.();
    }
  });
  return session;
}
