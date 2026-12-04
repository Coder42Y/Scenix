// 首屏列出的订阅登录和 API key 提供方。主流的排在前面，其余按名称排序。
const featuredSubscriptions = ['openai-codex', 'github-copilot', 'kimi-coding', 'xai', 'openai', 'openrouter'];

// Anthropic 不允许第三方应用提供 Claude.ai 登录或保存其令牌，Claude 只提供 API key。
const subscriptionBlocked = new Set(['anthropic']);
const featuredApiKeys = [
  'deepseek', 'openai', 'anthropic', 'google', 'openrouter', 'xai', 'mistral', 'groq', 'moonshotai', 'minimax', 'together', 'fireworks',
];

const protocols = new Set(['openai-completions', 'openai-responses', 'anthropic-messages']);

function ranked(items, featured) {
  const position = id => {
    const index = featured.indexOf(id);
    return index === -1 ? featured.length : index;
  };
  return items.sort((left, right) => position(left.id) - position(right.id) || left.name.localeCompare(right.name));
}

export function listProviders(runtime) {
  const subscriptions = [];
  const apiKeys = [];
  for (const provider of runtime.getProviders()) {
    const modelCount = runtime.getModels(provider.id).length;
    if (provider.auth?.oauth && !subscriptionBlocked.has(provider.id)) subscriptions.push({ id: provider.id, name: provider.auth.oauth.name, modelCount });
    if (provider.auth?.apiKey && modelCount > 0) apiKeys.push({ id: provider.id, name: provider.auth.apiKey.name, modelCount });
  }
  return { subscriptions: ranked(subscriptions, featuredSubscriptions), apiKeys: ranked(apiKeys, featuredApiKeys) };
}

// 把用户在「自定义」里填的内容变成 Pi 的 provider 配置。本地模型服务（Ollama、LM Studio）可以不填 key。
export function customProviderConfig({ baseUrl, apiKey, modelId, protocol }) {
  const address = String(baseUrl ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/]+/i.test(address)) throw new Error('服务地址需要以 http:// 或 https:// 开头。');
  const model = String(modelId ?? '').trim();
  if (!model) throw new Error('请填写模型名称。');
  if (!protocols.has(protocol)) throw new Error('请选择接口协议。');
  const key = String(apiKey ?? '').trim();
  const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(address);
  if (!key && !local) throw new Error('请填写 API key。');
  return {
    name: '自定义',
    baseUrl: address,
    apiKey: key || 'none',
    api: protocol,
    models: [{
      id: model,
      name: model,
      reasoning: false,
      input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128000,
      maxTokens: 16384,
    }],
  };
}
