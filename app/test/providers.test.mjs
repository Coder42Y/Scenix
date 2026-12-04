import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { customProviderConfig, listProviders } from '../src/providers.mjs';

async function emptyRuntime(t) {
  const directory = await mkdtemp(join(tmpdir(), 'scenix-providers-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, refreshOnCreate: false });
}

test('subscriptions and API-key providers are listed with featured ones first', async t => {
  const { subscriptions, apiKeys } = listProviders(await emptyRuntime(t));

  assert.deepEqual(subscriptions.slice(0, 3).map(item => item.id), ['openai-codex', 'github-copilot', 'kimi-coding']);
  assert.equal(subscriptions.some(item => item.id === 'anthropic'), false, 'Claude subscription login is not offered');
  assert.ok(subscriptions.some(item => item.id === 'kimi-coding'));
  assert.ok(subscriptions.every(item => item.name));

  assert.deepEqual(apiKeys.slice(0, 3).map(item => item.id), ['deepseek', 'openai', 'anthropic']);
  assert.ok(apiKeys.length >= 25);
  assert.ok(apiKeys.every(item => item.name && item.modelCount > 0), 'providers without models are hidden');
  assert.equal(apiKeys.some(item => item.id === 'openai-codex'), false, 'a subscription-only provider has no API-key entry');
  assert.equal(new Set(apiKeys.map(item => item.id)).size, apiKeys.length);
});

test('a custom provider becomes an openai-compatible provider config', () => {
  const config = customProviderConfig({
    baseUrl: ' https://llm.example.com/v1/ ', apiKey: 'sk-x', modelId: 'my-model', protocol: 'openai-completions',
  });
  assert.equal(config.baseUrl, 'https://llm.example.com/v1');
  assert.equal(config.api, 'openai-completions');
  assert.equal(config.apiKey, 'sk-x');
  assert.deepEqual(config.models.map(model => model.id), ['my-model']);
  assert.deepEqual(config.models[0].input, ['text']);
  assert.ok(config.models[0].contextWindow > 0 && config.models[0].maxTokens > 0);
});

test('a custom provider with a bad address, protocol or missing fields is refused in plain words', () => {
  const valid = { baseUrl: 'https://llm.example.com/v1', apiKey: 'k', modelId: 'm', protocol: 'anthropic-messages' };
  assert.equal(customProviderConfig(valid).api, 'anthropic-messages');
  assert.throws(() => customProviderConfig({ ...valid, baseUrl: 'llm.example.com' }), /地址.*http/);
  assert.throws(() => customProviderConfig({ ...valid, baseUrl: 'ftp://x.com' }), /地址.*http/);
  assert.throws(() => customProviderConfig({ ...valid, modelId: '  ' }), /模型/);
  assert.throws(() => customProviderConfig({ ...valid, protocol: 'grpc' }), /协议/);
  // 本地模型服务（Ollama、LM Studio）常常不需要 key。
  assert.equal(customProviderConfig({ ...valid, baseUrl: 'http://localhost:11434/v1', apiKey: '' }).apiKey, 'none');
  assert.throws(() => customProviderConfig({ ...valid, apiKey: '' }), /key/i);
});
