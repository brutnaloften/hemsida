/**
 * Pure helpers for the CI incremental Riksdag pipeline (hemsida-4np.21.8, `tools/riksdag-incremental.ts`).
 * Everything here is side-effect free and unit tested in `riksdag-incremental.test.ts`; the script itself
 * only wires these to real `execFileSync`/`fs` calls and the `tools/lib/pr.ts` git helpers.
 */
import { z } from 'zod';
import { addDays, DEFAULT_LOOKBACK_DAYS } from './riksdag-ingest.ts';

// ---- staging guard (the single most important correctness property of this pipeline) -----------

/**
 * The ONLY paths this pipeline may ever stage or commit: promise files, decision and motion files, the shared
 * freshness manifest and a few per-term bookkeeping files. Everything else this run touches — `riksdag-candidates/`, `tools/out/` (score
 * runs, link runs, sfs-judge runs, the generated configs, caches) — is local/ephemeral working state
 * that must never reach git, even by accident. An allow-list (rather than a deny-list of
 * `riksdag-candidates/`/`tools/out/`) is deliberate: a NEW kind of run output the pipeline starts
 * writing later is rejected by default instead of silently slipping through a deny-list that was
 * never updated for it.
 */
const ALLOWED_STAGING_PATTERNS: readonly RegExp[] = [
  /^src\/data\/\d{4}-\d{4}\/promises\/[^/]+\.json$/,
  /^src\/data\/freshness\.json$/,
  // hemsida-5l60.6: the facts files tools/build-decisions.ts writes, `<rm>-<beteckning>.json`.
  /^src\/data\/\d{4}-\d{4}\/decisions\/\d{4}-\d{2}-[a-z0-9-]+\.json$/,
  // hemsida-5l60.12: model-written text about a decision (tools/write-decision-texts.ts).
  /^src\/data\/\d{4}-\d{4}\/decision-texts\/\d{4}-\d{2}-[a-z0-9-]+\.json$/,
  // hemsida-5l60.25: the facts files tools/ingest-motions.ts writes, `<rm>-<number>.json`.
  /^src\/data\/\d{4}-\d{4}\/motions\/\d{4}-\d{2}-[a-z0-9]+\.json$/,
  // hemsida-hmf2: the authoritative "still on apply-links' placeholder" tracking list write-reasoning
  // itself reports (`--skipped-out`), one per term — see "write-reasoning stragglers" below.
  /^src\/data\/\d{4}-\d{4}\/reasoning-pending\.json$/,
  // hemsida-bss6.9: the per-term verdict-history file the review/revert step appends to
  // (`tools/lib/data-review/revert.ts`, `tools/lib/data-review/history.ts`). The normal pipeline
  // never writes this path itself, but a revert commit (which re-runs this same staging guard) must
  // be allowed to stage it alongside the promise files it restores.
  /^src\/data\/\d{4}-\d{4}\/verdict-history\.json$/,
  // hemsida-5n3: the dedicated completeness marker
  // (`tools/lib/reasoning-completeness.ts`), separate from `freshness.json` on purpose — see that
  // file's own doc comment. Only this pipeline, and only after its own hold-back/revert check,
  // ever advances it.
  /^src\/data\/\d{4}-\d{4}\/reasoning-completeness\.json$/,
  // hemsida-8acj: the ledger of SFS store keys already considered (`newlyIssuedLaws` below), kept in
  // git so it only advances when this run's PR is merged.
  /^src\/data\/\d{4}-\d{4}\/sfs-considered-laws\.json$/,
  // hemsida-5l60.19: contested decisions the reverse check found no promise for.
  /^src\/data\/\d{4}-\d{4}\/decisions-checked-unlinked\.json$/,
];

/** The subset of `paths` that matches none of the allowed patterns above. */
export function disallowedStagingPaths(paths: readonly string[]): string[] {
  return paths.filter((p) => !ALLOWED_STAGING_PATTERNS.some((re) => re.test(p)));
}

/**
 * Throws, naming every offending path, unless every path is in `ALLOWED_STAGING_PATTERNS`. Call this AFTER reverting
 * `riksdag-candidates/` on disk (`git checkout --`) and BEFORE `git add`, on the full changed-path
 * list — not just the ones the pipeline meant to add — so a bug upstream that also dirtied
 * `tools/out/` or a candidates file can never be committed by this pipeline.
 */
export function assertStagingGuard(paths: readonly string[]): void {
  const bad = disallowedStagingPaths(paths);
  if (bad.length > 0) {
    throw new Error(
      `riksdag-incremental: staging guard refused ${bad.length} path(s) outside the allow-list ` +
        `(ALLOWED_STAGING_PATTERNS) — candidates and tools/out/ run output must never be ` +
        `committed: ${bad.join(', ')}`,
    );
  }
}

// ---- cost cap resolution (the workflow's resolution chain, never hardcoded in the script) -------

export const DEFAULT_MAX_COST_USD = 20;

