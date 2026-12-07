import { useEffect, useId, useRef, useState } from 'react';

// Lucide outlines; kept inline so the shell has no icon or network dependency.
const icons = {
  sessions: <><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M9 3v18" /></>,
  chevron: <path d="m6 9 6 6 6-6" />,
  check: <path d="m20 6-11 11-5-5" />,
  next: <path d="m9 18 6-6-6-6" />,
  chart: <><path d="M3 3v18h18M8 16v-3m4 3V8m4 8v-5" /></>,
  maximize: <path d="M15 3h6v6M9 21H3v-6m0 6 6-6M21 3l-6 6" />,
  minimize: <path d="M21 3l-6 6m0-6v6h6M3 21l6-6m0 6v-6H3" />,
  close: <path d="m18 6-12 12M6 6l12 12" />,
  loading: <path d="M21 12a9 9 0 1 1-9-9" />,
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

export function Composer({ draft, setDraft, prompt, busy, ready, submit, children }) {
  const [composing, setComposing] = useState(false);
  const hintId = useId();
  const showGhost = draft === '' && !composing;
  return <footer className="composer">
    {children}
    <form onSubmit={submit}>
      <div className="composer-input">
        {showGhost && <div className="ghost-overlay" id={hintId}>
          <span>{prompt}</span><small><kbd>Tab</kbd> / <kbd>→</kbd></small>
        </div>}
        <textarea aria-label="问题" aria-describedby={showGhost ? hintId : undefined} maxLength={18000} value={draft}
          onChange={event => setDraft(event.target.value)} onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)} onKeyDown={event => {
            if (composing || event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (ready && showGhost && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey
              && (event.key === 'Tab' || event.key === 'ArrowRight') && !event.repeat) {
              event.preventDefault();
              const input = event.currentTarget;
              setDraft(prompt);
              requestAnimationFrame(() => input.setSelectionRange(prompt.length, prompt.length));
            } else if (event.key === 'Enter' && !event.shiftKey) submit(event);
          }} />
      </div>
      <button type="submit" disabled={!ready || busy || !draft.trim()}>发送</button>
    </form>
  </footer>;
}

export function ChatEmpty({ dragging, canImport, accept, onImport }) {
  return <section className="chat-empty">
    <h2>分析工作台</h2>
    <div className="drop-zone">
      <Icon name="file" />
      <h3>{dragging ? '松开以导入数据' : '拖入 CSV 或 Excel'}</h3>
      <p>数据在本地解析，也可以直接输入问题。</p>
      <DataPicker label="导入 CSV" accept={accept} disabled={!canImport} onPick={onImport}>选择文件</DataPicker>
    </div>
  </section>;
}
