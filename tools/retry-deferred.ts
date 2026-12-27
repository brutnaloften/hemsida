/**
 * Runs budget-deferred web submissions again (bead hemsida-5g7r), from
 * `.github/workflows/submission-retry.yml`. Reads GitHub with `gh`, picks issues with
 * `lib/submission/retry.ts` and dispatches `submission-process.yml` for each with
 * `auto_retry=true`. Makes no model call and writes nothing itself.
 *
 *   GH_REPO=owner/name WEB_BOT_LOGIN='<slug>[bot]' \
 *     node --experimental-strip-types tools/retry-deferred.ts [--dry-run]
 */
import { execFileSync } from 'node:child_process';
import { resolveMaxCostUsd } from './lib/riksdag-incremental.ts';
import { sumRecentCost, toLedgerItem, type RawGhListItem } from './lib/submission/ledger.ts';
import { retrySlots, selectRetries, type DeferredIssue } from './lib/submission/retry.ts';
import { parseWebBotLogin } from './lib/submission/web-author.ts';

function gh(args: string[]): string {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/** Every item of a paginated list, one JSON document per line (works with any `gh` version). */
function ghPages<T>(path: string): T[] {
  return gh(['api', '--paginate', path, '--jq', '.[] | @json'])
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as T);
}

const dryRun = process.argv.includes('--dry-run');
const repo = process.env.GH_REPO;
const webBotLogin = parseWebBotLogin(process.env.WEB_BOT_LOGIN) ?? undefined;
if (!repo) throw new Error('GH_REPO is required');

if (!webBotLogin) {
  console.log('No web-submission bot configured; nothing to retry.');
} else {
  const now = new Date();
  // The same ledger reading as submission-process.yml's own "Check the ledger".
  const since = new Date(now.getTime() - 2 * 86_400_000).toISOString().slice(0, 10);
  const recent = (kind: 'issue' | 'pr') =>
    (
      JSON.parse(
        gh([
          kind,
          'list',
          '--search',
          `label:user-submission updated:>=${since}`,
          '--state',
          'all',
          '--json',
          'number,updatedAt,closedAt,labels,comments',
          '--limit',
          '200',
        ]),
      ) as RawGhListItem[]
    ).map(toLedgerItem);
  const spentUsd = sumRecentCost([...recent('issue'), ...recent('pr')], now);
  const slots = retrySlots(
    spentUsd,
    resolveMaxCostUsd({
      repoVar: process.env.REPO_MAX_COST_USD,
      repoVarName: 'vars.SUBMISSION_MAX_COST_USD',
      fallback: 2,
    }),
    resolveMaxCostUsd({
      repoVar: process.env.REPO_DAILY_MAX_COST_USD,
      repoVarName: 'vars.SUBMISSION_DAILY_MAX_COST_USD',
      fallback: 10,
    }),
  );

  const open = ghPages<Omit<DeferredIssue, 'comments'>>(
    `repos/${repo}/issues?labels=user-submission,web-submission&state=open&per_page=100`,
  );
  const issues = open.map((issue) => ({
    ...issue,
    comments: ghPages<DeferredIssue['comments'][number]>(
      `repos/${repo}/issues/${issue.number}/comments?per_page=100`,
    ),
  }));
  const picked = selectRetries(issues, { webBotLogin, nowMs: now.getTime(), slots });
  console.log(
    `Open web submissions: ${open.length}; spent last 24h: ${spentUsd.toFixed(4)} USD; retry slots: ${slots}; retrying: ${picked.join(', ') || 'none'}`,
  );
  for (const number of picked) {
    if (dryRun) continue;
    gh([
      'workflow',
      'run',
      'submission-process.yml',
      '--ref',
      'main',
      '-f',
      `issue_number=${number}`,
      '-f',
      'auto_retry=true',
    ]);
  }
}