export interface ResolveMaxCostUsdInputs {
  /** `inputs.max_cost_usd` from the workflow's `workflow_dispatch`; '' or undefined when not given. */
  dispatchInput?: string;
  /** The repo variable (e.g. `vars.JUDGE_MAX_COST_USD`); '' or undefined when not set. */
  repoVar?: string;
  fallback?: number;
  /** The source name to report in an error for `dispatchInput` (default `inputs.max_cost_usd`,
   * every caller's own `workflow_dispatch` input is named that today; kept overridable in case a
   * future caller names its own input differently). */
  dispatchInputName?: string;
  /** The source name to report in an error for `repoVar` (default `vars.JUDGE_MAX_COST_USD`, the
   * riksdag-incremental pipeline's own cap). hemsida-bss6.6 passes `vars.REVIEW_MAX_COST_USD` here
   * for the review workflow's own, separate cap (epic D-6: "Separate budget... so a pipeline run
   * that spends its cap cannot starve review"). */
  repoVarName?: string;
}

/**
 * Cap resolution order: `dispatchInput` (a manual override on this run) beats `repoVar` (the repo's
 * standing default) beats `fallback` (20 USD unless overridden). This function IS "the workflow's
 * resolution chain" — both `riksdag-incremental.yml` (its own `JUDGE_MAX_COST_USD`/pipeline cap) and
 * `riksdag-review.yml` (its own `REVIEW_MAX_COST_USD`/review cap, hemsida-bss6.6) call it, via a
 * small node one-liner, in a step before invoking their respective tool's `--max-cost <resolved>`;
 * neither tool's own `--max-cost` flag has a default (both require it outside `--dry-run`), so the
 * fallback lives only here, never inside either script. `dispatchInputName`/`repoVarName` only
 * change the SOURCE NAME an error reports — they never change which inputs win.
 */
export function resolveMaxCostUsd({
  dispatchInput,
  repoVar,
  fallback = DEFAULT_MAX_COST_USD,
  dispatchInputName = 'inputs.max_cost_usd',
  repoVarName = 'vars.JUDGE_MAX_COST_USD',
}: ResolveMaxCostUsdInputs): number {
  const candidate =
    dispatchInput !== undefined && dispatchInput.trim() !== ''
      ? { source: dispatchInputName, raw: dispatchInput }
      : repoVar !== undefined && repoVar.trim() !== ''
        ? { source: repoVarName, raw: repoVar }
        : { source: 'the hardcoded fallback', raw: String(fallback) };
  const n = Number(candidate.raw);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(
      `resolveMaxCostUsd: ${candidate.source} is ${JSON.stringify(candidate.raw)}, not a positive number`,
    );
  }
  return n;
}

export type RetryMode = 'off' | 'shadow' | 'on';

/**
 * `riksdag-review.yml`'s re-grounding mode from `vars.DATA_REVIEW_RETRY` (epic hemsida-rbfg, design
 * R-7): unset means `shadow`, never `off` or `on`; an unknown value means `off`, with a warning.
 */
export function resolveRetryMode(repoVar: string | undefined): {
  mode: RetryMode;
  warning?: string;
} {
  if (repoVar === undefined || repoVar === '') return { mode: 'shadow' };
  if (repoVar === 'off' || repoVar === 'shadow' || repoVar === 'on') return { mode: repoVar };
  return {
    mode: 'off',
    warning: `riksdag-review: vars.DATA_REVIEW_RETRY=${JSON.stringify(repoVar)} is not one of off/shadow/on; defaulting to off`,
  };
}

// ---- which promises need the SFS judge --------------------------------------------------------

export interface PairResultLike {
  promise_id: string;
  document_id: string;
  proposed: boolean;
}

/** dok_id -> doktyp (e.g. from the riksdag ingest store). */
export type DoktypOf = (dokId: string) => string | undefined;

/**
 * Promise ids this run's own link-pairs results proposed a NEW `prop` (proposition) pair for — the
 * only promises `judge-sfs` needs to (re-)judge, since a law is only reached through a proposition
 * already linked as evidence. Judging every legislative promise on every incremental run would waste
 * the shared budget on promises this run found nothing new for.
 */
export function promiseIdsWithNewPropPairs(
  results: readonly PairResultLike[],
  doktypOf: DoktypOf,
): string[] {
  const ids = new Set<string>();
  for (const r of results) {
    if (!r.proposed) continue;
    if (doktypOf(r.document_id) === 'prop') ids.add(r.promise_id);
  }
  return [...ids].sort();
}

/**
 * Laws in the SFS store that no earlier run has planned judge-sfs pairs for (hemsida-8acj).
 * `promiseIdsWithNewPropPairs` plus judge-sfs's `--since` only reach a law through a proposition this
 * run linked, so a law issued AFTER its proposition was linked in an earlier run was never judged.
 * The pipeline keeps the store keys it has already considered in a ledger committed next to the
 * term's promises (`consideredLawsPath`), and judges the rest. The ledger travels inside the PR like
 * `freshness.json`, so it only moves on `main` when that PR is merged: a PR closed unmerged, a failed
 * run or a capped one leaves it where it was, and the next run plans the same laws again (from the
 * judge cache). A term with no ledger yet counts every law in the store as new, which for a new term
 * is the right answer and otherwise only costs one bounded, capped pass.
 */
