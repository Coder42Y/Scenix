import { createContext, useEffect, useRef, useState } from 'react';
import { OnboardingIcon } from './onboarding-art.jsx';
import './onboarding.css';

export const runtimeLabel = {
  'claude-code': 'Claude Code', codex: 'Codex', agy: 'AGY', pi: 'Pi', builtin: 'Scenix 内置',
};
export const effortLabel = { default: '跟随 CLI 默认', off: '关闭', low: '低', medium: '中', high: '高', xhigh: '极高' };
const statusText = { ready: '登录状态已确认', 'signed-out': '尚未登录', unverified: '无法确认登录状态', missing: '未检测到', unsupported: '已安装 · 暂未接入' };
const access = [
  ['ask', '询问', '发送任意文件内容前先问我（项目内也询问）'],
  ['allow', '默认同意', '允许 Runtime 读取并发送文件内容，不逐次询问'],
  ['deny', '拒绝', '只用 Scenix 的数据工具'],
];
const unavailableSubscriptions = [
  ['github-copilot', 'GitHub Copilot'], ['kimi-coding', 'Kimi Code'], ['xai', 'xAI（Grok）'], ['openrouter', 'OpenRouter'],
];
const setupText = text => window.scenix.platform === 'win32'
  ? text.replace(/(^|[，。])请(?=重试|重新|检查|先|选择|使用|在浏览器)/g, '$1') : text;
