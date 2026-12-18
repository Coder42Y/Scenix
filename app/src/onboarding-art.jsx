import './onboarding-art.css';

const available = new Set([
  'claude-code', 'codex', 'agy', 'pi', 'github-copilot', 'kimi-coding', 'xai', 'openrouter',
  'deepseek', 'openai', 'anthropic', 'google', 'mistral', 'qwen', 'zhipu',
  'builtin', 'check', 'login', 'chevron', 'ask', 'allow', 'deny',
]);

export function OnboardingIcon({ name }) {
  return available.has(name) ? <span className="ob-icon" data-icon={name} aria-hidden="true" /> : null;
}