export function newlyIssuedLaws(
  current: readonly string[],
  considered: readonly string[] | undefined,
): string[] {
  const seen = new Set(considered ?? []);
  return [...new Set(current)].filter((k) => !seen.has(k)).sort();
}

/** The committed ledger of SFS store keys `newlyIssuedLaws` treats as already considered. */
export function consideredLawsPath(term: string): string {
  return `src/data/${term}/sfs-considered-laws.json`;
}

export const consideredLawsSchema = z.array(z.string().min(1));

/** The ledger after a run that judged every pair it planned: the old one plus every law now in the store. */
export function advanceConsideredLaws(
  considered: readonly string[] | undefined,
  current: readonly string[],
): string[] {
  return [...new Set([...(considered ?? []), ...current])].sort();
}

// ---- write-reasoning stragglers (hemsida-hmf2) -------------------------------------------------

/**
 * `src/data/<term>/reasoning-pending.json` is the authoritative "still on apply-links' mechanical
 * placeholder" list for the term, written by the pipeline from write-reasoning's own `--skipped-out`
 * output (never re-derived by pattern-matching promise content: an earlier version of this bead did
 * that by checking whether a promise's reasoning text contained one of its own evidence designations,
 * which review caught producing false positives against real, already-written AI reasoning that
 * happens to cite a designation for an unrelated reason — e.g. an outcome/statistics promise whose
 * evidence `designation` is a short, generic string). On each run this is read, unioned with this
 * run's own `touchedIds`, fed to write-reasoning as its `--ids-file`, and replaced with whatever
 * write-reasoning's `--skipped-out` reports is still pending afterwards — so a promise write-reasoning
 * alone failed to finish keeps being retried on later runs even once its evidence stops changing
 * (the bead's motivating case: 2 of 45 promises, every later run since). `tools/riksdag-incremental.ts`
 * reads/writes the file directly (a plain `string[]`, path `src/data/<term>/reasoning-pending.json`);
 * it is simple enough not to need a helper here.
 */

/**
 * Whether this run's unresolved candidates are inside the SCORED WINDOW — only then must the
 * freshness watermark be held back (see `tools/riksdag-incremental.ts`'s "CRITICAL" comment on this).
 * A `write-reasoning` step ending anything but `complete` must NOT hold the watermark back by itself
 * (hemsida-hmf2): its own placeholder is already safe to publish, has nothing to do
 * with which documents this run's window covered, and the straggler-retry mechanism above already
 * keeps trying it on later runs independently — so a single promise permanently stuck on write-
 * reasoning's validator would otherwise block the watermark forever, even once link-pairs/judge-sfs
 * have fully judged every candidate in the window. Only `link-pairs`/`judge-sfs` ending anything but
 * `complete` leaves real candidates unjudged INSIDE the window, which is what must not be skipped
 * over by an advancing watermark.
 */
export function shouldHoldBackWatermark(reports: readonly StepReport[]): boolean {
  return reports.some((r) => r.status !== 'complete' && stepHoldsBackWatermark(r.step));
}

/** Whether `step` ending anything but `complete` holds the freshness watermark back by itself. */
export function stepHoldsBackWatermark(step: string): boolean {
  return !OUTSIDE_WINDOW_STEPS.has(step);
}

// ---- Klart / Återstår lists and stale analyses (hemsida-jpgr, docs/design/analys-page.md) --------

/** Step name of the progress-list writer (`write-analysis.ts --sections progress`). */
export const PROGRESS_STEP = 'write-progress';
/** Step name of the stale-analysis rewrite (`write-analysis.ts --stale-only`, its own cap). */
export const ANALYSIS_STEP = 'rewrite-analysis';

/** Step name of the decision files (`tools/build-decisions.ts`, hemsida-5l60.6). */
export const DECISIONS_STEP = 'build-decisions';

/**
 * The `timeout` of a subprocess with these limits in milliseconds: the smallest of them, as the
 * whole number of at least 1 that `execFileSync` requires (0 would mean no limit).
 */
export function subprocessTimeoutMs(...limits: number[]): number {
  return Math.max(1, Math.floor(Math.min(...limits)));
}

/** Step name of the decision headlines (`tools/write-decision-texts.ts`, hemsida-5l60.12). */
export const HEADLINES_STEP = 'write-decision-headlines';

/** Step name of the decisions' Analys (`tools/write-decision-analysis.ts`, hemsida-5l60.15). */
export const DECISION_ANALYSIS_STEP = 'write-decision-analysis';

/** Analyses one run writes at most: the touched and out-of-date ones, never a backfill. */
export const MAX_DECISION_ANALYSES_PER_RUN = 5;

