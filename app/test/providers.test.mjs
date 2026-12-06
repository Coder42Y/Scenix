import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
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

async function bindingResult(t, provider, model, providers = {}, env = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'scenix-binding-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'auth.json'), '{}');
  await writeFile(join(directory, 'models.json'), JSON.stringify({ providers }));
  const module = new URL('../src/agent.mjs', import.meta.url);
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
    import { loadModelBinding } from ${JSON.stringify(module.href)};
    const result = await loadModelBinding().then(({ model }) => ({ model: model.id }), error => ({ code: error.code }));
    console.log(JSON.stringify(result));
  `], { env: { HOME: directory, PI_CODING_AGENT_DIR: directory, SCENIX_PROVIDER: provider, SCENIX_MODEL: model, ...env } });
  return JSON.parse(stdout);
}

test('an explicitly selected Pi subscription without an OAuth login is not connected', async t => {
  assert.deepEqual(await bindingResult(t, 'openai-codex', 'gpt-5.6-luna'), { code: 'PI_NOT_CONFIGURED' });
});

test('an explicitly selected built-in API-key provider without authorization is not connected', async t => {
  assert.deepEqual(await bindingResult(t, 'openai', 'gpt-5.4'), { code: 'PI_NOT_CONFIGURED' });
});

test('an explicitly selected built-in API-key provider can use its configured credential', async t => {
  assert.deepEqual(await bindingResult(t, 'openai', 'gpt-5.4', {}, { OPENAI_API_KEY: 'fixture-key' }), { model: 'gpt-5.4' });
});

test('an explicitly selected loopback provider does not need a subscription login', async t => {
  const local = customProviderConfig({ baseUrl: 'http://127.0.0.1:9/v1', modelId: 'local-model', protocol: 'openai-completions' });
  assert.deepEqual(await bindingResult(t, 'local', 'local-model', { local }), { model: 'local-model' });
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
