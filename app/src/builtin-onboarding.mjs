import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai';
import { listProviders } from './providers.mjs';

const browserProviders = new Set(['openai-codex']);
const keyProviders = new Set(['openai']);
// C's five visible levels. Do not offer a level the SDK model cannot apply.
const levels = ['off', 'low', 'medium', 'high', 'xhigh'];

function temporaryStore() {
  const entries = new Map();
  return {
    read: async id => entries.get(id),
    list: async () => [...entries].map(([providerId, { type }]) => ({ providerId, type })),
    modify: async (id, update) => {
      const next = await update(entries.get(id));
      if (next) entries.set(id, next);
      return entries.get(id);
    },
    delete: async id => { entries.delete(id); },
  };
}

function runtimeFor(credentials) {
  return ModelRuntime.create({ credentials, modelsPath: null, refreshOnCreate: false });
}

export function describeModel(model) {
  const supported = getSupportedThinkingLevels(model);
  return { id: model.id, label: model.name, levels: levels.filter(level => supported.includes(level)) };
}

export function createBuiltinOnboarding({ openBrowser, agentDir, fetchImpl = fetch }) {
  let directory;
  const bindings = new WeakMap();
  const modelsRuntime = () => directory ??= runtimeFor(temporaryStore()).catch(error => {
    directory = undefined;
    throw error;
  });
  const describe = (runtime, provider, permitted) => runtime.getModels(provider)
    .filter(model => !permitted || permitted.has(model.id))
    .map(describeModel).filter(model => model.levels.length);
  return {
    async catalog() {
      const { subscriptions, apiKeys } = listProviders(await modelsRuntime());
      return {
        subscriptions: subscriptions.map(item => ({ ...item, enabled: browserProviders.has(item.id) })),
        apiKeys: apiKeys.map(item => ({ ...item, enabled: keyProviders.has(item.id) })),
      };
    },
    async authenticate({ type, provider, key }, signal) {
      if (type === 'api_key' && keyProviders.has(provider)) {
        // Use an authenticated read-only probe, without sending a model prompt or data.
        const response = await fetchImpl('https://api.openai.com/v1/models', {
          signal, redirect: 'error', headers: { Authorization: `Bearer ${key}` },
        });
        if (!response.ok) throw new Error('API key verification failed');
        const { data } = await response.json();
        if (!Array.isArray(data)) throw new Error('Invalid model catalog');
        const ids = new Set(data.map(model => model?.id));
        const modelIds = describe(await modelsRuntime(), provider, ids).map(model => model.id);
        if (!modelIds.length) throw new Error('No compatible model');
        return { type, key, modelIds };
      }
      if (type !== 'oauth' || !browserProviders.has(provider)) throw new Error('Unsupported provider');
      const runtime = await runtimeFor(temporaryStore());
      const launchFailed = new AbortController();
      const authorization = AbortSignal.any([signal, launchFailed.signal]);
      return runtime.login(provider, 'oauth', {
        signal: authorization,
        async prompt(request) {
          if (request.type === 'select' && request.options.some(item => item.id === 'browser')) return 'browser';
          if (request.type !== 'manual_code') throw new Error('Unsupported authorization prompt');
          // Only accept the SDK's verified loopback callback; no codes enter the renderer.
          const stop = request.signal ? AbortSignal.any([request.signal, authorization]) : authorization;
          stop.throwIfAborted();
          return new Promise((_, reject) => stop.addEventListener('abort', () => reject(stop.reason), { once: true }));
        },
        notify(event) {
          if (event.type !== 'auth_url') return;
          const url = new URL(event.url);
          if (url.origin !== 'https://auth.openai.com' || url.username || url.password) throw new Error('Invalid authorization URL');
          authorization.throwIfAborted();
          void openBrowser(url.href).catch(() => launchFailed.abort());
        },
      }, { agentName: 'Scenix' });
    },
    async models(provider, credential) {
      return describe(await modelsRuntime(), provider, credential?.modelIds && new Set(credential.modelIds));
    },
    async restore(settings, store) {
      const { provider, model, effort, type } = settings;
      const credential = await store.read(provider);
      const runtime = await runtimeFor(store);
      if (!describe(runtime, provider, credential?.modelIds && new Set(credential.modelIds)).some(item => item.id === model && item.levels.includes(effort))) return false;
      if (type === 'api_key') return keyProviders.has(provider) && typeof credential?.key === 'string' && credential.key.length > 0;
      if (!browserProviders.has(provider) || !credential?.access || !credential.refresh) return false;
      if (credential.expires > Date.now()) return true;
      const resolved = await runtime.getAuth(provider, { signal: AbortSignal.timeout(10000), env: {} });
      return Boolean(resolved?.auth?.apiKey && (await store.read(provider))?.expires > Date.now());
    },
    async bind(settings) {
      let loading = bindings.get(settings.store);
      if (!loading) {
        loading = runtimeFor(settings.store).catch(failure => { bindings.delete(settings.store); throw failure; });
        bindings.set(settings.store, loading);
      }
      const modelRuntime = await loading;
      const model = modelRuntime.getModel(settings.provider, settings.model);
      if (!model) throw new Error('已配置的模型不可用。');
      return { modelRuntime, model, agentDir, thinkingLevel: settings.effort, diskAccess: settings.diskAccess };
    },
  };
}