/** Headlines one run writes at most; the rest, older, wait for a later run. */
export const MAX_HEADLINES_PER_RUN = 40;

/**
 * The part of the analysis cap that the stale-analysis rewrite leaves for the decision texts, which
 * run after it (the decision files they are written from are built in between).
 */
export function decisionTextReserveUsd(analysisCapUsd: number): number {
  return Math.min(0.25, analysisCapUsd / 2);
}

/** Step name of the reverse check of contested decisions with no linked promise (9f). */
export const REVERSE_CHECK_STEP = 'reverse-check';
/** What one run spends on the reverse check at most, out of what the shared budget has left. */
export const REVERSE_CHECK_MAX_COST_USD = 2;
/** Decisions one run checks at most; the rest wait for the next run. */
export const MAX_REVERSE_CHECKS_PER_RUN = 6;

/** Step name of the motion files (`tools/ingest-motions.ts`, hemsida-5l60.25). */
export const MOTIONS_STEP = 'ingest-motions';

/**
 * The term that ended most recently on `today` (`YYYY-MM-DD`). Its decisions still get laws after it
 * ends, so the pipeline keeps refreshing its decision files. Terms begin 1 September 2018 + 4n.
 */
export function lastEndedTerm(today: string): string {
  const year = Number(today.slice(0, 4));
  let start = 2018 + 4 * Math.floor((year - 2018) / 4);
  if (today < `${start}-09-01`) start -= 4;
  return `${start - 4}-${start}`;
}

/**
 * Steps that write text about promises this run already changed and have nothing to do with which
 * documents the scored window covered, so their ending capped or incomplete never holds the
 * watermark back: write-reasoning (above), and the two write-analysis steps, whose missing or stale
 * output the site hides (a stale `progress` or `analysis` is treated as absent).
 */
const OUTSIDE_WINDOW_STEPS: ReadonlySet<string> = new Set([
  'write-reasoning',
  DECISIONS_STEP,
  MOTIONS_STEP,
  REVERSE_CHECK_STEP,
  PROGRESS_STEP,
  ANALYSIS_STEP,
  HEADLINES_STEP,
  DECISION_ANALYSIS_STEP,
]);

/**
 * The promises the write-analysis steps run on: every promise this run changed (`touched`, from
 * apply-links) or wrote reasoning for (`reasoningIds`, which also holds earlier stragglers), less the
 * ones still on apply-links' placeholder reasoning (`stillPending`). A list written from placeholder
 * reasoning would go stale as soon as the real reasoning lands, since the reasoning is part of the
 * fingerprint (`evidenceBasis`). write-analysis itself then skips a promise whose field is current or
 * not eligible, so the ids here are candidates, not planned writes. Promises nobody touched are never
 * listed: the lists are filled going forward, never backfilled (docs/design/analys-page.md).
 */
export function analysisStepIds(
  touched: readonly string[],
  reasoningIds: readonly string[],
  stillPending: readonly string[],
): string[] {
  const pending = new Set(stillPending);
  return [...new Set([...touched, ...reasoningIds])].filter((id) => !pending.has(id)).sort();
}

/** Whether `term` (`YYYY-YYYY`) is still running on `today` (`YYYY-MM-DD`): it ends 1 September of
 * its last year, the same boundary `termDateRange` (tools/lib/submission/sources.ts) uses. Only the
 * running term gets progress lists from the pipeline; an ended term's lists change only with the
 * term-end sweep's verdicts. */
export function isTermRunning(term: string, today: string): boolean {
  const m = /^(\d{4})-(\d{4})$/.exec(term);
  if (!m) throw new Error(`not a term id: "${term}"`);
  return today < `${m[2]}-09-01`;
}

export const DEFAULT_ANALYSIS_MAX_COST_USD = 1;

/**
 * The stale-analysis rewrite's own cap, separate from the shared pipeline cap (owner's open question
 * 5 in docs/design/analys-page.md: a small separate cap, so rewriting analyses can never starve the
 * Riksdag judging). Order like `resolveMaxCostUsd`: the dispatch input, then the repo variable
 * (`vars.ANALYSIS_MAX_COST_USD`), then `fallback`. Unlike the shared cap, 0 is allowed and turns the
 * rewrite off: stale analyses then stay stale, which the site handles (a notice page, no link card).
 */
export function resolveAnalysisMaxCostUsd({
  dispatchInput,
  repoVar,
  fallback = DEFAULT_ANALYSIS_MAX_COST_USD,
}: {
  dispatchInput?: string;
  repoVar?: string;
  fallback?: number;
}): number {
  const candidate =
    dispatchInput !== undefined && dispatchInput.trim() !== ''
      ? { source: 'inputs.analysis_max_cost_usd', raw: dispatchInput }
      : repoVar !== undefined && repoVar.trim() !== ''
        ? { source: 'vars.ANALYSIS_MAX_COST_USD', raw: repoVar }
        : { source: 'the hardcoded fallback', raw: String(fallback) };
  const n = Number(candidate.raw);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(
      `resolveAnalysisMaxCostUsd: ${candidate.source} is ${JSON.stringify(candidate.raw)}, not a non-negative number`,
    );
  }
  return n;
}

