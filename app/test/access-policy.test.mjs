import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessPolicies, defaultAccessPolicy, supportedPolicies, resolvePolicy } from '../src/access-policy.mjs';

test('three policies exist and the default is the safest one', () => {
  assert.deepEqual(accessPolicies.map(policy => policy.id), ['ask', 'allow', 'deny']);
  assert.equal(defaultAccessPolicy, 'ask');
  assert.ok(accessPolicies.every(policy => policy.label && policy.description));
});

test('each runtime declares which policies it can really enforce', () => {
  assert.deepEqual(supportedPolicies('claude-code'), ['ask', 'allow', 'deny']);
  assert.deepEqual(supportedPolicies('pi'), ['ask', 'allow', 'deny']);
  assert.deepEqual(supportedPolicies('codex'), ['allow']);
  assert.deepEqual(supportedPolicies('unknown'), []);
});

test('an unsupported choice falls back to the closest supported one, never to a looser one silently', () => {
  assert.deepEqual(resolvePolicy('claude-code', 'deny'), { policy: 'deny', downgraded: false });
  assert.deepEqual(resolvePolicy('codex', 'allow'), { policy: 'allow', downgraded: false });
  // Codex 做不到询问或拒绝：必须明确告诉调用方它被放宽了。
  assert.deepEqual(resolvePolicy('codex', 'deny'), { policy: 'allow', downgraded: true });
  assert.deepEqual(resolvePolicy('codex', 'ask'), { policy: 'allow', downgraded: true });
  assert.throws(() => resolvePolicy('unknown', 'ask'), /不支持/);
  assert.throws(() => resolvePolicy('claude-code', 'sometimes'), /磁盘访问/);
});
