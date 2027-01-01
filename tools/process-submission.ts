#!/usr/bin/env node
/**
 * The confirmed-submission orchestrator CLI (epic hemsida-fngu, bead hemsida-fngu.8): reads one
 * issue (as JSON written by the calling workflow, `gh issue view N --json
 * number,title,body,author,labels,state` — this tool never calls `gh` itself), runs the full
 * parse -> resolve -> draft -> blind review pipeline (`tools/lib/submission/run.ts`'s
 * `processSubmission`), and writes a `SubmissionOutcome` plus (optionally) the rendered Swedish
 * issue comment and English PR body. It NEVER touches git or `gh` — the calling workflow does all
 * of that — so it is fully testable offline (`--fake --root <scratch repo>`).
 *
 * Usage:
 *   node --experimental-strip-types tools/process-submission.ts --issue-file <issue.json>
 *     [--judge api|claude|fake] [--model <reviewer>] [--draft-model <drafter>] [--max-cost <usd>]
 *     [--ci-api-billing] [--outcome-out f.json] [--comment-out f.md] [--pr-body-out f.md]
 *     [--dry-run] [--root <dir>] [--fake] [--revise --pr-comment-file <path>]
 *
 * `--max-cost` is REQUIRED unless `--dry-run`/`--fake` (no silent default here; the workflow's own
 * fallback lives in its own `resolveMaxCostUsd`-style logic, epic design S-5). `--judge api`
 * requires `--ci-api-billing` (`assertCiApiBilling`, enforced by every judge factory this tool
 * calls — all of them are constructed BEFORE `resolveSources` ever runs, so a missing
 * `--ci-api-billing` fails before any network call). `--judge claude` refuses to run with
 * `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN` set, matching every other tool in this repo.
 * `--fake` forces every judge to the deterministic offline `fake` kind and reads
 * `<root>/fake-submission-fixtures.json` (a `FakeSourceFixtures`-shaped file, see
 * `tools/lib/submission/sources.ts`'s `createFakeSourceDeps`) for the fetched-document fixtures —
 * a convention specific to this CLI's smoke mode, not a public data format.
 *
 * `--revise` (`submission-review.yml`/hemsida-fngu.11's comment-triggered re-review): requires
 * `--pr-comment-file <path>`, the triggering PR comment's own text — threaded into the drafter
 * only (epic design S-2: `processSubmission`'s `prComment` input), never the
 * reviewer, which stays blind to it exactly like a first-time submission. This CLI runs in the
 * calling workflow's own checkout of the submission's PR branch, so `root` here IS that branch's
 * current (committed) HEAD; after `processSubmission` returns an `open_pr`-shaped outcome, this
 * tool diffs the files it just wrote (via `git diff --quiet`) against that HEAD and reports
 * `action: 'no_change'` when nothing actually changed, `'revised'` otherwise — `./lib/submission/
 * run.ts` itself never produces either of those two actions, only `open_pr`. Every other action
 * (`reject`/`budget_exceeded`/`error`) is reported unchanged, same meaning as a first-time run.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadDecisionData } from './lib/decision-texts/data.ts';
import { pruneChecked } from './lib/reverse-check.ts';
import { createJudge, DEFAULT_REVIEW_MODEL } from './lib/data-review/judge.ts';
import { createReviewFileCache } from './lib/data-review/cache.ts';
import { createRelabelJudge, DEFAULT_RELABEL_MODEL } from './lib/data-review/retry-judge.ts';
import { createReasoningJudge } from './lib/write-reasoning.ts';
import { createTextFetcher } from './lib/riksdag-text.ts';
import { createBudget } from './lib/run-budget.ts';
import {
  createFakeSourceDeps,
  type FakeSourceFixtures,
  type SourceResolutionDeps,
} from './lib/submission/sources.ts';
import { createPromiseDraftJudge } from './lib/submission/promise-draft.ts';
import { createPromiseReviewJudge } from './lib/submission/promise-review.ts';
import { processSubmission, type ProcessSubmissionDeps } from './lib/submission/run.ts';
import {
  renderIssueComment,
  renderPrBody,
  type SubmissionOutcome,
} from './lib/submission/outcome.ts';

const scriptRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Reports a flag-validation problem as a clean one-line message on stderr and a non-zero exit,
 * never a raw thrown-Error stack trace (code review #367, non-blocking finding #5: every
 * top-level argument check in this file reports this way, `--revise` included). */
function fail(message: string): never {
  console.error(`process-submission: ${message}`);
  process.exit(1);
}

