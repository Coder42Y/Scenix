import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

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

export function createPermissions({ path, publish, current = () => true }) {
  let approval;
  let closed = false;
  async function trusted() {
    try {
      return (await readFile(path, 'utf8')) === 'allow-all';
    } catch (failure) {
      if (failure.code === 'ENOENT') return false;
      throw failure;
    }
  }

  return {
    trusted,
    get pending() { return Number(Boolean(approval)); },
    async request(summary, owner) {
      const allowed = await trusted();
      if (closed || !current(owner) || approval) throw new Error('这项操作已结束或已有待处理审批。');
      if (allowed) return;
      const id = randomUUID();
      const decision = Promise.withResolvers();
      approval = { id, decision, owner, deciding: false };
      publish({ type: 'approval', approval: { id, summary } });
      publish({ type: 'phase', phase: 'awaiting' });
      await decision.promise;
    },
    async decide({ id, choice }) {
      const entry = approval;
      if (!entry || entry.id !== id || !current(entry.owner) || entry.deciding) throw new Error('这项操作已结束或正在结算。');
      entry.deciding = true;
      try {
        if (choice === 'always') {
          await writeFile(path, 'allow-all', { mode: 0o600 });
          if (closed || approval !== entry) return;
          publish({ type: 'trust', enabled: true });
        }
      } catch (error) {
        entry.deciding = false;
        throw error;
      }
      const { decision } = entry;
      approval = undefined;
      publish({ type: 'approval', approval: null });
      publish({ type: 'phase', phase: 'running' });
      if (choice === 'deny') decision.reject(new Error('用户拒绝了这项操作。'));
      else decision.resolve();
    },
    async revoke() {
      await writeFile(path, 'ask', { mode: 0o600 });
      publish({ type: 'trust', enabled: false });
    },
    close() {
      closed = true;
      approval?.decision.reject(new Error('会话已关闭。'));
      approval = undefined;
    },
  };
}
