import { useEffect, useId, useRef, useState } from 'react';
import { chooseModel, effortLabel, runtimeLabel } from './onboarding.jsx';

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

export function RuntimeControl({ options, busy, onChange, onRecoverBuiltin }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef(null);
  const anchor = useRef(null);
  const popupId = useId();
  const selected = options?.selection;
  const choice = options?.choices.find(item => item.id === selected?.id);
  const model = choice?.models.find(item => item.id === selected?.model);
  const label = selected?.id === 'fixture' ? 'Pi' : runtimeLabel[selected?.id] ?? 'Runtime';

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
      <button type="button" ref={trigger} className="runtime-chip" aria-label={label === 'Runtime' ? label : `${label} Runtime`} aria-haspopup="dialog"
        aria-description={onRecoverBuiltin ? 'Scenix 内置需要恢复' : undefined}
        aria-expanded={open} aria-controls={open ? popupId : undefined} onClick={() => setOpen(!open)}>
        {label} {selected && <small>{model?.label ?? selected.model}</small>} {onRecoverBuiltin && <span aria-hidden="true">· 内置待恢复</span>} <Icon name="chevron" />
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
          {onRecoverBuiltin && <button type="button" className="secondary" onClick={() => {
            setOpen(false);
            trigger.current?.focus();
            onRecoverBuiltin();
          }}>恢复 Scenix 内置</button>}
          {selected && choice ? <>
            <div className="runtime-current">
              <div><strong>{label}</strong><span>当前使用</span></div><Icon name="check" />
              <small>{model?.label ?? selected.model} · 思考：{effortLabel[selected.effort]}</small>
            </div>
            {choice.models.length > 0 && <div className="runtime-selectors">
              {options.choices.length > 1 && <label>Runtime<select value={selected.id} disabled={busy}
                onChange={event => onChange(options.choices.find(item => item.id === event.target.value))}>
                {options.choices.map(item => <option value={item.id} key={item.id}>{runtimeLabel[item.id]}</option>)}
              </select></label>}
              <label>模型<select value={selected.model} disabled={busy}
                onChange={event => onChange(chooseModel(selected, choice.models, event.target.value))}>
                {choice.models.map(item => <option value={item.id} key={item.id}>{item.label}</option>)}
              </select></label>
              <label>思考强度<select value={selected.effort} disabled={busy}
                onChange={event => onChange({ ...selected, effort: event.target.value })}>
                {model?.levels.map(level => <option value={level} key={level}>{effortLabel[level]}</option>)}
              </select></label>
            </div>}
          </> : <p aria-live="polite">{options ? '无法读取 Runtime 配置。' : '正在读取 Runtime 配置'}</p>}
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

export function PrivacyInspector({ id, close, samples, updateSamples, sampleError, busy, restored, request, unavailable }) {
  const state = unavailable ? 'unavailable' : request?.failed || request?.status >= 400 ? 'error'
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
        {state === 'unavailable' ? '本次使用本机 CLI。Scenix 无法查看 CLI 发给模型的完整请求。'
          : state === 'empty' ? '本次打开应用后暂无模型请求'
          : state === 'loading' ? '等待服务返回'
          : request.status !== null ? `最近一条请求 · HTTP ${request.status}` : '未收到模型服务响应'}
      </p>
      <textarea aria-label="请求内容" spellCheck={false} readOnly value={request?.body ?? ''}
        placeholder="发出第一个问题后，这里会显示请求体。" />
    </aside>
  );
}