// ---- window dates -------------------------------------------------------------------------------

/** Window start: the previous watermark minus the ingest lookback, same rule `ingest-riksdag` uses. */
export function windowStart(previousWatermark: string): string {
  return addDays(previousWatermark, -DEFAULT_LOOKBACK_DAYS);
}

// ---- PR title/body -------------------------------------------------------------------------------

export interface VerdictTransition {
  id: string;
  from: string;
  to: string;
}

export interface StepSpend {
  step: string;
  cost_usd: number;
}

export interface PrBodyInput {
  bead: string;
  term: string;
  windowStart: string;
  windowEnd: string;
  previousWatermark: string;
  documentsIngested: number;
  /** Pairs link-pairs (step 5) judged — promise/document pairs, not promises. */
  linkPairsJudged: number;
  /** Pairs judge-sfs (step 7) judged — promise/law pairs; 0 when it never ran. */
  sfsPairsJudged: number;
  transitions: readonly VerdictTransition[];
  spend: readonly StepSpend[];
  capUsd: number;
  changedPaths: readonly string[];
  /**
   * Billed steps that ended budget_exceeded/incomplete this run (hemsida-hmf2): `failed` never
   * reaches here, since that status still aborts the whole run before any commit. Defaults to `[]`
   * for a fully `complete` run, which adds no extra section to the body.
   */
  partialSteps?: readonly StepReport[];
}

/**
 * Whether this run is worth a PR: a promise, decision or motion file changed, OR the freshness watermark's
 * `latestPeriod` itself advanced (not just `fetchedAt`). Either alone is enough — a promise change
 * always matters regardless of the watermark, and a watermark advance with zero promise changes
 * still has to be committed, or the window this pipeline scores from next time never grows and the
 * site's Riksdag freshness date goes stale forever on every run that finds nothing to act on
 * (`tools/score-new-riksdag-documents.ts`, PR #311, established this — regression-tested here after
 * an earlier revision of this pipeline dropped the watermark-advance half of the condition).
 */
export function shouldOpenPr(opts: {
  promiseChanged: boolean;
  decisionsChanged: boolean;
  decisionTextsChanged: boolean;
  motionsChanged: boolean;
  checkedChanged: boolean;
  watermarkAdvanced: boolean;
}): boolean {
  return (
    opts.promiseChanged ||
    opts.decisionsChanged ||
    opts.decisionTextsChanged ||
    opts.checkedChanged ||
    opts.motionsChanged ||
    opts.watermarkAdvanced
  );
}

// hemsida-4np.6: `buildPrTitle`/`buildPrBody` below build this pipeline's PR title/body from its
// own run shape (window, document/pair counts, verdict transitions, per-step spend against a
// cap). They stay here rather than moving into the shared `tools/lib/pr.ts`: other batch tools
// (e.g. a manual backfill, a `link-pairs` run) don't share this pipeline's window/spend/transition
// fields, so a generic "PR body from a run" helper would either take an overly generic bag of
// strings (no real reuse) or force those other tools' run shapes to fit this one's. `pr.ts` keeps
// the genuinely shared pieces (the git helpers, `openPrPerChange`); this module keeps the parts
// specific to its own run.
export function buildPrTitle(input: { windowStart: string; windowEnd: string }): string {
  return `feat(data): Riksdag incremental run ${input.windowStart}..${input.windowEnd}`;
}

/** Decision and motion files are counted, not listed: a run can write more than a body holds. */
function changedFilesText(paths: readonly string[]): string {
  let listed = [...paths];
  const counts: string[] = [];
  for (const kind of ['decision', 'motion']) {
    const rest = listed.filter((p) => !p.includes(`/${kind}s/`));
    if (rest.length < listed.length) {
      counts.push(`${listed.length - rest.length} ${kind} file(s)`);
    }
    listed = rest;
  }
  return [...listed, ...counts].join(', ');
}

/** The body of the PR a run with a failed billed step opens for its free files (hemsida-xuhh). */
export function buildFreeFilesPrBody(input: {
  bead: string;
  term: string;
  changedPaths: readonly string[];
}): string {
  return [
    `Bead: ${input.bead}`,
    '',
    `Incremental Riksdag pipeline for ${input.term}: a step before the decision files failed, so this ` +
      'PR holds only the decision and motion files, which are written without a model. No promise, ' +
      'verdict or freshness date changed; the next run takes the same window again.',
    '',
    `Changed files: ${changedFilesText(input.changedPaths)}`,
  ].join('\n');
}

/**
 * The PR body the bead's acceptance criteria require: the window, document and pair counts, every
 * promise this run changed with its verdict transition, spend per step and total against the cap,
 * and an explicit note that code-reviewer approval is required before merge (this pipeline never
 * merges its own PR).
 */
