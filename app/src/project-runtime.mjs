import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { writeLocalText } from './local-json.mjs';

export function createRunQueue(limit) {
  let running = 0;
  const waiting = [];
  return {
    async run(task, onWait) {
      if (running === limit) {
        onWait();
        await new Promise((resolve, reject) => waiting.push({ resolve, reject }));
      } else {
        running++;
      }
      try {
        return await task();
      } finally {
        const next = waiting.shift();
        if (next) next.resolve();
        else running--;
      }
    },
    close() {
      for (const entry of waiting.splice(0)) entry.reject(new Error('应用已关闭。'));
    },
  };
}

export function createPermissions({ path, publish }) {
  let approval;
  let closed = false;
  let updatingTrust = false;
  async function trusted() {
    try {
      return (await readFile(path, 'utf8')) === 'allow-all';
    } catch (failure) {
      if (failure.code === 'ENOENT') return false;
      throw failure;
    }
  }

  function clear(entry) {
    if (approval !== entry) return false;
    approval = undefined;
    publish({ type: 'approval', approval: null });
    return true;
  }

  function invalidate(entry) {
    entry.cancelled = true;
    // An explicit, accepted policy write owns the decision until it settles.
    if (!entry.committing && clear(entry)) entry.decision.reject(new Error('所属请求已结束，审批已作废。'));
  }

  async function setTrust(enabled) {
    if (updatingTrust) throw new Error('项目权限正在保存，请稍后重试。');
    updatingTrust = true;
    try {
      await writeLocalText(path, enabled ? 'allow-all' : 'ask');
      publish({ type: 'trust', enabled });
    } finally {
      updatingTrust = false;
    }
  }

  return {
    trusted,
    async request(summary, { onceOnly = false, signal } = {}) {
      signal?.throwIfAborted();
      const allowed = !onceOnly && await trusted();
      signal?.throwIfAborted();
      if (closed) throw new Error('会话已关闭。');
      if (allowed) return;
      if (approval) throw new Error('请先处理当前审批。');
      const id = randomUUID();
      const decision = Promise.withResolvers();
      const entry = approval = { id, decision, onceOnly };
      const abort = () => invalidate(entry);
      signal?.addEventListener('abort', abort, { once: true });
      try {
        publish({ type: 'approval', approval: { id, summary, ...(onceOnly && { onceOnly: true }) } });
        publish({ type: 'phase', phase: 'awaiting' });
        await decision.promise;
        if (entry.cancelled) throw new Error('所属请求已结束。');
        signal?.throwIfAborted();
      } finally {
        signal?.removeEventListener('abort', abort);
      }
    },
    async decide({ id, choice }) {
      const entry = approval;
      if (!entry || entry.id !== id || entry.cancelled) throw new Error('这项操作已结束。');
      if (entry.committing) throw new Error('项目权限正在保存，请稍后重试。');
      if (choice === 'always') {
        if (entry.onceOnly) throw new Error('读取项目外文件只能单次批准。');
        entry.committing = true;
        try {
          await setTrust(true);
        } catch {
          entry.committing = false;
          if (entry.cancelled) invalidate(entry);
          throw new Error('未能保存项目权限。');
        }
      }
      clear(entry);
      if (!entry.cancelled) publish({ type: 'phase', phase: 'running' });
      if (choice === 'deny') entry.decision.reject(new Error('用户拒绝了这项操作。'));
      else entry.decision.resolve();
    },
    revoke: () => setTrust(false),
    close() {
      closed = true;
      if (approval) invalidate(approval);
    },
  };
}
