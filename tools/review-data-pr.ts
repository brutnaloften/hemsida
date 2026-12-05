/**
 * Judges every changed promise file of a riksdag-incremental PR against docs/data-model.md's verdict
 * rules, under a budget cap, and writes a report plus a rendered PR-comment body. This tool is
 * READ-ONLY on git: it never reverts, commits, pushes or comments — that is hemsida-bss6.5's job.
 *
 *   node --experimental-strip-types tools/review-data-pr.ts --base-ref <ref> [--head-ref HEAD]
 *     [--term T] [--judge api|claude|fake] [--model M] [--max-cost <usd>] [--ci-api-billing]
 *     [--out <report.json>] [--markdown-out <comment.md>] [--summary-out <file>] [--dry-run]
 *     [--root <dir>] [--concurrency N]
 *
 * `--base-ref` is required; `--head-ref` defaults to `HEAD`. Changed promise files
 * (`src/data/<term>/promises/<id>.json`) between the two refs are reviewed one by one
 * (`tools/lib/data-review/run.ts`): the free preflight checks (hemsida-bss6.1) run first, and a file
 * whose preflight already found a HARD problem is never sent to the model (indefensible regardless,
 * and cheaper). Every other changed path (a non-allow-listed file, a bad `freshness.json`/
 * `reasoning-pending.json` edit) becomes a PR-level finding instead of a per-file one.
 *
 * `--term` is only needed when the diff touches more than one term's dataset in one run (never
 * happens today); otherwise it is inferred from the changed promise files.
 *
 * `--judge` (default `claude`, the local subscription login) matches every other billed tool in this
 * repo: `api` is the billed Messages API, gated by `tools/lib/api-billing.ts`'s `assertCiApiBilling`
 * (`--ci-api-billing` plus env `BRUTNA_CI_API_BILLING=1`, `GITHUB_ACTIONS=true` and
 * `ANTHROPIC_API_KEY`) — it refuses to run without all four; `fake` is the deterministic, offline,
 * no-credentials judge used by this tool's own CLI tests (`tools/review-data-pr.cli.test.ts`). There
 * is no separate `--fake` flag: a `fake` judge plus a `--root` scratch repo whose
 * `tools/out/riksdag-text/<dok_id>.xml` files are already seeded (as the CLI tests do) never makes a
 * real network call on its own — `createTextFetcher` only fetches a document not already cached.
 *
 * `--max-cost` is required outside `--dry-run` (no hardcoded fallback, same rule as
 * `tools/riksdag-incremental.ts`). `--dry-run` lists the files this run would review and their
 * estimated cost; it makes no network call and needs no credential (it reads the diff and the two
 * refs' promise file content locally, and never constructs a judge).
 *
 * `--summary-out` writes this invocation's `{ status, cost_usd, sent, cached, skipped }`
 * (`tools/lib/run-budget.ts`'s `StepSummary`), so a future CI step can fold this tool's spend into a
 * shared run-budget ledger the same way `tools/riksdag-incremental.ts` already does for its own
 * billed steps. `--out`/`--markdown-out` are written even when the run ends `budget_exceeded` or
 * `incomplete` — a file this run could not judge is reported as `unjudged`, never as defensible.
 *
 * `--apply` (hemsida-bss6.5): review -> decide -> revert-and-reloop, up to `--max-rounds` (default
 * 3) rounds (`tools/lib/data-review/apply.ts`'s `runApplyLoop`). Requires `--pr-head-sha <sha>`,
 * checked against the actual HEAD at `--root` before anything else runs — this refuses to act on a
 * branch that moved since it was dispatched. Writes `--outcome-out <file>`
 * (`tools/lib/data-review/outcome.ts`'s `Outcome`) and, when given, `--outcome-markdown-out <file>`
 * (`renderOutcomeMarkdown` on that same outcome — the ONE PR comment hemsida-bss6.6's workflow
 * posts per run) for the CI workflow (hemsida-bss6.6) to act on:
 * this tool itself never posts a PR comment, labels anything, opens an issue or merges. `--shadow`
 * computes the whole loop on a throwaway local branch and never pushes a revert (design D-11, the
 * default in the CI workflow until go-live — NOT the default of this flag, which is explicit so a
 * local/manual run is never silently a no-op). `--no-push` skips pushing a real (non-shadow) revert
 * commit, e.g. for a dry test against a real branch. `--escalate-fraction` overrides
 * `REVIEW_ESCALATE_FRACTION`/the 0.5 default (design D-7, strictly greater escalates).
 * `--pr-body-file <path>` passes the PR's own body text through for the design's "surface (not
 * escalate) when the PR body says the pipeline run was partial" note (`pipeline_run_partial` in the
 * outcome); omitting it just means that note is never surfaced.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { writeJsonAtomic } from './lib/json.ts';
import { writeStepSummary, type StepSummary } from './lib/run-budget.ts';
import { isUndecidedBet } from './lib/decided-by.ts';
import { createTextFetcher } from './lib/riksdag-text.ts';
import { DEFAULT_REVIEW_MODEL, estimateReviewCostUsd, judgeFor } from './lib/data-review/judge.ts';
import { buildReviewSystemPrompt, loadVerdictRules } from './lib/data-review/prompt.ts';
import { prepareReviewFiles, runReview } from './lib/data-review/run.ts';
import { assertHeadMatches, runApplyLoop } from './lib/data-review/apply.ts';
import {
  outcomeSchema,
  renderOutcomeMarkdown,
  RETRY_MODES,
  type RetryMode,
} from './lib/data-review/outcome.ts';
import { DEFAULT_MAX_RETRIES } from './lib/data-review/retry.ts';
import { DEFAULT_RELABEL_MODEL, relabelJudgeFor } from './lib/data-review/retry-judge.ts';
import { createRelabelFileCache, defaultRelabelCacheDir } from './lib/data-review/retry-cache.ts';
import { createReasoningJudge } from './lib/write-reasoning.ts';
import {
  renderReviewMarkdown,
  reviewRunReportSchema,
  type ReviewRunReport,
} from './lib/data-review/report.ts';

const scriptRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: {
    'base-ref': { type: 'string' },
    'head-ref': { type: 'string', default: 'HEAD' },
    term: { type: 'string' },
    judge: { type: 'string', default: 'claude' },
    model: { type: 'string', default: DEFAULT_REVIEW_MODEL },
    'max-cost': { type: 'string' },
    'ci-api-billing': { type: 'boolean', default: false },
    out: { type: 'string' },
    'markdown-out': { type: 'string' },
    'summary-out': { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    root: { type: 'string' },
    concurrency: { type: 'string', default: '4' },
    apply: { type: 'boolean', default: false },
    'pr-head-sha': { type: 'string' },
    shadow: { type: 'boolean', default: false },
    'no-push': { type: 'boolean', default: false },
    'escalate-fraction': { type: 'string' },
    'max-rounds': { type: 'string', default: '3' },
    'outcome-out': { type: 'string' },
    'outcome-markdown-out': { type: 'string' },
    'pr-body-file': { type: 'string' },
    'pr-number': { type: 'string' },
    'retry-mode': { type: 'string', default: 'off' },
    'max-retries': { type: 'string' },
    'retry-max-cost': { type: 'string' },
    'relabel-model': { type: 'string', default: DEFAULT_RELABEL_MODEL },
    'reasoning-model': { type: 'string', default: DEFAULT_RELABEL_MODEL },
  },
});

if (!values['base-ref']) {
  throw new Error(
    'usage: review-data-pr.ts --base-ref <ref> [--head-ref HEAD] [--max-cost <usd>|--dry-run] ' +
      '[--apply --pr-head-sha <sha> [--shadow] [--outcome-out <file>]]',
  );
}
const root = values.root ? resolve(values.root) : scriptRoot;
const baseRef = values['base-ref']!;
const headRef = values['head-ref']!;
const dryRun = values['dry-run']!;
const apply = values.apply!;
const judgeKind = values.judge!;
const model = values.model!;
const concurrency = Number(values.concurrency);
if (!Number.isFinite(concurrency) || concurrency <= 0) {
  throw new Error('--concurrency must be a positive number');
}

if (apply && dryRun) {
  throw new Error('review-data-pr.ts: --apply and --dry-run are mutually exclusive');
}
if (!dryRun && values['max-cost'] === undefined) {
  throw new Error('review-data-pr.ts: --max-cost is required unless --dry-run');
}
const maxCostUsd = values['max-cost'] !== undefined ? Number(values['max-cost']) : undefined;
if (maxCostUsd !== undefined && (!Number.isFinite(maxCostUsd) || maxCostUsd <= 0)) {
  throw new Error('--max-cost must be a positive number');
}

// Re-grounding (epic hemsida-rbfg, design R-7): validated up front, before any judge is
// constructed or any review spend happens — same "fail fast" rule `--max-cost` already follows.
const retryMode = values['retry-mode']! as RetryMode;
if (!RETRY_MODES.includes(retryMode)) {
  throw new Error(`--retry-mode must be one of ${RETRY_MODES.join(', ')}, got '${retryMode}'`);
}
if (retryMode !== 'off' && values['retry-max-cost'] === undefined) {
  throw new Error("review-data-pr.ts: --retry-max-cost is required when --retry-mode is not 'off'");
}
const retryMaxCostUsd =
  values['retry-max-cost'] !== undefined ? Number(values['retry-max-cost']) : undefined;
// Non-negative, not just finite (code review round 1, critical 2): a negative value survived
// CLI validation into `createBudget`/the outcome's `retry_spend.cap_usd` (`z.number().nonnegative()`
// in `./lib/data-review/outcome.ts`), which crashed `outcomeSchema.parse` AFTER the attempt loop
// had already committed and pushed. AC5's "retry budget of 0" must still pass.
if (retryMaxCostUsd !== undefined && (!Number.isFinite(retryMaxCostUsd) || retryMaxCostUsd < 0)) {
  throw new Error('--retry-max-cost must be a non-negative number');
}
const maxRetries =
  values['max-retries'] !== undefined ? Number(values['max-retries']) : DEFAULT_MAX_RETRIES;
if (!Number.isInteger(maxRetries) || maxRetries < 1) {
  throw new Error('--max-retries must be a positive integer');
}
const relabelModel = values['relabel-model']!;
const reasoningModel = values['reasoning-model']!;
// `createRelabelJudge` (via `relabelJudgeFor`) already refuses `relabelModel === model`
// (canonicalized) as part of re-grounding independence (design R-2vi); checked here too so a
// non-`off` run refuses before constructing the reviewer's OWN judge either (AC7).
if (retryMode !== 'off' && !relabelModel.trim()) {
  throw new Error('--relabel-model must not be empty');
}

// The verdict rules live in THIS repo's own docs, never at `--root` (a scratch repo under
// `--fake`-style tests has no `docs/` of its own): `scriptRoot` locates this script's own sibling
// files, exactly as `tools/riksdag-incremental.ts`'s `scriptRoot` does for its own config/tool files.
const rulesText = loadVerdictRules(scriptRoot);

// --- --apply: review -> decide -> revert-and-reloop, up to --max-rounds rounds. --------------------
if (apply) {
  if (!values['pr-head-sha']) {
    throw new Error('review-data-pr.ts --apply: --pr-head-sha <sha> is required');
  }
  const prHeadSha = values['pr-head-sha']!;
  // Checked again inside `runApplyLoop`, but checking it here too means a moved branch is refused
  // BEFORE this constructs a judge or (for `--judge api`) runs the billing gate (design: "--apply
  // refuses unless --pr-head-sha matches the current HEAD at start").
  assertHeadMatches(root, prHeadSha);

  const escalateFraction =
    values['escalate-fraction'] !== undefined
      ? Number(values['escalate-fraction'])
      : process.env.REVIEW_ESCALATE_FRACTION !== undefined
        ? Number(process.env.REVIEW_ESCALATE_FRACTION)
        : undefined;
  if (
    escalateFraction !== undefined &&
    (!Number.isFinite(escalateFraction) || escalateFraction <= 0)
  ) {
    throw new Error('--escalate-fraction must be a positive number');
  }
  const maxRounds = Number(values['max-rounds']);
  if (!Number.isFinite(maxRounds) || maxRounds <= 0) {
    throw new Error('--max-rounds must be a positive number');
  }

  const judge = judgeFor(judgeKind, model, false, process.env, {
    ciApiBilling: values['ci-api-billing']!,
  });
  const fetchText = createTextFetcher({
    cacheDir: resolve(root, 'tools/out/riksdag-text'),
    refetchIf: (_dokId, cachedXml) => isUndecidedBet(cachedXml),
  });
  const shadow = values.shadow!;
  const prBody = values['pr-body-file']
    ? readFileSync(resolve(values['pr-body-file']!), 'utf8')
    : undefined;
  let prNumber: number | undefined;
  if (values['pr-number'] !== undefined) {
    prNumber = Number(values['pr-number']);
    if (!Number.isInteger(prNumber) || prNumber <= 0) {
      throw new Error('--pr-number must be a positive integer');
    }
  }
  // Relabel/reasoning judges (epic hemsida-rbfg): same `--judge` kind as the reviewer and the same
  // billing gate (`--ci-api-billing`) — `--judge fake` wires the fake relabel/reasoning judges too
  // (design: "there is no separate --fake flag", see the top doc comment). Never constructed under
  // `--retry-mode off`, so an `off` run needs no relabel/reasoning credential at all (AC1).
  const relabelJudge =
    retryMode !== 'off'
      ? relabelJudgeFor(judgeKind, relabelModel, model, false, process.env, {
          ciApiBilling: values['ci-api-billing']!,
        })
      : undefined;
  const reasoningJudge =
    retryMode !== 'off'
      ? createReasoningJudge(judgeKind, reasoningModel, process.env, {
          ciApiBilling: values['ci-api-billing']!,
        })
      : undefined;
  const relabelCache =
    retryMode !== 'off' && judgeKind !== 'fake'
      ? createRelabelFileCache(defaultRelabelCacheDir(root))
      : undefined;

  const outcome = await runApplyLoop({
    root,
    baseRef,
    prHeadSha,
    term: values.term,
    prBody,
    prNumber,
    judge,
    judgeKind,
    model,
    rulesText,
    maxCostUsd: maxCostUsd!,
    concurrency,
    escalateFraction,
    maxRounds,
    fetchText,
    shadow,
    push: !values['no-push']!,
    // `--judge fake`/a scratch `--root` has no `node_modules` of its own for `pnpm fmt` to run
    // against (same `!fake`-shaped guard `tools/riksdag-incremental.ts` uses for its own `pnpm fmt`
    // call) — this tool has no separate `--fake` flag (see the top doc comment), so this reuses the
    // judge kind as the signal instead.
    runFmt: judgeKind !== 'fake',
    retryMode,
    retryMaxCostUsd,
    maxRetries,
    relabelJudge,
    relabelModel,
    relabelCache,
    reasoningJudge,
    reasoningModel,
  });

  console.log(
    `--apply: ${outcome.action} after ${outcome.rounds.length} round(s), ${outcome.reverted.length} ` +
      `file(s) reverted, final head ${outcome.final_head_sha}${outcome.shadow ? ' (shadow, not pushed)' : ''}`,
  );
  outcomeSchema.parse(outcome);
  if (values['outcome-out']) {
    const outcomePath = resolve(values['outcome-out']!);
    mkdirSync(dirname(outcomePath), { recursive: true });
    writeJsonAtomic(outcomePath, outcome);
    console.log(`Outcome: ${outcomePath}`);
  }
  if (values['outcome-markdown-out']) {
    const mdPath = resolve(values['outcome-markdown-out']!);
    mkdirSync(dirname(mdPath), { recursive: true });
    writeFileSync(mdPath, renderOutcomeMarkdown(outcome));
    console.log(`Outcome markdown: ${mdPath}`);
  }
  process.exit(0);
}

// --- --dry-run: list what would be reviewed and the estimated cost. No network, no credential, ----
// no model call: `fetchText` is a stand-in that always reports "not cached" (the real fetcher would
// hit the network for an uncached document, which a dry run must never do).
if (dryRun) {
  const prepared = await prepareReviewFiles({
    root,
    baseRef,
    headRef,
    term: values.term,
    fetchText: async () => null,
  });
  const systemPrompt = buildReviewSystemPrompt(rulesText);
  console.log(`review-data-pr --dry-run (base ${baseRef}, head ${headRef} = ${prepared.headSha})`);
  console.log(
    `${prepared.changedPaths.length} changed path(s); ${prepared.promiseFiles.length} promise ` +
      'file(s) to review.',
  );
  let estimatedTotal = 0;
  for (const f of prepared.promiseFiles) {
    if (f.hasHardFinding) {
      console.log(`  ${f.path}: hard preflight finding, would skip the model call`);
      continue;
    }
    const estimate = estimateReviewCostUsd(systemPrompt, f.context, model);
    estimatedTotal += estimate;
    console.log(`  ${f.path}: ~$${estimate.toFixed(4)}`);
  }
  if (prepared.prFindings.length > 0) {
    console.log(`${prepared.prFindings.length} PR-level finding(s) outside the promise file set.`);
  }
  console.log(
    `Estimated cost: ~$${estimatedTotal.toFixed(4)}. No network call made, no credential needed, ` +
      'no file changed. Exiting 0.',
  );
  process.exit(0);
}

// --summary-out carries this invocation's own outcome so a shared CI run-budget ledger can read real
// spend regardless of how the run ended; the try/finally starts right after argument validation, so
// every failure past this point still gets a summary written.
let stepSummary: StepSummary = { status: 'failed', cost_usd: 0, sent: 0, cached: 0, skipped: 0 };
let report: ReviewRunReport | undefined;
try {
  const judge = judgeFor(judgeKind, model, false, process.env, {
    ciApiBilling: values['ci-api-billing']!,
  });
  // Same `refetchIf` as `tools/fetch-riksdag-text.ts`: a bet cached while still `planerat` is
  // refetched every run until its decision is recorded (hemsida-ber9) — without this, a bet that
  // was undecided when its text was first cached (e.g. after CI restored an older `riksdag-text`
  // cache archive) would stay "not yet decided" here forever, even once it genuinely has been,
  // wrongly flagging an otherwise-correct promotion as a hard `planned_not_decided` finding.
  const fetchText = createTextFetcher({
    cacheDir: resolve(root, 'tools/out/riksdag-text'),
    refetchIf: (_dokId, cachedXml) => isUndecidedBet(cachedXml),
  });
  report = await runReview({
    root,
    baseRef,
    headRef,
    term: values.term,
    fetchText,
    judge,
    judgeKind,
    model,
    rulesText,
    maxCostUsd: maxCostUsd!,
    concurrency,
  });
  const sent = report.files.filter(
    (f) => f.decided_by === 'judge' && f.cost_usd !== undefined,
  ).length;
  const cached = report.files.filter(
    (f) => f.decided_by === 'judge' && f.cost_usd === undefined,
  ).length;
  const skipped = report.files.filter(
    (f) => f.decision === 'unjudged' || f.decided_by === 'preflight',
  ).length;
  stepSummary = {
    status: report.status,
    cost_usd: report.spend.spent_usd,
    sent,
    cached,
    skipped,
    total: report.totals.reviewed_promise_files,
    remaining: report.totals.reviewed_promise_files - sent - cached,
  };
} finally {
  if (values['summary-out']) writeStepSummary(resolve(values['summary-out']!), stepSummary);
}
if (!report) {
  // Unreachable in practice: `runReview` above either returns a report or throws, which propagates
  // past the `finally` above before this line. Guards the type (`ReviewRunReport | undefined`)
  // rather than asserting it away.
  throw new Error('review-data-pr: internal error, no report was produced');
}

console.log(
  `${report.status}: ${report.totals.indefensible} indefensible, ${report.totals.defensible} ` +
    `defensible, ${report.totals.unjudged} unjudged; spent $${report.spend.spent_usd.toFixed(4)}`,
);
// Validate against the report's own schema before writing: a shape bug must fail loudly here, not
// get silently written as a report hemsida-bss6.4/hemsida-bss6.5 then parse and misread.
reviewRunReportSchema.parse(report);
if (values.out) {
  const outPath = resolve(values.out);
  mkdirSync(dirname(outPath), { recursive: true });
  writeJsonAtomic(outPath, report);
  console.log(`Report: ${outPath}`);
}
if (values['markdown-out']) {
  const mdPath = resolve(values['markdown-out']);
  mkdirSync(dirname(mdPath), { recursive: true });
  writeFileSync(mdPath, renderReviewMarkdown(report));
  console.log(`Markdown: ${mdPath}`);
}
// `budget_exceeded` is an expected, non-failing outcome (raising --max-cost is a deliberate choice,
// not a fire drill), same convention as every other billed tool here; `incomplete` (a file this run
// genuinely could not judge) is a real signal that this run is not reviewable yet.
if (report.status === 'incomplete') process.exitCode = 1;
