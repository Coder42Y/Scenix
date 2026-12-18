import { randomUUID } from 'node:crypto';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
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

function scheduleDeadline(callback, delay) {
  const timer = setTimeout(callback, delay);
  timer.unref();
  return () => clearTimeout(timer);
}

export function createApprovalLifetime({ timeoutMs, now = () => performance.now(), schedule = scheduleDeadline, onStop }) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let deadline;
  let unschedule;
  function stop(cancelRuntime = true) {
    if (signal.aborted) return;
    lifetime.abort(new Error('所属请求已结束。'));
    unschedule?.();
    onStop(cancelRuntime);
  }
  function expire() {
    if (signal.aborted) return;
    const remaining = deadline - now();
    if (remaining <= 0) stop();
    else unschedule = schedule(expire, Math.ceil(remaining));
  }
  function check() {
    // Timer dispatch can be late. Authorization always uses the monotonic clock.
    if (deadline !== undefined && now() >= deadline) stop();
    signal.throwIfAborted();
  }
  return { signal, stop, check, start() {
    check();
    if (deadline !== undefined) return;
    deadline = now() + timeoutMs;
    unschedule = schedule(expire, timeoutMs);
  } };
}

export async function writeApprovedExport({ permissions, project, filename, contents, signal, checkActive, onceOnly, onDeny, resolveFolder = realpath }) {
  const { folder, label } = project;
  await permissions.request(`将仪表盘的聚合结果导出到 ${label}/${filename}。`, { signal, checkActive, onceOnly, onDeny });
  if (await resolveFolder(folder) !== folder) throw new Error('项目文件夹已经变更。');
  const csv = contents();
  // No await between the operation/turn check and initiating the exclusive write.
  checkActive?.();
  signal?.throwIfAborted();
  await writeFile(join(folder, filename), csv, { flag: 'wx' });
  return filename;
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
    if (!entry.committing && clear(entry)) {
      if (entry.checkActive) publish({ type: 'phase', phase: 'running' }); // The runtime is still settling, not waiting for approval.
      entry.decision.reject(new Error('所属请求已结束，审批已作废。'));
    }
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
    async request(summary, { onceOnly = false, signal, checkActive, onDeny } = {}) {
      checkActive?.();
      signal?.throwIfAborted();
      const allowed = !onceOnly && await trusted();
      checkActive?.();
      signal?.throwIfAborted();
      if (closed) throw new Error('会话已关闭。');
      if (allowed) return;
      if (approval) throw new Error('请先处理当前审批。');
      const id = randomUUID();
      const decision = Promise.withResolvers();
      const entry = approval = { id, decision, onceOnly, checkActive, onDeny };
      const abort = () => invalidate(entry);
      signal?.addEventListener('abort', abort, { once: true });
      try {
        publish({ type: 'approval', approval: { id, summary, ...(onceOnly && { onceOnly: true }) } });
        publish({ type: 'phase', phase: 'awaiting' });
        await decision.promise;
        if (entry.cancelled) throw new Error('所属请求已结束。');
        checkActive?.();
        signal?.throwIfAborted();
      } finally {
        signal?.removeEventListener('abort', abort);
      }
    },
    async decide({ id, choice }) {
      const entry = approval;
      if (!entry || entry.id !== id || entry.cancelled) throw new Error('这项操作已结束。');
      if (entry.committing) throw new Error('项目权限正在保存，请稍后重试。');
      // The UUID identifies this pending operation; its captured guard belongs
      // to the originating turn, not the currently selected runtime.
      entry.checkActive?.();
      if (choice === 'always') {
        if (entry.onceOnly) throw new Error('这项操作只能单次批准。');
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
      if (!entry.cancelled || entry.checkActive) publish({ type: 'phase', phase: 'running' });
      if (choice === 'deny') {
        entry.decision.reject(new Error('用户拒绝了这项操作。'));
        // Invoke only the callback captured by the matching pending operation.
        entry.onDeny?.();
      } else entry.decision.resolve();
    },
    revoke: () => setTrust(false),
    close() {
      closed = true;
      if (approval) invalidate(approval);
    },
  };
}
