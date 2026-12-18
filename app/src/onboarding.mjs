import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { readLocalJson, writeLocalJson } from './local-json.mjs';
import { resolvePolicy } from './access-policy.mjs';
import { CredentialUnreadableError } from './credential-store.mjs';

const runtimeIds = z.enum(['builtin', 'claude-code', 'codex']);
const choice = z.object({ id: runtimeIds, model: z.string().min(1).max(200), effort: z.string().min(1).max(20) }).strict();
const access = z.enum(['ask', 'allow', 'deny']);
const choices = z.array(choice).min(1).max(3).refine(items => new Set(items.map(i => i.id)).size === items.length);
const saved = z.object({ format: z.literal(1), diskAccess: access, runtimes: choices,
  account: z.object({ provider: z.string().max(80), ref: z.string().uuid(), type: z.enum(['oauth', 'api_key']) }).optional(),
});
const recoveryConsent = z.literal(true).optional();
const completion = z.object({ runtimes: choices, diskAccess: access, recoverCredentials: recoveryConsent }).strict();
const builtinRepair = z.object({
  restoreBuiltin: choice.extend({ id: z.literal('builtin') }), recoverCredentials: recoveryConsent,
}).strict();
const auth = z.discriminatedUnion('type', [
  z.object({ type: z.literal('oauth'), provider: z.string().max(80) }).strict(),
  z.object({ type: z.literal('api_key'), provider: z.string().max(80), key: z.string().trim().min(1).max(4096) }).strict(),
]);

function scopedStore(store, account) {
  const ref = account.ref;
  return {
    read: id => id === account.provider ? store.read(ref) : Promise.resolve(undefined),
    list: async () => {
      const credential = await store.read(ref);
      return credential ? [{ providerId: account.provider, type: credential.type }] : [];
    },
    modify: (id, update) => {
      if (id !== account.provider) throw new Error('未配置该厂商。');
      return store.modify(ref, update);
    },
    delete: id => id === account.provider ? store.delete(ref) : Promise.resolve(),
  };
}

const listed = (models, entry) => models.some(m => m.id === entry.model && m.levels.includes(entry.effort));
const cliBinding = (item, runtime, diskAccess) => ({
  ...item, executable: runtime.executable, envPath: runtime.envPath, engines: runtime.engines,
  ...(runtime.isolatedProfileId && { isolatedProfileId: runtime.isolatedProfileId }),
  diskAccess: resolvePolicy(item.id, diskAccess).policy,
});

