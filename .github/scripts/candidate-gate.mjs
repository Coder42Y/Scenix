import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const repository = 'Coder42Y/Scenix';
const api = `https://api.github.com/repos/${repository}`;
const main = 'refs/heads/main';
const oid = value => typeof value === 'string' && value.length === 40 && /^[0-9a-f]+$/.test(value);
const numericId = value => typeof value === 'string' && /^[1-9]/.test(value) && !/[^0-9]/.test(value) && Number.isSafeInteger(Number(value));
const requireEvidence = (condition, message) => { if (!condition) throw new Error(message); };

export async function verifyCandidate(context, read) {
  const { event, ref, sha, checkoutSha, tree, expectedSha, pull, comment } = context;
  requireEvidence(event === 'workflow_dispatch', 'Candidate requires workflow dispatch');
  requireEvidence(context.repository === repository && ref === main, 'Candidate requires Scenix main');
  requireEvidence(oid(sha) && sha === checkoutSha && sha === expectedSha && oid(tree), 'Dispatch/checkout SHA or tree is invalid');
  requireEvidence(numericId(pull) && numericId(comment), 'Missing or invalid PR/approval identifier');

  const repo = await read('');
  const pr = await read(`/pulls/${pull}`);
  requireEvidence(pr?.number === Number(pull) && pr.merged === true && Number.isFinite(Date.parse(pr.merged_at)) &&
    pr.merge_commit_sha === sha && pr.base?.ref === 'main' && pr.base.repo?.full_name === repository &&
    pr.head?.ref === 'dev' && pr.head.repo?.full_name === repository, 'SHA is not the merged result of the Scenix dev → main PR');

  const approval = await read(`/issues/comments/${comment}`);
  requireEvidence(repo?.full_name === repository && Number.isSafeInteger(repo.owner?.id) &&
    approval?.id === Number(comment) && approval.issue_url === `${api}/issues/${pull}` &&
    approval.user?.id === repo.owner.id && approval.user.type === 'User' && approval.author_association === 'OWNER' &&
    approval.created_at === approval.updated_at && Date.parse(approval.created_at) > Date.parse(pr.merged_at),
    'Missing authentic, unedited post-merge owner approval on the release PR');

  const lines = typeof approval.body === 'string' ? approval.body.replace(/\r\n/g, '\n').trimEnd().split('\n') : [];
  const [header, commitLine, treeLine, recipientLine] = lines;
  const recipient = recipientLine?.match(/^recipient (age1[023456789acdefghjklmnpqrstuvwxyz]{58})$/)?.[1];
  requireEvidence(lines.length === 4 && header === 'SCEN-12 APPROVED' && commitLine === `commit ${sha}` &&
    treeLine === `tree ${tree}` && recipient, 'Owner approval must bind the exact commit, tree and public recipient');

  if (Object.hasOwn(context, 'encryptedFor')) {
    requireEvidence(context.encryptedFor === recipient, 'Approval recipient differs from encryption recipient');
  }

  const live = await read('/branches/main');
  requireEvidence(live?.name === 'main' && live.protected === true && live.commit?.sha === sha,
    'Candidate must still be the protected main tip');
  return recipient;
}

async function run() {
  const env = process.env;
  const git = ref => execFileSync('git', ['rev-parse', ref], { encoding: 'utf8' }).trim();
  const recipient = await verifyCandidate({
    event: env.GITHUB_EVENT_NAME, repository: env.GITHUB_REPOSITORY, ref: env.GITHUB_REF, sha: env.GITHUB_SHA,
    checkoutSha: git('HEAD'), tree: git('HEAD^{tree}'), expectedSha: env.EXPECTED_SHA,
    pull: env.RELEASE_PR, comment: env.APPROVAL_COMMENT,
    ...(process.argv.includes('--before-upload') ? { encryptedFor: env.ENCRYPTED_FOR } : {}),
  }, async path => {
    const response = await fetch(`${api}${path}`, {
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      redirect: 'error', signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Cannot verify GitHub evidence: HTTP ${response.status}`);
    return response.json();
  });
  appendFileSync(env.GITHUB_OUTPUT, `recipient=${recipient}\n`, 'utf8');
  console.log(`Verified candidate ${git('HEAD')} (tree ${git('HEAD^{tree}')})`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch(error => { console.error(error.message); process.exitCode = 1; });
}