const { values } = parseArgs({
  options: {
    'issue-file': { type: 'string' },
    judge: { type: 'string', default: 'claude' },
    model: { type: 'string' },
    'draft-model': { type: 'string' },
    'max-cost': { type: 'string' },
    'ci-api-billing': { type: 'boolean', default: false },
    'outcome-out': { type: 'string' },
    'comment-out': { type: 'string' },
    'pr-body-out': { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    root: { type: 'string' },
    fake: { type: 'boolean', default: false },
    revise: { type: 'boolean', default: false },
    'pr-comment-file': { type: 'string' },
  },
});

if (values.revise && !values['pr-comment-file']) {
  fail('--revise requires --pr-comment-file <path>');
}
if (!values.revise && values['pr-comment-file']) {
  fail('--pr-comment-file is only valid with --revise');
}

if (!values['issue-file']) {
  fail('--issue-file is required');
}

interface IssueJson {
  number: number;
  title: string;
  body: string;
  author?: unknown;
  labels?: unknown;
  state?: string;
}

const issue = JSON.parse(readFileSync(values['issue-file']!, 'utf8')) as IssueJson;
const root = values.root ? resolve(values.root) : scriptRoot;
const dryRun = values['dry-run']!;
const fake = values.fake!;
const revise = values.revise!;
const ciApiBilling = values['ci-api-billing']!;
const judgeKind = fake ? 'fake' : values.judge!;
const draftModel = values['draft-model'] ?? DEFAULT_RELABEL_MODEL;
const reviewerModel = values.model ?? DEFAULT_REVIEW_MODEL;
// `--revise` only (epic design S-2): the triggering PR comment's own text, read once here and
// threaded into the drafter below (never the reviewer). Never logged, never echoed into any
// rendered output — it exists purely as model input, same untrusted-data handling as fetched
// document/source text (`./lib/submission/untrusted.ts`'s `renderUntrusted`).
const prComment = revise ? readFileSync(resolve(values['pr-comment-file']!), 'utf8') : undefined;

if (fake && ciApiBilling) {
  fail('--fake and --ci-api-billing are mutually exclusive');
}

// --- --dry-run: a plan, no network, no credential, no file change. ------------------------------
if (dryRun) {
  console.log(`process-submission --dry-run (issue #${issue.number}, judge ${judgeKind})`);
  console.log('1. Parse the issue body into a Submission (no network).');
  console.log('2. Cheap pre-checks: evidence already present, verdict-history rejection memory.');
  console.log('3. resolveSources: fetch the cited Riksdag document(s) or source PDF(s).');
  console.log('4. Draft (evidence relabel / new-promise draft), then a separate blind reviewer.');
  console.log(
    '5. open_pr only if every step returned and the review is defensible at high confidence.',
  );
  console.log('Dry run: no network call made, no credential needed, no file changed. Exiting 0.');
  process.exit(0);
}

if (values['max-cost'] === undefined && !fake) {
  fail(
    '--max-cost is required unless --dry-run/--fake (the calling workflow ' +
      'resolves the cap before calling this script, epic hemsida-fngu design S-5)',
  );
}
const capUsd = values['max-cost'] !== undefined ? Number(values['max-cost']) : 2;
if (!Number.isFinite(capUsd) || capUsd <= 0) {
  fail('--max-cost must be a positive number');
}

// Every judge is constructed BEFORE any network call (`resolveSources`, inside `processSubmission`)
// runs, so a missing `--ci-api-billing` (or an ambiguous/non-independent model pairing) fails here,
// not after a real fetch has already happened.
const judgeOpts = { ciApiBilling };
const evidenceDrafterJudge = createRelabelJudge(
  judgeKind,
  draftModel,
  reviewerModel,
  process.env,
  judgeOpts,
);
const fileReviewerJudge = createJudge(judgeKind, reviewerModel, process.env, judgeOpts);
const promiseDrafterJudge = createPromiseDraftJudge(judgeKind, draftModel, process.env, judgeOpts);
const promiseReviewerJudge = createPromiseReviewJudge(
  judgeKind,
  reviewerModel,
  draftModel,
  process.env,
  judgeOpts,
);
const reasoningJudge = createReasoningJudge(judgeKind, draftModel, process.env, judgeOpts);

function loadFakeFixtures(): FakeSourceFixtures {
  const path = resolve(root, 'fake-submission-fixtures.json');
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, 'utf8')) as FakeSourceFixtures;
}

const riksdagTextCacheDir = resolve(root, 'tools/out/riksdag-text');
const submissionCacheDir = resolve(root, 'tools/out/submission-cache');
const sourceDeps: SourceResolutionDeps = fake
  ? createFakeSourceDeps(root, loadFakeFixtures(), {
      cacheDir: resolve(root, 'tools/out/fake-submission'),
    })
  : {
      root,
      riksdagTextCacheDir,
      submissionCacheDir,
    };

mkdirSync(riksdagTextCacheDir, { recursive: true });
mkdirSync(submissionCacheDir, { recursive: true });

const fetchText = createTextFetcher({
  cacheDir: sourceDeps.riksdagTextCacheDir,
  fetch: sourceDeps.fetch,
  minIntervalMs: sourceDeps.minIntervalMs,
});

const reviewCache = createReviewFileCache(resolve(root, 'tools/out/submission-review-cache'));
const budget = createBudget(capUsd);