export function buildPrBody(input: PrBodyInput): string {
  const totalSpend = input.spend.reduce((sum, s) => sum + s.cost_usd, 0);
  const partialSteps = input.partialSteps ?? [];
  const lines = [
    `Bead: ${input.bead}`,
    '',
    `Incremental Riksdag pipeline for ${input.term}, window ${input.windowStart}..${input.windowEnd} ` +
      `(previous watermark ${input.previousWatermark}).`,
    `- Documents ingested in this window: ${input.documentsIngested}`,
    `- link-pairs judged (promise/document): ${input.linkPairsJudged}`,
    `- judge-sfs judged (promise/law): ${input.sfsPairsJudged}`,
    '',
    input.transitions.length > 0
      ? `**Promises changed (${input.transitions.length}):**\n` +
        input.transitions.map((t) => `- \`${t.id}\`: ${t.from} → ${t.to}`).join('\n')
      : '**Promises changed:** none (evidence-only changes; no verdict moved).',
    '',
    '**Spend:**\n' +
      input.spend.map((s) => `- ${s.step}: $${s.cost_usd.toFixed(4)}`).join('\n') +
      `\n- Total: $${totalSpend.toFixed(4)} of a $${input.capUsd.toFixed(2)} cap`,
    '',
    `Changed files: ${changedFilesText(input.changedPaths)}`,
    '',
    // hemsida-hmf2: this run is PARTIAL — one or more billed steps hit the cost cap or a transient
    // error before judging/writing everything they could have. What they DID finish is in this PR;
    // what they did not is cached by content and picked up by the next run, never re-paid-for.
    ...(partialSteps.length > 0
      ? [...jobSummaryLines(partialSteps, aggregateStatus(partialSteps), { committed: true }), '']
      : []),
    'Evidence and verdicts were set by a model with no human review step (see AGENTS.md); this PR ' +
      'is reviewed and, when clean, merged by the `riksdag-review` workflow (hemsida-bss6.6) — ' +
      'never by a human-free path that skipped that review.',
  ];
  return lines.join('\n');
}

// ---- recovery (hemsida-4np.21.9): an interrupted run's job summary and exit outcome -------------

/**
 * One row per billed step (link-pairs, judge-sfs, write-reasoning) actually attempted this run, for
 * the job summary of an interrupted run. `total`/`remaining` come straight from the step's own
 * `--summary-out` (tools/lib/run-budget.ts's `StepSummary`), which every billed tool now fills.
 */
export interface StepReport {
  step: string;
  run_name: string;
  status: string;
  sent: number;
  cached: number;
  skipped: number;
  total?: number;
  remaining?: number;
  cost_usd: number;
}

/**
 * The job summary GitHub Actions renders on the run page (`$GITHUB_STEP_SUMMARY`): one row per billed
 * step attempted so far, with its sent/cached/skipped/remaining counts, and a closing note. By
 * default (`committed: false`, an aborted run — a `failed` step, or a `budget_exceeded`/`incomplete`
 * run that ended up with nothing to commit) the note says plainly that nothing was committed and the
 * next run recovers from the cache; a completed run never calls this at all, since its PR body
 * already carries the same spend/progress information (`buildPrBody` above). `committed: true`
 * (hemsida-hmf2) is for a run that DID commit/open a PR despite one or more steps ending
 * budget_exceeded/incomplete — the note then says this run committed what it finished instead of
 * discarding it, and the next run only pays for what is still remaining.
 */
export function jobSummaryLines(
  reports: readonly StepReport[],
  outcomeStatus: string,
  opts: { committed?: boolean; freeFiles?: boolean } = {},
): string[] {
  const committed = opts.committed ?? false;
  return [
    `## Riksdag incremental pipeline: ${outcomeStatus}`,
    '',
    '| Step | Run | Status | Sent | Cached | Skipped | Remaining | Cost (USD) |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...reports.map(
      (r) =>
        `| ${r.step} | ${r.run_name} | ${r.status} | ${r.sent} | ${r.cached} | ${r.skipped} | ` +
        `${r.remaining ?? '-'} | $${r.cost_usd.toFixed(4)} |`,
    ),
    '',
    committed
      ? shouldHoldBackWatermark(reports)
        ? 'This run committed what it DID finish instead of discarding it (see the PR). Every ' +
          'judgement already sent is cached (content-addressed, independent of the run name) — but ' +
          'this script refuses to start while a riksdag-incremental PR is open (step 1), and a step ' +
          'inside the scored window did not finish, so the freshness watermark was held back and ' +
          "re-running right now would redo this SAME run's work rather than continue it. Merge or " +
          'close this PR first, then re-run to pick up what is still remaining above.'
        : 'This run committed what it DID finish instead of discarding it (see the PR). Only steps ' +
          'that write text about promises this run changed did not finish, so the freshness ' +
          'watermark advanced as usual; the annotations name what each of them left undone.'
      : (opts.freeFiles
          ? 'Nothing the billed steps wrote was committed; the decision and motion files have a PR of ' +
            'their own, which must be merged or closed before a re-run. '
          : 'No commit and no PR were made this run. ') +
        'Every judgement already sent is cached ' +
        '(content-addressed, independent of the run name), so the next run recovers from the cache ' +
        'and only pays for what is still remaining above.',
  ];
}

