import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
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

async function bindingResult(t, { baseUrl = 'http://127.0.0.1:9/v1', unattended = '1', provider = 'fixture', allowProjectReads = false } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'scenix-binding-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'auth.json'), '{}');
  const fixture = customProviderConfig({ baseUrl, apiKey: 'test-only', modelId: 'fixture', protocol: 'openai-completions' });
  await writeFile(join(directory, 'models.json'), JSON.stringify({ providers: { fixture } }));
  const module = new URL('../src/agent.mjs', import.meta.url);
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
    import { loadFixtureBinding } from ${JSON.stringify(module.href)};
    const binding = await loadFixtureBinding({ allowProjectReads: ${JSON.stringify(allowProjectReads)} })
      .then(({ model, diskAccess }) => ({ model: model.id, diskAccess }), () => null);
    console.log(JSON.stringify(binding));
  `], { env: { HOME: directory, PI_CODING_AGENT_DIR: directory, SCENIX_PROVIDER: provider,
    SCENIX_MODEL: 'fixture', SCENIX_UNATTENDED_TEST: unattended, OPENAI_API_KEY: 'test-only' } });
  return JSON.parse(stdout);
}

test('production launches and non-fixture providers cannot use the test binding', async t => {
  assert.equal(await bindingResult(t, { unattended: '0', allowProjectReads: true }), null);
  assert.equal(await bindingResult(t, { provider: 'openai', allowProjectReads: true }), null);
});

test('the unattended binding accepts only the dedicated loopback fixture', async t => {
  assert.deepEqual(await bindingResult(t), { model: 'fixture', diskAccess: 'ask' });
  assert.deepEqual(await bindingResult(t, { allowProjectReads: true }), { model: 'fixture', diskAccess: 'allow' });
  assert.equal(await bindingResult(t, { baseUrl: 'https://example.invalid/v1', allowProjectReads: true }), null);
});

test('the runtime benchmark has a credential-free startup help path', async () => {
  const entry = fileURLToPath(new URL('../bench/run.mjs', import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [entry, '--help']);
  assert.match(stdout, /node bench\/run\.mjs/);
  assert.match(stdout, /SCENIX_RUNTIME/);
  const env = { ...process.env, SCENIX_PROVIDER: 'fixture' };
  delete env.SCENIX_MODEL;
  delete env.SCENIX_RUNTIME;
  await assert.rejects(promisify(execFile)(process.execPath, [entry], { env }), /SCENIX_PROVIDER 和 SCENIX_MODEL 需要同时设置/);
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
