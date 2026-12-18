import { useEffect, useId, useRef, useState } from 'react';
import { chooseModel, effortLabel, runtimeLabel } from './onboarding.jsx';

import { OnboardingIcon } from './onboarding-art.jsx';

export const windows = window.scenix.platform === 'win32';

// Lucide outlines; kept inline so the shell has no icon or network dependency.
const icons = {
  plus: <path d="M5 12h14M12 5v14" />,
  send: <path d="m5 12 7-7 7 7M12 19V5" />,
  sheet: <><path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" /><path d="M14 2v5a1 1 0 0 0 1 1h5M8 13h2M14 13h2M8 17h2M14 17h2" /></>,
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
    strokeWidth={windows ? 1.8 : 1.75} strokeLinecap="round" strokeLinejoin="round">
    {windows && name === 'chart' ? <path d="M5 21v-6M12 21V3M19 21V9" /> : icons[name]}
  </svg>;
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

export function RuntimeControl({ options, changing, onChange, onRecoverBuiltin }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef(null);
  const anchor = useRef(null);
  const popupId = useId();
  const selected = options?.selection;
  const queued = options?.queuedSelection;
  const target = queued ?? selected;
  const choice = options?.choices?.find(item => item.id === target?.id);
  const targetModel = choice?.models.find(item => item.id === target?.model);
  const currentModel = options?.choices?.find(item => item.id === selected?.id)?.models.find(item => item.id === selected?.model);
  const label = selected?.id === 'fixture' ? 'Pi' : runtimeLabel[selected?.id] ?? 'Runtime';
  const pending = queued && `本轮完成后切换：${runtimeLabel[queued.id] ?? label}`;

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
        aria-description={pending ?? (onRecoverBuiltin ? 'Scenix 内置需要恢复' : undefined)}
        aria-expanded={open} aria-controls={open ? popupId : undefined} onClick={() => setOpen(!open)}>
        {label} {pending ? <span className="runtime-pending" aria-hidden="true">本轮完成后切换</span> : selected && <small>{currentModel?.label ?? selected.model}{windows && selected.effort !== 'default' && selected.effort !== 'off' && ` · ${effortLabel[selected.effort]}`}</small>} {onRecoverBuiltin && <span aria-hidden="true">· 内置待恢复</span>} <Icon name="chevron" />
      </button>
      {open && (
        <section id={popupId} className="runtime-popover" role="dialog" aria-label="Runtime">
          <div className="popover-heading">
            <span>Runtime</span>
            <button type="button" className="secondary" aria-label="收起" onClick={() => {
              setOpen(false);
              trigger.current?.focus();
            }}>{windows ? <Icon name="close" /> : '收起'}</button>
          </div>
          {onRecoverBuiltin && <button type="button" className="secondary" onClick={() => {
            setOpen(false);
            trigger.current?.focus();
            onRecoverBuiltin();
          }}>恢复 Scenix 内置</button>}
          {windows && selected && choice ? <WindowsPicker {...{ options, target, selected, choice, changing, onChange, targetModel, currentModel, queued }} />
            : selected && choice ? <>
            <div className="runtime-current">
              <strong>{label}</strong><Icon name="check" />
              <small>{currentModel?.label ?? selected.model} · 思考：{effortLabel[selected.effort]}</small>
              {queued && <small role="status">待切换至：{runtimeLabel[queued.id] ?? label}</small>}
            </div>
            {choice.models.length > 0 && <div className="runtime-selectors">
              {options.choices.length > 1 && <label>Runtime<select value={target.id} disabled={changing}
                onChange={event => onChange(event.target.value === selected.id ? selected : options.choices.find(item => item.id === event.target.value))}>
                {options.choices.map(item => <option value={item.id} key={item.id}>{runtimeLabel[item.id]}</option>)}
              </select></label>}
              <label>模型<select value={target.model} disabled={changing}
                onChange={event => onChange(chooseModel(target, choice.models, event.target.value))}>
                {choice.models.map(item => <option value={item.id} key={item.id}>{item.label}</option>)}
              </select></label>
              <label>思考强度<select value={target.effort} disabled={changing}
                onChange={event => onChange({ ...target, effort: event.target.value })}>
                {targetModel?.levels.map(level => <option value={level} key={level}>{effortLabel[level]}</option>)}
              </select></label>
            </div>}
          </> : <p aria-live="polite">{options ? '无法读取 Runtime 配置。' : '正在读取 Runtime 配置'}</p>}
        </section>
      )}
    </div>
  );
}

function WindowsPicker({ options, target, selected, choice, changing, onChange, targetModel, currentModel, queued }) {
  const group = useId();
  return <>
    <div className="runtime-rows" role="radiogroup" aria-label="Runtime">
      {options.choices.map(item => {
        const label = item.id === 'fixture' ? 'Pi' : runtimeLabel[item.id];
        return <label className="rt-row" key={item.id}>
          <input type="radio" name={group} checked={target.id === item.id} aria-label={label}
            disabled={changing} onChange={() => onChange(item.id === selected.id ? selected : item)} />
          <OnboardingIcon name={item.id === 'fixture' ? 'pi' : item.id} />
          <b>{label}</b>
          <small>{item.id === selected.id ? '当前使用' : ''}</small>
          {item.id === target.id && <Icon name="check" />}
        </label>;
      })}
    </div>
    {queued && <p role="status">待切换至：{runtimeLabel[queued.id] ?? 'Pi'}</p>}
    {choice.models.length > 0 && <div className="runtime-selectors">
      <label>模型<select value={target.model} disabled={changing}
        onChange={event => onChange(chooseModel(target, choice.models, event.target.value))}>
        {choice.models.map(item => <option value={item.id} key={item.id}>{item.label}</option>)}
      </select></label>
      <div className="level-picker" role="radiogroup" aria-label="思考强度">
        <span>思考强度</span>
        <div className="seg">{targetModel?.levels.map(level =>
          <label key={level}>
            <input type="radio" name={group + '-level'} checked={target.effort === level}
              disabled={changing} onChange={() => onChange({ ...target, effort: level })} />
            <span>{effortLabel[level]}</span>
          </label>)}</div>
      </div>
    </div>}
    {(!choice.models.length || queued) && <small className="runtime-summary">
      {currentModel?.label ?? selected.model} · 思考：{effortLabel[selected.effort]}
    </small>}
  </>;
}

export function DataPicker({ label, children, accept, disabled, onPick, inputRef }) {
  return (
    <label className="import">
      <span>{children}</span>
      <input type="file" ref={inputRef} aria-label={label} accept={accept} disabled={disabled} onChange={event => {
        const file = event.target.files[0];
        if (file) onPick(file);
        event.target.value = '';
      }} />
    </label>
  );
}

export function Composer({ draft, setDraft, prompt, busy, ready, submit, children, attachment }) {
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
      <button type="submit" aria-label="发送" disabled={!ready || busy || !draft.trim()}>{windows ? <Icon name="send" /> : '发送'}</button>
      {windows && attachment}
    </form>
  </footer>;
}

export function ChatEmpty({ dragging, canImport, accept, onImport, inputRef }) {
  if (windows) return <section className="chat-empty">
    <Icon name="sheet" />
    <h2>{dragging ? '松开以导入数据' : '拖入 CSV 或 Excel 开始分析'}</h2>
    <p>数据只在本机解析，也可以直接在下方提问。</p>
    <button type="button" className="win-primary" disabled={!canImport} onClick={() => inputRef.current?.click()}>选择文件</button>
  </section>;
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