/**
 * The aggregate status to head a job summary/PR-body table with, from several non-`complete` steps'
 * own statuses: `incomplete` (a transient-error or validator-exhaustion run) if any step is
 * `incomplete`, else `budget_exceeded` if any step is that — the two statuses this is ever actually
 * called with (hemsida-hmf2; a `failed` step still aborts the whole run before any of this
 * partial-commit reporting runs, via `BilledStepInterrupted` in `tools/riksdag-incremental.ts`). Falls
 * back to the first report's own status rather than guessing, if `reports` is empty or ever carries
 * a status outside those two — so a future status value is surfaced as itself, never mislabeled.
 */
export function aggregateStatus(reports: readonly StepReport[]): string {
  if (reports.some((r) => r.status === 'incomplete')) return 'incomplete';
  if (reports.some((r) => r.status === 'budget_exceeded')) return 'budget_exceeded';
  return reports[0]?.status ?? 'complete';
}

// ---- $GITHUB_OUTPUT (hemsida-bss6.6) -------------------------------------------------------------

/**
 * `name=value\n` lines for `$GITHUB_OUTPUT` (the modern replacement for the deprecated
 * `::set-output::` annotation) — pure and unit tested here; `tools/riksdag-incremental.ts`'s own
 * `writeGithubOutput` wraps this with the "write to the real file when running under Actions, else
 * log it" side effect, same shape as `jobSummaryLines`/`writeJobSummary` above. The review workflow
 * (hemsida-bss6.6, `.github/workflows/riksdag-review.yml`) reads `pr_number`/`head_sha` from this
 * step's output to decide whether to call itself at all (`if:` a PR was opened) and which PR/SHA to
 * review.
 */
export function githubOutputLines(values: Readonly<Record<string, string>>): string {
  return (
    Object.entries(values)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n'
  );
}

/**
 * The PR number out of `gh pr create`'s own stdout — a URL ending in `/pull/<n>` — or `undefined`
 * if that shape is not found. Pure and unit tested here so `tools/riksdag-incremental.ts` itself
 * only has to call this and throw on `undefined`, never re-implement the regex inline untested.
 */
export function parsePrNumberFromGhPrCreateOutput(output: string): string | undefined {
  return /\/pull\/(\d+)\s*$/.exec(output)?.[1];
}

export interface InterruptedOutcome {
  /**
   * `budget_exceeded` is 0 (a capped run is expected, not a CI failure); `incomplete`/`failed` are 1
   * UNLESS `committed: true` (hemsida-hmf2), which is always 0 — a run that successfully committed
   * real, already safe-to-publish work is not a CI failure, even when some step didn't fully finish.
   */
  exitCode: 0 | 1;
  /** A full `::warning::`/`::error::` GitHub Actions annotation line, ready to print as is. */
  annotation: string;
}

/**
 * What the pipeline reports for a billed step ending anything but `complete`. With the default
 * `committed: false` (no commit/PR resulted — a `failed` step, or a `budget_exceeded`/`incomplete`
 * run that ended up with nothing to commit): `budget_exceeded` exits 0 with a warning annotation
 * (raising `vars.JUDGE_MAX_COST_USD` is a deliberate choice, not a fire drill); `incomplete`
 * (transient API errors skipped) and `failed` exit 1, a real CI failure. `committed: true`
 * (hemsida-hmf2) is for a run that DID commit/open a PR despite this step's status — the annotation
 * then says so instead of claiming "no commit, no PR" (false in that case), and exits 0 regardless of
 * status, since committed, already safe-to-publish work is never itself a CI failure. Either way the
 * run is recoverable — the next run judges only what is still remaining, from the same cache.
 */
/**
 * What to do after a committed partial run, per step. A step inside the scored window (link-pairs,
 * judge-sfs, judge-contrary) held the watermark back, so the next run redoes the window from the cache; a step
 * outside it (write-reasoning, write-progress, rewrite-analysis) did not, so the watermark advanced.
 * write-reasoning's stragglers are retried by later runs (reasoning-pending.json); the
 * write-analysis steps are not: what they left undone stays missing or stale (the site hides both)
 * until the promise changes again or someone runs tools/write-analysis.ts for it.
 */
