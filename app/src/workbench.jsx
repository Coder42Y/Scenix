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

export function RuntimeControl({ workspaceId }) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState(null);
  const trigger = useRef(null);
  const anchor = useRef(null);
  const popupId = useId();

  async function readStatus() {
    setStatus({ state: 'loading' });
    try {
      setStatus(await window.scenix.request(workspaceId, { kind: 'pi-status' }) ?? { state: 'empty' });
    } catch {
      setStatus({ state: 'error' });
    }
  }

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
      <button type="button" ref={trigger} className="runtime-chip" aria-label="Pi Runtime" aria-haspopup="dialog"
        aria-expanded={open} aria-controls={open ? popupId : undefined} onClick={() => {
          setOpen(!open);
          if (!open && status?.state !== 'loading') void readStatus();
        }}>
        Pi {status?.state === 'ready' && <small>{status.model}</small>} <Icon name="chevron" />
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
          {status?.state === 'ready' ? (
            <div className="runtime-current">
              <div><strong>Pi</strong><span>内置 Runtime · 当前使用</span></div><Icon name="check" />
              <small>{status.model} · 思考{status.thinking === 'off' ? '关闭' : `：${status.thinking}`}</small>
            </div>
          ) : status?.state === 'loading' ? <p aria-live="polite">正在读取 Runtime 配置</p>
            : status?.state === 'empty' ? <p>Pi 未连接。先在 Pi 中登录订阅服务或配置 API key。</p>
            : <p className="error-text">Pi 配置不可用。确认本机凭据及模型配置后，重新打开 Scenix。</p>}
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

export function PrivacyInspector({ id, close, samples, updateSamples, sampleError, busy, restored, request }) {
  const state = request?.failed || request?.status >= 400 ? 'error'
    : !request ? 'empty' : request.status === null ? 'loading' : 'ready';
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
      <p className={`inspector-note ${state === 'error' ? 'error-text' : ''}`} aria-live="polite">
        {state === 'empty' ? '本次打开应用后暂无模型请求'
          : state === 'loading' ? '等待服务返回'
          : request.status !== null ? `最近一条请求 · HTTP ${request.status}` : '未收到模型服务响应'}
      </p>
      <textarea aria-label="请求内容" spellCheck={false} readOnly value={request?.body ?? ''}
        placeholder="发出第一个问题后，这里会显示请求体。" />
    </aside>
  );
}
