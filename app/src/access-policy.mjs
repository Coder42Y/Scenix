// 磁盘访问策略：CLI runtime 能否读项目目录之外的文件。首屏让用户选一档，默认最保守的「询问」。
export const accessPolicies = [
  { id: 'ask', label: '询问', description: '读取项目以外的文件前先问我。' },
  { id: 'allow', label: '默认同意', description: '允许读取，不再询问。' },
  { id: 'deny', label: '拒绝', description: '只能使用 Scenix 的数据工具，不读任何其他文件。' },
];

export const defaultAccessPolicy = 'ask';

// 每个 runtime 真正能执行的档位。做不到的不假装支持：Codex 的内置 shell 关不掉，也无法在 exec 模式下逐次审批。
const support = {
  pi: ['ask', 'allow', 'deny'],
  'claude-code': ['ask', 'allow', 'deny'],
  codex: ['allow'],
};

export function supportedPolicies(runtimeId) {
  return support[runtimeId] ?? [];
}

// 用户的选择在该 runtime 上做不到时，返回它实际会用的档位，并标出是否被放宽，让界面如实告知。
export function resolvePolicy(runtimeId, chosen) {
  if (!accessPolicies.some(policy => policy.id === chosen)) throw new Error('磁盘访问策略无效。');
  const supported = supportedPolicies(runtimeId);
  if (!supported.length) throw new Error(`不支持的 runtime：${runtimeId}。`);
  if (supported.includes(chosen)) return { policy: chosen, downgraded: false };
  return { policy: supported[0], downgraded: true };
}
