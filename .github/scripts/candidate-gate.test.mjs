import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { verifyCandidate } from './candidate-gate.mjs';

const sha = 'a'.repeat(40), tree = 'b'.repeat(40), other = 'c'.repeat(40);
const repository = 'Coder42Y/Scenix';
const approvalDate = '2026-12-08T09:00:00Z';
const fixture = () => ({
  context: { event: 'workflow_dispatch', repository, ref: 'refs/heads/main', sha, checkoutSha: sha, tree,
    expectedSha: sha, pull: '51', comment: '123' },
  records: {
    '': { full_name: repository, owner: { id: 101 } },
    '/branches/main': { name: 'main', protected: true, commit: { sha } },
    '/pulls/51': { number: 51, merged: true, merged_at: '2026-12-08T08:00:00Z', merge_commit_sha: sha,
      head: { ref: 'dev', repo: { full_name: repository } }, base: { ref: 'main', repo: { full_name: repository } } },
    '/issues/comments/123': { id: 123, user: { id: 101, type: 'User' }, author_association: 'OWNER',
      issue_url: `https://api.github.com/repos/${repository}/issues/51`, created_at: approvalDate, updated_at: approvalDate,
      body: `SCEN-12 APPROVED\ncommit ${sha}\ntree ${tree}\nartifact unencrypted-dmg` },
  },
});
const verify = ({ context, records }) => verifyCandidate(context, async path => records[path]);

test('accepts explicit approval for an unencrypted DMG on merged main', async () => {
  await verify(fixture());
});

for (const [name, mutate, reason] of [
  ['PR event', ({ context }) => { context.event = 'pull_request'; }, /dispatch/],
  ['dev ref', ({ context }) => { context.ref = 'refs/heads/dev'; }, /main/],
  ['tag ref', ({ context }) => { context.ref = 'refs/tags/main'; }, /main/],
  ['expected SHA mismatch', ({ context }) => { context.expectedSha = other; }, /SHA/],
  ['checkout SHA mismatch', ({ context }) => { context.checkoutSha = other; }, /SHA/],
  ['main advanced', ({ records }) => { records['/branches/main'].commit.sha = other; }, /main/],
  ['main is not protected', ({ records }) => { records['/branches/main'].protected = false; }, /protected main/],
  ['invalid approval ID', ({ context }) => { context.comment = '123\n'; }, /approval identifier/],
  ['unmerged PR', ({ records }) => { records['/pulls/51'].merged = false; }, /merged/],
  ['different merged commit', ({ records }) => { records['/pulls/51'].merge_commit_sha = other; }, /merged/],
  ['wrong PR base', ({ records }) => { records['/pulls/51'].base.ref = 'dev'; }, /merged/],
  ['fork PR head', ({ records }) => { records['/pulls/51'].head.repo.full_name = 'fork/Scenix'; }, /merged/],
  ['no approval record', ({ records }) => { delete records['/issues/comments/123']; }, /approval/],
  ['non-owner comment', ({ records }) => { records['/issues/comments/123'].user.id = 102; }, /approval/],
  ['comment from another PR', ({ records }) => { records['/issues/comments/123'].issue_url = `https://api.github.com/repos/${repository}/issues/50`; }, /approval/],
  ['comment before merge', ({ records }) => { records['/issues/comments/123'].created_at = records['/issues/comments/123'].updated_at = '2026-12-08T07:00:00Z'; }, /approval/],
  ['edited approval', ({ records }) => { records['/issues/comments/123'].updated_at = '2026-12-08T09:00:01Z'; }, /approval/],
  ['approval SHA mismatch', ({ records }) => { records['/issues/comments/123'].body = records['/issues/comments/123'].body.replace(`commit ${sha}`, `commit ${other}`); }, /approval/],
  ['approval tree mismatch', ({ context }) => { context.tree = other; }, /approval/],
  ['missing artifact scope', ({ records }) => { records['/issues/comments/123'].body = `SCEN-12 APPROVED\ncommit ${sha}\ntree ${tree}`; }, /approval/],
]) {
  test(`rejects ${name}`, async () => {
    const f = fixture();
    mutate(f);
    await assert.rejects(verify(f), reason);
  });
}

test('an old encrypted-only approval cannot authorize a plaintext upload', async () => {
  const f = fixture();
  const approval = f.records['/issues/comments/123'];
  approval.body = approval.body.replace('artifact unencrypted-dmg', `recipient age1${'q'.repeat(58)}`);
  await assert.rejects(verify(f), /approval/);
});

test('upload recheck reads live evidence after checksumming and immediately before upload', () => {
  const workflow = readFileSync(new URL('../workflows/macos-candidate.yml', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const steps = workflow.split('\n      - ');
  const upload = steps.findIndex(step => step.startsWith('uses: actions/upload-artifact@'));
  assert.ok(upload > 1);
  assert.match(steps[upload - 2], /shasum -a 256/);
  assert.match(steps[upload], /app\/candidate\/\*\.dmg\n/);
  assert.match(steps[upload], /app\/candidate\/DMG\.sha256/);
  assert.doesNotMatch(workflow, /recipient|\.dmg\.age|encrypted\.sha256|brew install age/i);
  const recheck = steps[upload - 1];
  for (const [key, source] of Object.entries({ EXPECTED_SHA: 'inputs.expected_sha', RELEASE_PR: 'inputs.release_pr',
    APPROVAL_COMMENT: 'inputs.approval_comment' })) {
    assert.ok(recheck.includes(`${key}: \${{ ${source} }}`), key);
  }
  assert.match(recheck, /run: node \.github\/scripts\/candidate-gate\.mjs\s*$/);
  assert.doesNotMatch(recheck + steps[upload], /continue-on-error:|\bif:/);
});

test('fails closed when GitHub cannot supply evidence', async () => {
  await assert.rejects(verifyCandidate(fixture().context, async () => { throw new Error('API unavailable'); }), /API unavailable/);
});