const textError = error => setupText(error.message.replace(/^Error invoking remote method '[^']+': Error: /, ''));

export function defaultChoice(id, models) {
  const item = models[0];
  if (!item) return undefined;
  return { id, model: item.id, effort: item.levels.includes('medium') ? 'medium' : item.levels[0] };
}

export function chooseModel(choice, models, model) {
  const match = models.find(item => item.id === model);
  if (!match) return choice;
  return { ...choice, model, effort: match.levels.includes(choice.effort) ? choice.effort : defaultChoice(choice.id, [match]).effort };
}

function Tile({ label, detail, icon, version, ...input }) {
  return <label className="ob-tile">
    <input {...input} />
    <span className="ob-badge"><OnboardingIcon name={icon} /></span>
    <span><b>{label}</b><small>{version && <><span className="ob-version">{version}</span> · </>}{detail}</small></span>
    <span className="ob-mark"><OnboardingIcon name="check" /></span>
  </label>;
}

function Section({ label, children }) {
  return <details><summary>{label}<OnboardingIcon name="chevron" /></summary><div className="ob-in">{children}</div></details>;
}

function ProviderName({ id, children }) {
  return <span className="ob-provider-name"><OnboardingIcon name={id} />{children}</span>;
}

function Picker({ id, version, models, selection, onChange }) {
  if (!selection) return null;
  const enabled = models.find(model => model.id === selection.model)?.levels ?? [];
  const visible = enabled.includes('default') ? Object.keys(effortLabel) : Object.keys(effortLabel).slice(1);
  return <section className="ob-picker">
    <h2>{runtimeLabel[id]} {version && <small className="ob-version">{version}</small>}</h2>
    <label>模型<select aria-label={`${runtimeLabel[id]} 的模型`} value={selection.model}
      onChange={event => onChange(chooseModel(selection, models, event.target.value))}>
      {models.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
    </select></label>
    <div className="ob-effort" role="group" aria-label={`${runtimeLabel[id]} 的思考强度`}>
      {visible.map(level => <label key={level}>
        <input type="radio" name={`effort-${id}`} checked={selection.effort === level} disabled={!enabled.includes(level)}
          onChange={() => onChange({ ...selection, effort: level })} />
        <span>{effortLabel[level]}</span>
      </label>)}
    </div>
    {selection.model === 'default' && <small>此 CLI 未提供可选模型目录，使用它自己的默认模型。</small>}
  </section>;
}

export const BuiltinRecovery = createContext(null);

export function Startup({ children }) {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const load = () => {
    setError(false);
    window.scenix.onboardingStatus().then(setStatus, () => setError(true));
  };
  useEffect(load, []);
  if (status?.ready) return <BuiltinRecovery.Provider value={status.builtinRepair ? () => setRecovering(true) : null}>
    {children}
    {recovering && <Onboarding restoreBuiltin initialRecovery={status.credentialRecovery} onExit={() => setRecovering(false)} onReady={next => {
      setStatus(next);
      setRecovering(false);
    }} />}
  </BuiltinRecovery.Provider>;
  if (status) return <Onboarding repair={status.repair} initialRecovery={status.credentialRecovery} onReady={setStatus} />;
  return <main className="onboard"><div className="ob-card">{error
    ? <><p role="alert">无法读取首次配置状态。</p><button onClick={load}>重试</button></>
    : <p role="status">正在读取配置…</p>}</div></main>;
}

function Onboarding({ repair, initialRecovery, onReady, restoreBuiltin = false, onExit }) {
  const [credentialRecovery, setCredentialRecovery] = useState(Boolean(initialRecovery));
  const [recoverCredentials, setRecoverCredentials] = useState(false);
  const [step, setStep] = useState(restoreBuiltin ? 'account' : 'runtime');
  const [runtimes, setRuntimes] = useState([]);
  const [scanning, setScanning] = useState(!restoreBuiltin);
  const [selected, setSelected] = useState(restoreBuiltin ? ['builtin'] : []);
  const [catalog, setCatalog] = useState(null);
  const [keyProvider, setKeyProvider] = useState('openai');
  const [query, setQuery] = useState('');
  const [account, setAccount] = useState(null);
  const [chosen, setChosen] = useState({});
  const [diskAccess, setDiskAccess] = useState('ask');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const marker = useRef(0);
  const heading = useRef(null);
  const keyField = useRef(null);
  const started = useRef(false);
  const dialog = useRef(null);
  const route = restoreBuiltin ? ['account', 'model', 'disk']
    : selected.includes('builtin') ? ['runtime', 'account', 'model', 'disk'] : ['runtime', 'model', 'disk'];
  const at = route.indexOf(step);
  const modelOptions = id => id === 'builtin' ? account?.models ?? [] : runtimes.find(item => item.id === id)?.engines ?? [];
  const choose = () => setChosen(previous => Object.fromEntries(selected.map(id => {
    const models = modelOptions(id);
    const choice = previous[id];
    return [id, models.some(model => model.id === choice?.model && model.levels.includes(choice.effort)) ? choice : defaultChoice(id, models)];
  })));

  async function scan() {
    setScanning(true);
    setError('');
    try {
      const list = await window.scenix.discoverRuntimes();
      const live = list.filter(runtime => runtime.status === 'ready').map(runtime => runtime.id);
      setRuntimes(list);
      const first = !started.current;
      started.current = true;
      const defaults = live.filter(id => id !== 'codex');
      setSelected(previous => {
        if (first) return defaults.length ? defaults : ['builtin'];
        const valid = previous.filter(id => id === 'builtin' || live.includes(id));
        return valid.length ? valid : defaults.length ? defaults : ['builtin'];
      });
    } catch (failure) {
      setSelected(['builtin']);
      setError(textError(failure));
    } finally { setScanning(false); }
  }
  useEffect(() => {
    if (restoreBuiltin) dialog.current.showModal();
    else void scan();
  }, [restoreBuiltin]);
  useEffect(() => { heading.current?.focus(); }, [step]);
  async function loadCatalog() {
    try { setCatalog(await window.scenix.onboardingCatalog()); }
    catch { setError(setupText('无法读取模型厂商，请重试。')); }
  }
  useEffect(() => {
    if (step === 'account' && !catalog) void loadCatalog();
  }, [step, catalog]);

  function clearAuth() {
    marker.current++;
    if (keyField.current) keyField.current.value = '';
    setAccount(null);
    setBusy('');
    setError('');
    return window.scenix.cancelAuthentication();
  }

  async function stopAuthorization() {
    await clearAuth();
    setError('认证已取消，可以重试。');
  }

  async function authenticate(type) {
    if (busy) return;
    const key = keyField.current?.value;
    if (keyField.current) keyField.current.value = '';
    setAccount(null);
    setError('');
    const mine = ++marker.current;
    setBusy(type === 'oauth' ? setupText('请在浏览器完成登录') : '正在测试连接');
    try {
      const result = await window.scenix.authenticate(type === 'oauth'
        ? { type, provider: 'openai-codex' }
        : { type, provider: keyProvider, key });
      if (marker.current !== mine) return;
      setChosen(previous => ({ ...previous, builtin: defaultChoice('builtin', result.models) }));
      setAccount(result);
    } catch (failure) {
      if (marker.current === mine) setError(textError(failure));
    } finally {
      if (marker.current === mine) setBusy('');
    }
  }

  async function next(event) {
    event.preventDefault();
    if (busy || (step === 'account' && !account)) return;
    if (step !== 'disk') {
      if (route[at + 1] === 'model') choose();
      setError('');
      setStep(route[at + 1]);
      return;
    }
    setBusy('正在保存配置');
    setError('');
    try {
      const options = restoreBuiltin ? { restoreBuiltin: chosen.builtin } : { runtimes: selected.map(id => chosen[id]), diskAccess };
      onReady(await window.scenix.finishOnboarding({ ...options,
        ...(credentialRecovery && recoverCredentials && selected.includes('builtin') && { recoverCredentials: true }),
      }));
    } catch (failure) {
      setError(textError(failure));
      const status = await window.scenix.onboardingStatus().catch(() => null);
      if (status) setCredentialRecovery(Boolean(status.credentialRecovery));
    }
    finally { setBusy(''); }
  }

  async function closeRecovery() {
    if (step === 'disk' && busy) return;
    try {
      await clearAuth();
      onExit();
    } catch (failure) { setError(textError(failure)); }
  }

  function back() {
    if (step === 'account') void clearAuth();
    setError('');
    setStep(route[at - 1]);
  }

  function toggle(id) {
    if (id === 'builtin' && selected.includes(id)) void clearAuth();
    setSelected(previous => previous.includes(id) ? previous.filter(item => item !== id) : [...previous, id]);
  }
  const titles = { runtime: '选择 Runtime', account: '登录模型账号', model: '模型和思考强度', disk: restoreBuiltin ? '确认凭据恢复' : '读取文件' };
  const keys = catalog?.apiKeys ?? [];
  const form = <form className="ob-card" data-step={window.scenix.platform === 'win32' ? step : undefined} onSubmit={next}>
      <div className="ob-progress" aria-label={`第 ${at + 1} 步，共 ${route.length} 步`}>
        {route.map((id, index) => <i className={index <= at ? 'ob-current' : ''} key={id} />)}
        <span aria-hidden="true">{at + 1} / {route.length}</span>
      </div>
      <h1 key={window.scenix.platform === 'win32' ? step : undefined} ref={heading} tabIndex={-1}>{titles[step]}</h1>
      {step === 'runtime' && <>
        <p className="ob-lead">Scenix 靠它跑分析，可多选。</p>
        {repair && <p className="ob-note">{setupText('已保存的配置无法恢复，请重新设置。')}</p>}
        {scanning && <p role="status">正在检测本机 Runtime…</p>}
        <div className="ob-tiles">
          {Object.entries(runtimeLabel).map(([id, label]) => {
            const runtime = runtimes.find(item => item.id === id);
            const description = id === 'builtin' ? '不依赖本机工具，需要登录订阅或填 API key'
              : statusText[runtime?.status] ?? '尚未检测';
            return <Tile key={id} type="checkbox" name="runtime" icon={id} label={label}
              version={runtime?.version} detail={description} checked={selected.includes(id)} disabled={scanning || (id !== 'builtin' && runtime?.status !== 'ready')}
              onChange={() => toggle(id)} />;
          })}
        </div>
        <button type="button" className="ob-button ob-ghost" disabled={scanning} onClick={scan}>重新检测</button>
      </>}
      {step === 'account' && <>
        <p className="ob-lead">{restoreBuiltin ? '重新验证 Scenix 内置账号；本机 Runtime 和现有项目不受影响。' :
          window.scenix.platform === 'darwin' ? '登录凭据使用 macOS 钥匙串保护。' : '登录凭据由当前系统账户加密保护。'}</p>
        <button type="button" className="ob-button ob-primary ob-wide" disabled={Boolean(busy) || !catalog?.subscriptions.some(item => item.id === 'openai-codex' && item.enabled)} onClick={() => authenticate('oauth')}><OnboardingIcon name="login" />用 ChatGPT 账号登录</button>
        <p className="ob-or">也可以</p>
        <Section label="其他订阅"><div className="ob-providers">
          {unavailableSubscriptions.map(([id, name]) => <button key={id} type="button" disabled>
            <ProviderName id={id}>{name}</ProviderName><small>暂未接入</small>
          </button>)}
        </div></Section>
        <Section label="API key">
          <input type="search" aria-label="搜索厂商" placeholder="搜索厂商，例如 DeepSeek" value={query} onChange={event => setQuery(event.target.value)} />
          <div className="ob-providers">
            {keys.filter(item => item.name.toLowerCase().includes(query.trim().toLowerCase())).map(item =>
              <button type="button" key={item.id} disabled={!item.enabled || Boolean(busy)} aria-pressed={keyProvider === item.id}
                onClick={() => { void clearAuth(); setKeyProvider(item.id); }}><ProviderName id={item.id}>{item.name}</ProviderName><small>{item.enabled ? `${item.modelCount} 个目录模型` : '暂未接入'}</small></button>)}
          </div>
          <label>API key<input ref={keyField} type="password" maxLength={4096} autoComplete="off" disabled={Boolean(busy)} onKeyDown={event => {
            if (event.key === 'Enter') { event.preventDefault(); void authenticate('api_key'); }
          }} /></label>
          <button type="button" className="ob-button" disabled={Boolean(busy) || !catalog} onClick={() => authenticate('api_key')}>测试连接</button>
        </Section>
        <Section label="自定义服务">暂未接入。</Section>
        {!catalog && <button type="button" className="ob-button" onClick={loadCatalog}>重试加载厂商</button>}
        {busy && <button className="ob-button ob-ghost" type="button" onClick={stopAuthorization}>取消认证</button>}
        {account && <p role="status">认证成功，可以继续。</p>}
      </>}
      {step === 'model' && <>
        <p className="ob-lead">每个 Runtime 分开设置，聊天时也能随时改。</p>
        {selected.map(id => <Picker key={id} id={id} version={runtimes.find(item => item.id === id)?.version}
          models={modelOptions(id)} selection={chosen[id]} onChange={choice => setChosen(previous => ({ ...previous, [id]: choice }))} />)}
      </>}
      {step === 'disk' && <>
        {!restoreBuiltin && <>
          <p className="ob-lead">这些权限控制 Runtime 读取文件并发送给模型。已导入的 CSV 分析可使用本地工具，不需要通用读取权限。</p>
          <div className="ob-tiles">
            {access.map(([id, label, detail]) => <Tile key={id} type="radio" label={label} name="diskAccess"
              checked={diskAccess === id} detail={detail} icon={id} onChange={() => setDiskAccess(id)} />)}
          </div>
          {selected.includes('codex') && <p className="ob-note">Codex 只支持「默认同意」，可能读取并发送文件内容，不受 CSV 样本开关限制。其他 Runtime 照你的选择。</p>}
        </>}
        {credentialRecovery && selected.includes('builtin') && <p className="ob-note">
          <label><input type="checkbox" checked={recoverCredentials} onChange={event => setRecoverCredentials(event.target.checked)} /> 保留旧密文并重新配置</label><br />
          旧凭据无法读取。Scenix 会保留旧密文副本，启用刚验证的新凭据。
        </p>}
      </>}
      {busy && <p role="status">{busy}…</p>}
      {error && <p role="alert">{error}</p>}
      <div className="ob-actions">
        {restoreBuiltin && <button className="ob-button ob-ghost" type="button" disabled={step === 'disk' && Boolean(busy)} onClick={closeRecovery}>返回工作台</button>}
        {at > 0 && <button className="ob-button ob-ghost" type="button" disabled={step === 'disk' && Boolean(busy)} onClick={back}>上一步</button>}
        <button className="ob-button ob-primary" type="submit" disabled={scanning || !selected.length || Boolean(busy) || (step === 'account' && !account) || (step === 'model' && selected.some(id => !chosen[id])) || (step === 'disk' && credentialRecovery && selected.includes('builtin') && !recoverCredentials)}>
          {step === 'disk' ? (restoreBuiltin ? '完成恢复' : '完成设置') : '下一步'}
        </button>
      </div>
    </form>;
  return restoreBuiltin
    ? <dialog className="onboard ob-recovery-dialog" ref={dialog} aria-label="恢复 Scenix 内置" onCancel={event => {
      event.preventDefault();
      void closeRecovery();
    }}>{form}</dialog>
    : <main className="onboard">{form}</main>;
}
