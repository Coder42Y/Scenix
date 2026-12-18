// 三个原型共用的示例数据和「模型 + 思考强度」选择器。版本和路径取自这台机器上真实检测到的 CLI。
const LEVELS = [['off', '关闭'], ['low', '低'], ['medium', '中'], ['high', '高'], ['xhigh', '极高']];
const DEFAULT_MODEL = { id: 'default', name: '跟随 CLI 默认', reasoning: true };
const RUNTIMES = {
  'claude-code': {
    name: 'Claude Code', version: '2.1.312', path: '/opt/homebrew/bin/claude', access: ['ask', 'allow', 'deny'],
    levels: ['low', 'medium', 'high', 'xhigh'],
    models: [DEFAULT_MODEL, { id: 'claude-fable-5-1', name: 'Fable 5.1', reasoning: true }, { id: 'claude-opus-5-5', name: 'Opus 5.5', reasoning: true },
      { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', reasoning: true }, { id: 'claude-haiku-5-5', name: 'Haiku 5.5', reasoning: false }],
  },
  codex: {
    name: 'Codex', version: '0.173.0', path: '/Users/kris/.local/bin/codex', access: ['allow'],
    why: 'Codex 的内置 shell 无法关闭，也不能逐次审批，只能按「默认同意」运行。',
    levels: ['low', 'medium', 'high', 'xhigh'],
    models: [DEFAULT_MODEL, { id: 'gpt-6.2-sol', name: 'gpt-6.2-sol', reasoning: true }],
  },
  agy: {
    name: 'AGY', version: '1.5.24', path: '/Users/kris/.local/bin/agy', access: ['ask', 'allow', 'deny'],
    levels: [], levelsWhy: 'AGY 不接受外部指定思考强度。',
    models: [DEFAULT_MODEL],
  },
  pi: {
    name: 'Pi', version: '1.7.0', path: '/opt/homebrew/bin/pi', access: ['ask', 'allow', 'deny'],
    levels: ['off', 'low', 'medium', 'high', 'xhigh'],
    models: [DEFAULT_MODEL, { id: 'deepseek/deepseek-v4-pro', name: 'deepseek · deepseek-v4-pro', reasoning: true },
      { id: 'deepseek/deepseek-flash', name: 'deepseek · deepseek-flash', reasoning: false }, { id: 'openai-codex/gpt-6.2-sol', name: 'openai-codex · gpt-6.2-sol', reasoning: true }],
  },
  builtin: {
    name: 'Scenix 内置', access: ['ask', 'allow', 'deny'], levels: ['off', 'low', 'medium', 'high', 'xhigh'], needsAccount: true,
    models: [{ id: 'deepseek-v4-pro', name: 'deepseek-v4-pro', reasoning: true }, { id: 'deepseek-flash', name: 'deepseek-flash', reasoning: false }],
  },
};
const selection = {};
const pick = id => selection[id] ??= { model: RUNTIMES[id].models[0].id, level: RUNTIMES[id].levels.includes('medium') ? 'medium' : RUNTIMES[id].levels[0] };

// 某个模型上哪些思考强度可选：不支持推理的模型只留「关闭」；Runtime 不接受的档位置灰并写明原因。
function levelStates(id, modelId) {
  const rt = RUNTIMES[id];
  const model = rt.models.find(m => m.id === modelId) ?? rt.models[0];
  return LEVELS.map(([level, label]) => {
    if (!rt.levels.length) return { level, label, enabled: false, why: rt.levelsWhy };
    if (!model.reasoning) return { level, label, enabled: level === 'off' && rt.levels.includes('off'), why: `${model.name} 不支持思考。` };
    return { level, label, enabled: rt.levels.includes(level), why: rt.levels.includes(level) ? '' : `${rt.name} 没有「${label}」这一档。` };
  });
}

function pickerHTML(id) {
  const rt = RUNTIMES[id];
  const choice = pick(id);
  const options = rt.models.map(m => `<option value="${m.id}"${m.id === choice.model ? ' selected' : ''}>${m.name}${m.reasoning ? '' : '（不思考）'}</option>`).join('');
  return `<div class="picker" data-rt="${id}">
    <label class="pfield">模型<select data-model aria-label="${rt.name} 的模型">${options}</select></label>
    <div class="pfield"><span>思考强度</span><div class="seg" role="radiogroup" data-levels aria-label="${rt.name} 的思考强度"></div></div>
    <p class="pwhy" data-why hidden></p>
  </div>`;
}

function bindPicker(root, onChange = () => {}) {
  const id = root.dataset.rt;
  const draw = () => {
    const choice = pick(id);
    const states = levelStates(id, choice.model);
    const firstOn = states.find(s => s.enabled);
    if (!states.find(s => s.level === choice.level && s.enabled)) choice.level = firstOn?.level ?? choice.level;
    root.querySelector('[data-levels]').innerHTML = states.map(s =>
      `<label><input type="radio" name="think-${id}-${root.dataset.n ?? 0}" value="${s.level}"${s.enabled ? '' : ' disabled'}${s.level === choice.level && s.enabled ? ' checked' : ''}><span title="${s.why ?? ''}">${s.label}</span></label>`).join('');
    const why = root.querySelector('[data-why]');
    const blocked = states.filter(s => !s.enabled && s.why);
    why.hidden = !blocked.length;
    why.textContent = blocked.length ? [...new Set(blocked.map(s => s.why))].join(' ') : '';
    root.querySelectorAll('input[type=radio]').forEach(r => r.addEventListener('change', () => { choice.level = r.value; onChange(id); }));
  };
  root.querySelector('[data-model]').addEventListener('change', e => { pick(id).model = e.target.value; draw(); onChange(id); });
  draw();
}