export async function createOnboarding({ path, credentials, builtin, discover }) {
  let settings;
  let catalog;
  let attempt;
  let candidate;
  let committing = false;
  let repair = false;
  let credentialRecovery = false;
  let available = new Map();
  let previousAccount;

  async function restore() {
    try {
      const config = await readLocalJson(path, saved, null);
      if (!config) {
        await credentials.list();
        return;
      }
      previousAccount = config.account;
      const external = config.runtimes.some(item => item.id !== 'builtin') ? await discover() : [];
      const resolved = new Map();
      for (const item of config.runtimes) {
        if (item.id === 'builtin') {
          if (!config.account) continue;
          try {
            const store = scopedStore(credentials, config.account);
            const credential = await store.read(config.account.provider);
            if (credential?.type !== config.account.type || !await builtin.restore({ ...config.account, ...item }, store)) continue;
            resolved.set(item.id, { ...item, ...config.account, store, diskAccess: config.diskAccess });
          } catch (failure) {
            if (failure instanceof CredentialUnreadableError) credentialRecovery = true;
          }
        } else {
          const runtime = external.find(probe => probe.id === item.id && probe.status === 'ready');
          if (!runtime || !listed(runtime.engines, item)) continue;
          resolved.set(item.id, cliBinding(item, runtime, config.diskAccess));
        }
      }
      if (!resolved.size) throw new Error('配置需要修复。');
      available = resolved;
      settings = config;
    } catch (failure) {
      repair = true;
      if (failure instanceof CredentialUnreadableError) credentialRecovery = true;
    }
  }

  function cancel() {
    attempt?.abort();
    attempt = undefined;
    candidate = undefined;
  }

  const canRepairBuiltin = () => Boolean(settings && !available.has('builtin') &&
    settings.runtimes.some(item => item.id === 'builtin'));
  const restored = restore();
  const view = async () => {
    await restored;
    return { ready: Boolean(settings), repair, ...(canRepairBuiltin() && { builtinRepair: true }),
      ...(credentialRecovery && { credentialRecovery }), choices: [...available.values()].map(({ id, model, effort }) => ({ id, model, effort })) };
  };
  return {
    status: view,
    catalog: () => catalog ??= builtin.catalog().catch(error => { catalog = undefined; throw error; }),
    cancel,
    async authenticate(raw) {
      await restored;
      if ((settings && !canRepairBuiltin()) || committing || attempt) throw new Error('当前无法开始认证。');
      const input = auth.safeParse(raw);
      if (!input.success) throw new Error('请选择厂商并输入有效凭据。');
      cancel();
      const controller = new AbortController();
      attempt = controller;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(input.data.type === 'oauth' ? 180000 : 20000)]);
      try {
        const work = async () => {
          const credential = await builtin.authenticate(input.data, signal);
          const models = await builtin.models(input.data.provider, credential);
          if (!models.length || credential?.type !== input.data.type) throw new Error();
          return { credential, models };
        };
        const aborted = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
        const { credential, models } = await Promise.race([work(), aborted]);
        signal.throwIfAborted();
        if (attempt !== controller) throw new Error();
        candidate = { provider: input.data.provider, type: input.data.type, credential, models };
        return { provider: candidate.provider, models };
      } catch {
        if (controller.signal.aborted) throw new Error('认证已取消，可以重试。');
        if (signal.aborted) throw new Error('认证超时，请重试。');
        throw new Error(input.data.type === 'oauth' ? '未完成订阅授权，请重试。' : '无法验证 API key，请检查凭据或网络后重试。');
      } finally {
        if (attempt === controller) attempt = undefined;
      }
    },
    async finish(raw) {
      await restored;
      const repairingBuiltin = canRepairBuiltin();
      if ((settings && !repairingBuiltin) || attempt || committing) throw new Error('当前无法保存配置。');
      const parsed = (repairingBuiltin ? builtinRepair : completion).safeParse(raw);
      if (!parsed.success) throw new Error('请选择有效的 Runtime、模型和思考强度。');
      committing = true;
      const accountCandidate = candidate;
      try {
        const requested = repairingBuiltin ? [parsed.data.restoreBuiltin] : parsed.data.runtimes;
        // A workbench repair cannot re-probe or replace other runtimes or their disk policy.
        const diskAccess = repairingBuiltin ? settings.diskAccess : parsed.data.diskAccess;
        const runtimes = repairingBuiltin
          ? settings.runtimes.map(item => item.id === 'builtin' ? requested[0] : item)
          : requested;
        const external = requested.some(item => item.id !== 'builtin') ? await discover() : [];
        const next = repairingBuiltin ? new Map(available) : new Map();
        let account;
        for (const item of requested) {
          if (item.id === 'builtin') {
            if (!accountCandidate || accountCandidate !== candidate || !listed(accountCandidate.models, item)) throw new Error('请先验证账号并选择可用的模型。');
            account = { provider: accountCandidate.provider, type: accountCandidate.type, ref: randomUUID() };
            next.set(item.id, { ...item, ...account, store: scopedStore(credentials, account), diskAccess });
          } else {
            const runtime = external.find(probe => probe.id === item.id && probe.status === 'ready');
            if (!runtime || !listed(runtime.engines, item)) throw new Error('本机 Runtime 或模型不再可用，请重新检测。');
            next.set(item.id, cliBinding(item, runtime, diskAccess));
          }
        }
        if (account && credentialRecovery && !parsed.data.recoverCredentials) {
          throw new Error('请确认保留旧密文并重新配置。');
        }
        let savedCredential = false;
        const config = { format: 1, diskAccess, runtimes, account };
        const saveSettings = () => writeLocalJson(path, config);
        try {
          if (account && credentialRecovery) {
            await credentials.recover(account.ref, accountCandidate.credential, saveSettings);
          } else {
            if (account) {
              await credentials.modify(account.ref, async () => accountCandidate.credential);
              savedCredential = true;
            }
            await saveSettings();
          }
          settings = config;
          available = new Map(runtimes.filter(item => next.has(item.id)).map(item => [item.id, next.get(item.id)]));
          repair = false;
          credentialRecovery = false;
        } catch (failure) {
          if (savedCredential) await credentials.delete(account.ref).catch(() => {});
          if (failure instanceof CredentialUnreadableError) {
            credentialRecovery = true;
            throw new Error('旧凭据无法读取。请确认保留旧密文并重新配置。');
          }
          throw new Error('无法保存配置，请确认系统钥匙串和应用数据目录可用。');
        }
        if (previousAccount) await credentials.delete(previousAccount.ref).catch(() => {});
        cancel();
        return view();
      } finally {
        committing = false;
      }
    },
    binding: id => available.get(id),
    choices: () => [...available.values()].map(({ id, model, effort }) => ({ id, model, effort })),
  };
}
