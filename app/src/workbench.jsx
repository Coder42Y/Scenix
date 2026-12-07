import { useEffect, useId, useRef, useState } from 'react';

// Lucide outlines; kept inline so the shell has no icon or network dependency.
const icons = {
  sessions: <><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M9 3v18" /></>,
  chevron: <path d="m6 9 6 6 6-6" />,
  check: <path d="m20 6-11 11-5-5" />,
  file: <><path d="M6 22h12a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2zM14 2v6h6" /><path d="M8 13h8m-8 4h8" /></>,
};

export function Icon({ name }) {
  return <svg className="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">{icons[name]}</svg>;
}

export function useMedia(query) {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const update = () => setMatches(media.matches);
    media.addEventListener('change', update);
    update();
    return () => media.removeEventListener('change', update);
  }, [query]);
  return matches;
}

export const runtimeName = id => ({ pi: 'Pi', codex: 'Codex', 'fixture-cli': 'Fixture CLI' })[id] ?? id;

export function RuntimeControl({ status, refresh, select, drawerOpen }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const trigger = useRef(null);
  const anchor = useRef(null);
  const popupId = useId();

  const selected = runtimeName(status?.selectedRuntimeId ?? 'pi');
  const option = status?.options?.find(item => item.id === status.selectedRuntimeId);
  async function operation(fn) {
    setLoading(true);
    setError('');
    try { await fn(); }
    catch (failure) { setError(failure.message); }
    finally { setLoading(false); }
  }

  useEffect(() => { if (drawerOpen) setOpen(false); }, [drawerOpen]);

  useEffect(() => {
    if (!open) return;
    function dismiss(event) {
      if (!anchor.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);

  return (
    <div className="runtime-anchor" ref={anchor} onKeyDown={event => {
      if (open && event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }
    }}>
      <button type="button" ref={trigger} className="runtime-chip" aria-label={`${selected} Runtime`} aria-haspopup="dialog"
        aria-expanded={open} aria-controls={open ? popupId : undefined} onClick={() => {
          setOpen(!open);
          if (!open) void operation(refresh);
        }}>
        {selected} {status?.recovery ? <span>未切换</span> : status?.pendingRuntimeId ? <span>待切换</span>
          : option?.state === 'ready' && <small>{option.model}</small>} <Icon name="chevron" />
      </button>
      {open && (
        <section id={popupId} className="runtime-popover" role="dialog" aria-label="Runtime">
          <div className="popover-heading">
            <span>Runtime</span>
            <button type="button" className="secondary" onClick={() => {
              setOpen(false);
              trigger.current?.focus();
            }}>收起</button>
          </div>
          {status?.options?.map(item => (
            <button key={item.id} type="button" className={item.id === status.selectedRuntimeId ? 'runtime-current' : 'secondary runtime-option'}
              aria-pressed={item.id === status.selectedRuntimeId} disabled={loading || !item.available || status.blocked}
              onClick={() => void operation(() => select(item.id))}>
              <span><strong>{item.label}</strong>{!item.available ? ' · 不可用' : item.id === status.selectedRuntimeId
                ? ' · 当前使用' : status.pendingRuntimeId === item.id ? ' · 本轮完成后切换' : ''}</span>
              {item.available && item.id === status.selectedRuntimeId && <Icon name="check" />}
              {item.model && <small>{item.model} · 思考{item.thinking === 'off' ? '关闭' : `：${item.thinking}`}</small>}
            </button>
          ))}
          {loading && !status?.options && <p aria-live="polite">正在读取 Runtime 配置</p>}
          {option?.state === 'empty' && <p>Pi 未连接。先在 Pi 中登录订阅服务或配置 API key。</p>}
          {option?.state === 'error' && <p className="error-text">Pi 配置不可用。确认本机凭据及模型配置后，重新打开 Scenix。</p>}
          {status?.pendingRuntimeId && <p>正在使用 {selected}／本轮完成后切换到 {runtimeName(status.pendingRuntimeId)}。{status.phase === 'awaiting' && '切换不会打断或代替审批。'}</p>}
          {error && <p role="alert">{error}</p>}
        </section>
      )}
    </div>
  );
}

export function DataPicker({ label, children, accept, disabled, onPick }) {
  return (
    <label className="import">
      <span>{children}</span>
      <input type="file" aria-label={label} accept={accept} disabled={disabled} onChange={event => {
        const file = event.target.files[0];
        if (file) onPick(file);
        event.target.value = '';
      }} />
    </label>
  );
}

export function PrivacyInspector({ id, close, samples, updateSamples, sampleError, busy, restored, observation, runtime }) {
  const requests = observation?.requests ?? [];
  const cli = requests.filter(item => item.kind === 'cli');
  const provider = requests.filter(item => item.kind === 'provider');
  const request = provider.at(-1);
  const previous = Boolean(observation && runtime && observation.bindingEpoch !== runtime.bindingEpoch);
  const firstNotSent = runtime?.awaitingFirstPrompt && (!observation || previous);
  const state = request?.status >= 400 ? 'error' : !request ? 'empty' : request.status === null ? 'loading' : 'ready';
  return (
    <aside id={id} className="request-inspector" aria-label="已发给模型的内容">
      <header className="panel-heading">
        <h2>已发给模型的内容</h2>
        <button className="secondary" type="button" onClick={close}>收起</button>
      </header>
      <div>
        <label className="sample-setting">
          <input type="checkbox" checked={samples} disabled={busy || !restored}
            aria-describedby={sampleError ? `${id}-sample-error` : undefined}
            onChange={event => updateSamples(event.target.checked)} />
          发送少量样本行
        </label>
        {sampleError && <p id={`${id}-sample-error`} className="sample-error" role="alert">{sampleError}</p>}
      </div>
      <div className={`inspector-note ${state === 'error' ? 'error-text' : ''}`} aria-live="polite">
        {firstNotSent && <p>切换至 {runtimeName(runtime.selectedRuntimeId)} 后尚未发出首轮请求。</p>}
        {observation && <p>{previous ? '下面是上一轮' : '本轮'} · {runtimeName(observation.runtimeId)}</p>}
        {!cli.length && <p>{state === 'empty' ? '本次打开应用后暂无模型请求'
          : state === 'loading' ? '已观察出站请求体 · 服务响应未验证'
          : `最近一条请求 · HTTP ${request.status}`}</p>}
      </div>
      <div className="inspector-requests">
        {cli.length > 0 && <details open><summary>App 已交给 CLI · 已记录</summary>
          <p>仅记录 CLI 实收，不代表模型收到。</p>
          {cli.map(item => <pre key={item.requestId}>{item.body}</pre>)}
        </details>}
        {cli.length > 0 && <details open><summary>Provider 请求／响应 · {provider.length ? '部分已观测' : '未验证'}</summary>
          <p>Provider 请求正文：{request?.body ? '已观测' : '未验证'}</p>
          <p>Provider 响应正文：未验证</p>
          <p>HTTP 状态：{request?.status != null ? `HTTP ${request.status}` : '未验证'}</p>
        </details>}
        {(!cli.length || provider.length > 0) && <textarea aria-label="请求内容" spellCheck={false} readOnly value={request?.body ?? ''}
          placeholder="发出第一个问题后，这里会显示请求体。" />}
        {provider.slice(0, -1).map((item, index) => <details key={item.requestId}>
          <summary>同轮第 {index + 1} 条请求 · {item.status === null ? '响应未验证' : `HTTP ${item.status}`}</summary>
          <pre>{item.body}</pre>
        </details>)}
      </div>
    </aside>
  );
}
