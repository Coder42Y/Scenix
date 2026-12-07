import { z } from 'zod';

const id = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
const revision = z.number().int().nonnegative();
export const runtimeDocument = z.strictObject({
  selectedRuntimeId: id, bindingEpoch: revision, revision,
  awaitingFirstPrompt: z.boolean(), handoffNeeded: z.boolean(),
  hasContext: z.boolean(), inFlight: z.boolean().optional(), sessionTurnId: z.string().uuid().optional(),
  recovery: z.strictObject({ runtimeId: id, reason: z.enum(['unavailable', 'failed']) }).optional(),
});
export const initialRuntime = {
  selectedRuntimeId: 'pi', bindingEpoch: 0, revision: 0,
  awaitingFirstPrompt: false, handoffNeeded: false, hasContext: false,
};

export function createRuntimeState({ workspaceId, stored = initialRuntime, available, save, publish, seen = [] }) {
  let state = { ...stored };
  let phase = 'idle';
  let pendingRuntimeId;
  let lease;
  let local = false;
  let blocked = Boolean(stored.inFlight && stored.selectedRuntimeId !== 'pi');
  const accepted = new Set(seen);
  let serial = Promise.resolve();
  function run(fn) {
    const next = serial.then(fn);
    serial = next.catch(() => {});
    return next;
  }
  const snapshot = () => ({
    workspaceId, selectedRuntimeId: state.selectedRuntimeId, bindingEpoch: state.bindingEpoch,
    revision: state.revision, awaitingFirstPrompt: state.awaitingFirstPrompt, handoffNeeded: state.handoffNeeded,
    recovery: state.recovery, pendingRuntimeId, phase, blocked,
  });
  const changed = () => { state = { ...state, revision: state.revision + 1 }; publish(snapshot()); };
  const current = value => Boolean(lease && value === lease);
  async function canUse(target) {
    try { return await available(target); } catch { return false; }
  }
  async function commit(patch) {
    // Durable transitions run only without a live lease: save the same revision
    // that will be published, and keep it unchanged if the write fails.
    const next = { ...state, ...patch, revision: state.revision + 1 };
    await save(next);
    state = next;
  }
  const switchPatch = target => ({ selectedRuntimeId: target, bindingEpoch: state.bindingEpoch + 1,
    awaitingFirstPrompt: true, handoffNeeded: state.hasContext, recovery: undefined, sessionTurnId: undefined });
  const result = outcome => ({ outcome, snapshot: snapshot() });

  async function settle(finished, success) {
    if (finished ? !current(finished) : !local) return;
    lease = undefined;
    local = false;
    phase = finished ? (success ? 'complete' : 'failed') : phase;
    const target = pendingRuntimeId;
    pendingRuntimeId = undefined;
    const before = state.revision;
    try {
      if (finished) await commit({ inFlight: false, hasContext: state.hasContext || success,
        ...(success && { awaitingFirstPrompt: false, handoffNeeded: false,
          sessionTurnId: state.awaitingFirstPrompt ? finished.turnId : state.sessionTurnId }) });
      if (target) {
        if (await canUse(target)) {
          try { await commit(switchPatch(target)); }
          catch {
            try { await commit({ recovery: { runtimeId: target, reason: 'failed' } }); }
            catch { state = { ...state, recovery: { runtimeId: target, reason: 'failed' } }; }
          }
        } else await commit({ recovery: { runtimeId: target, reason: 'unavailable' } });
      }
    } catch (error) {
      blocked = true;
      phase = 'failed';
      throw error;
    } finally {
      if (state.revision !== before) publish(snapshot());
      else if (target || finished) changed();
    }
  }

  return {
    snapshot, current,
    nativeSessionTurn: value => current(value) && (state.sessionTurnId ?? (state.awaitingFirstPrompt ? value.turnId : undefined)),
    select: (target, expected) => run(async () => {
      if (expected !== state.revision) return result('conflict');
      if (blocked) return result('unavailable');
      if (target === state.selectedRuntimeId) {
        if (pendingRuntimeId) { pendingRuntimeId = undefined; changed(); }
        return result('unchanged');
      }
      if (!(await canUse(target))) return result('unavailable');
      if (expected !== state.revision) return result('conflict');
      if (lease || local) {
        pendingRuntimeId = target;
        changed();
        return result('deferred');
      }
      try { await commit(switchPatch(target)); }
      catch { state = { ...state, recovery: { runtimeId: target, reason: 'failed' } }; changed(); return result('unavailable'); }
      publish(snapshot());
      return result('applied');
    }),
    confirm: expected => run(async () => {
      if (expected !== state.revision) return result('conflict');
      if (!state.recovery || blocked || lease || local) return result('unchanged');
      await commit({ recovery: undefined });
      publish(snapshot());
      return result('applied');
    }),
    begin: (turnId, kind) => run(async () => {
      if (blocked || state.recovery) throw new Error('请先确认当前 Runtime 状态。');
      if (lease || local) throw new Error('请等待当前操作完成。');
      if (accepted.has(turnId)) throw new Error('这条请求已接收。');
      if (kind !== 'prompt' && state.awaitingFirstPrompt) throw new Error('请从输入框继续。');
      await commit({ inFlight: true });
      accepted.add(turnId);
      lease = Object.freeze({ workspaceId, turnId, runtimeId: state.selectedRuntimeId, bindingEpoch: state.bindingEpoch });
      phase = 'queued';
      publish(snapshot());
      return lease;
    }),
    setPhase(value, next) {
      if (!current(value) || phase === next) return;
      phase = next;
      changed();
    },
    failClosed(value) {
      if (!current(value)) return;
      lease = undefined;
      blocked = true;
      phase = 'failed';
      changed();
    },
    finish: (value, success) => run(() => settle(value, success)),
    beginLocal: () => run(() => {
      if (lease || local) throw new Error('请等待当前操作完成。');
      local = true;
    }),
    finishLocal: () => run(() => settle()),
  };
}