const deps: ProcessSubmissionDeps = {
  root,
  today: new Date().toISOString().slice(0, 10),
  sourceDeps,
  fetchText,
  reviewCache,
  budget,
  judgeKind,
  draftModel,
  reviewerModel,
  evidenceDrafterJudge,
  fileReviewerJudge,
  promiseDrafterJudge,
  promiseReviewerJudge,
  reasoningJudge,
};

let outcome: SubmissionOutcome;
try {
  outcome = await processSubmission(
    { issueNumber: issue.number, issueBody: issue.body, prComment },
    deps,
  );
  // New evidence can give a decision the reverse check found nothing for a promise: its entry must
  // go in the same PR (a data test).
  if (outcome.action === 'open_pr' && outcome.files.length > 0) {
    try {
      const pruned = pruneChecked(root, loadDecisionData(root).linked);
      outcome = { ...outcome, files: [...outcome.files, ...pruned] };
    } catch (err) {
      console.error(
        `process-submission: could not prune the reverse-check record: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
  // `--revise` only: `./lib/submission/run.ts` always reports `open_pr` for this shape of
  // outcome (first-time submission and re-review are otherwise identical) — this tool is the one
  // that knows it is running against an ALREADY-OPEN PR's own checkout, so it is the one that
  // decides whether the file(s) `processSubmission` just wrote actually differ from that PR
  // branch's current HEAD (`no_change`) or not (`revised`). `git diff --quiet` exits 0 for "no
  // difference", 1 for "differs", and anything else (a real git error) propagates as a thrown
  // error rather than being silently treated as either.
  if (revise && outcome.action === 'open_pr') {
    // `git diff --quiet` only compares the INDEX against the working tree for files git already
    // tracks — a brand-new promise file (the promise flow's `--revise` path can draft one under a
    // freshly derived id, never the same filename as the PR's own existing record) is untracked,
    // so `git diff` finds nothing to show and exits 0 ("no difference") even though a genuinely
    // new file now sits on disk. That silently misreports a real `revised` outcome as `no_change`
    // (code review on this bead's PR, blocking finding #3b) — `git status --porcelain`, which
    // reports untracked files too (unlike `git diff`), is used instead: any non-empty output for
    // these specific files means something changed, tracked-and-modified or brand new alike.
    const changed =
      outcome.files.length > 0 &&
      execFileSync(
        'git',
        ['status', '--porcelain', '--untracked-files=normal', '--', ...outcome.files],
        { cwd: root, encoding: 'utf8' },
      ).trim().length > 0;
    outcome = { ...outcome, action: changed ? 'revised' : 'no_change' };
  }
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  // The real (English, possibly internals-revealing) error goes to stderr and the diagnostic-only
  // `error_en` field — NEVER into `reasons`, which is Swedish-only and surfaces verbatim in the
  // public GitHub issue comment (`renderIssueComment`). A fixed, generic Swedish sentence there
  // instead (code review #367, blocking finding #4): this crash path must never leak an internal
  // error message, in English or otherwise, to a visitor.
  console.error(`process-submission: unexpected error: ${message}`);
  const summary = budget.summary();
  outcome = {
    issue: issue.number,
    action: 'error',
    files: [],
    reasons: [
      'Ett oväntat fel uppstod vid behandlingen av ditt inskick. Våra utvecklare har meddelats.',
    ],
    quotes: [],
    error_en: message,
    spend: { cap_usd: summary.cap_usd, spent_usd: summary.spent_usd },
    models: { drafter: draftModel, reviewer: reviewerModel },
  };
}

function writeOut(path: string | undefined, content: string): void {
  if (!path) return;
  mkdirSync(dirname(resolve(path)), { recursive: true });
  writeFileSync(resolve(path), content);
}

writeOut(values['outcome-out'], JSON.stringify(outcome, null, 2) + '\n');
writeOut(values['comment-out'], renderIssueComment(outcome) + '\n');
writeOut(values['pr-body-out'], renderPrBody(outcome) + '\n');

console.error(
  `process-submission: issue #${issue.number} -> ${outcome.action} ` +
    `($${outcome.spend.spent_usd.toFixed(4)}/$${outcome.spend.cap_usd.toFixed(4)})`,
);
if (outcome.reasons.length) for (const r of outcome.reasons) console.error(`  - ${r}`);

// Exit 0 even on an `action: 'error'` outcome: that
// outcome is itself a valid, structured result the calling workflow is meant to handle --
// `outcome.json`/`comment.md`/`pr-body.md` were all written above exactly as for any other
// action -- not a crash of this Node process. A non-zero exit here would make the workflow's own
// `if: steps.run_process.outcome == 'success'` gate skip reading the outcome and posting its
// rendered comment (losing the cost marker the daily-cap ledger needs, and the Swedish error text
// the submitter needs), falling through to a generic failure path instead. The calling workflow
// branches on `outcome.action`, not on this process's exit code, for exactly that reason.
process.exit(0);