function committedFollowUp(step: string, status: string): string {
  if (stepHoldsBackWatermark(step)) {
    return (
      'Every judgement already sent is cached; ' +
      (status === 'budget_exceeded'
        ? 'raise vars.JUDGE_MAX_COST_USD (or the workflow_dispatch max_cost_usd input), then '
        : '') +
      'MERGE OR CLOSE THIS PR and re-run to continue from the cache (this script will not start a ' +
      'second run while the PR is open, and this step held the freshness watermark back).'
    );
  }
  const cap =
    status !== 'budget_exceeded'
      ? ''
      : step === ANALYSIS_STEP
        ? 'Its own cap is vars.ANALYSIS_MAX_COST_USD (or the analysis_max_cost_usd input). '
        : 'Raise vars.JUDGE_MAX_COST_USD (or the max_cost_usd input) to give it more. ';
  if (step === DECISIONS_STEP) {
    return (
      'This step does not hold the freshness watermark back; the next run builds the decision ' +
      'files again. See the step log for what failed.'
    );
  }
  if (step === HEADLINES_STEP) {
    return (
      (status === 'budget_exceeded'
        ? 'Its cap is vars.ANALYSIS_MAX_COST_USD (or the analysis_max_cost_usd input), within the shared one. '
        : '') +
      'This step does not hold the freshness watermark back; the next run writes the headlines that ' +
      'are missing.'
    );
  }
  if (step === DECISION_ANALYSIS_STEP) {
    return (
      (status === 'budget_exceeded'
        ? 'Its cap is vars.ANALYSIS_MAX_COST_USD (or the analysis_max_cost_usd input), within the shared one. '
        : '') +
      'This step does not hold the freshness watermark back; what it did not write stays missing or ' +
      'stale (the site hides both) until tools/write-decision-analysis.ts writes it.'
    );
  }
  if (step === MOTIONS_STEP) {
    return (
      'This step does not hold the freshness watermark back; the next run takes the motions that ' +
      'are missing. See the step log for what failed.'
    );
  }
  if (step === 'write-reasoning') {
    return (
      cap +
      'This step does not hold the freshness watermark back; the promises it did not finish are ' +
      'kept in reasoning-pending.json and retried by the next run.'
    );
  }
  return (
    cap +
    'This step does not hold the freshness watermark back and later runs do not retry it: what it ' +
    'did not write stays missing or stale (the site hides both) until the promise changes again ' +
    'or tools/write-analysis.ts is run for it. See the step log for the promises it skipped.'
  );
}

export function interruptedOutcome(
  step: string,
  runName: string,
  status: string,
  opts: { committed?: boolean; freeFiles?: boolean } = {},
): InterruptedOutcome {
  const committed = opts.committed ?? false;
  if (status === 'budget_exceeded') {
    return {
      exitCode: 0,
      annotation: committed
        ? `::warning::riksdag-incremental: budget exceeded at step "${step}" (run ${runName}); ` +
          'committed what this run DID finish instead of discarding it (see the PR). ' +
          committedFollowUp(step, 'budget_exceeded')
        : `::warning::riksdag-incremental: budget exceeded at step "${step}" (run ${runName}); ` +
          'no commit, no PR. Every judgement already sent is cached; raise vars.JUDGE_MAX_COST_USD ' +
          '(or the workflow_dispatch max_cost_usd input) and re-run to continue from the cache.',
    };
  }
  if (committed) {
    return {
      exitCode: 0,
      annotation:
        `::warning::riksdag-incremental: step "${step}" (run ${runName}) ended with status ` +
        `"${status}"; committed what this run DID finish instead of discarding it (see the PR). ` +
        committedFollowUp(step, status),
    };
  }
  return {
    exitCode: 1,
    annotation:
      `::error::riksdag-incremental: step "${step}" (run ${runName}) ended with status ` +
      `"${status}"; ` +
      (opts.freeFiles
        ? 'only the decision and motion files were committed, in a PR of their own. Re-run once it ' +
          'is merged or closed to recover from the cache.'
        : 'no commit, no PR. Re-run to recover from the cache.'),
  };
}

// ---- a run skipped because of an open PR (hemsida-pdwt) -----------------------------------------

export interface OpenPr {
  number: number;
  /** ISO timestamp, as `gh pr list --json createdAt` gives it. */
  createdAt: string;
}

/**
 * What a run reports when an open pipeline PR stops it at step 1: a `::warning::` annotation and job
 * summary lines naming each PR and how many whole days it has been open. The run still exits 0.
 */
export function openPrSkipReport(
  openPrs: readonly OpenPr[],
  now: Date,
): { annotation: string; summary: string[] } {
  const list = openPrs
    .map((pr) => {
      const days = Math.floor((now.getTime() - Date.parse(pr.createdAt)) / 86_400_000);
      return Number.isNaN(days)
        ? `#${pr.number}`
        : `#${pr.number} (open for ${days} day${days === 1 ? '' : 's'})`;
    })
    .join(', ');
  const message =
    `Nothing was run or spent: an open PR labelled "riksdag-incremental" blocks every run until it ` +
    `is merged or closed: ${list}.`;
  return {
    annotation: `::warning::riksdag-incremental: ${message}`,
    summary: ['## Riksdag incremental pipeline: skipped', '', message],
  };
}
