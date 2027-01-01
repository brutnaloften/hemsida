/**
 * Orchestration for the data-PR review CLI (hemsida-bss6.3, `tools/review-data-pr.ts`): finds the
 * changed promise files between two refs, runs the free preflight checks (hemsida-bss6.1) on each,
 * skips the billed judge (hemsida-bss6.2) entirely for a file that preflight already made
 * indefensible (a hard finding is indefensible regardless of what the model would say — cheaper and
 * correct), judges the rest under a shared budget, and assembles the `ReviewRunReport` (`./report.ts`).
 *
 * This module is READ-ONLY on git: it only reads (`git show`, `git diff`, `git ls-tree`, `git
 * rev-parse`) and fetches document text into the on-disk cache; it never stages, commits, reverts or
 * pushes anything (that is hemsida-bss6.5's job). `prepareReviewFiles` is also used by the CLI's
 * `--dry-run` path (with a no-op text fetcher), so the same file-classification and context-building
 * logic is exercised by both a dry run's cost estimate and a real run's judging.
 */
import { gitAt, parseNameList } from '../pr.ts';
import { runPreflight, runPrChecks, type DocMeta, type PrCheckInput } from './checks.ts';
import { betDecisionDate, isBetDecided, propsHandledBy } from '../decided-by.ts';
import { buildReviewContext, diffEvidence, type ReviewContext } from './context.ts';
import { buildReviewSystemPrompt, rulesHash, REVIEW_TEMPLATE_VERSION } from './prompt.ts';
import {
  estimateReviewCostUsd,
  reviewCacheKey,
  FileJudgementError,
  type FileJudge,
  type FileJudgeResult,
} from './judge.ts';
import { createReviewFileCache, fromCacheEntry, toCacheEntry, type ReviewCache } from './cache.ts';
import { createBudget, type Budget } from '../run-budget.ts';
import { isRiksdagEvidence, promiseSchema, type PromiseRecord } from '../schema.ts';
import type { Finding } from './types.ts';
import type { FileReviewResult, ReviewRunReport } from './report.ts';

const PROMISE_PATH_RE = /^src\/data\/(\d{4}-\d{4})\/promises\/([^/]+)\.json$/;
const DECISION_PATH_RE = /^src\/data\/\d{4}-\d{4}\/decisions\/[^/]+\.json$/;
const DECISION_TEXT_PATH_RE = /^src\/data\/\d{4}-\d{4}\/decision-texts\/[^/]+\.json$/;
const MOTION_PATH_RE = /^src\/data\/\d{4}-\d{4}\/motions\/[^/]+\.json$/;

/** Every path the base/head diff touched, `git diff --name-only <base>...<head>` (the standard
 * three-dot "what did head add on top of base's merge base" diff a PR review wants, not a plain
 * two-dot diff of two arbitrary points). */
export function diffPaths(root: string, baseRef: string, headRef: string): string[] {
  // --no-renames: a renamed file is a deletion plus a new file, and both must be listed.
  return parseNameList(
    gitAt(root, 'diff', '--name-only', '--no-renames', `${baseRef}...${headRef}`),
  );
}

/** `git show <ref>:<path>`, or `undefined` when the path does not exist at that ref (a new file on
 * head, or a file deleted on head). */
export function showAt(root: string, ref: string, path: string): string | undefined {
  try {
    return gitAt(root, 'show', `${ref}:${path}`);
  } catch {
    return undefined;
  }
}

/** Every promise id tracked at `ref` for `term` (not just the changed ones): `checkReasoningPending`
 * needs the full set to tell a real id from a typo/stale one. */
export function listPromiseIdsAt(root: string, ref: string, term: string): Set<string> {
  let out: string;
  try {
    out = gitAt(root, 'ls-tree', '-r', '--name-only', ref, '--', `src/data/${term}/promises`);
  } catch {
    return new Set();
  }
  return new Set(parseNameList(out).map((p) => p.replace(/^.*\//, '').replace(/\.json$/, '')));
}

function safeJsonParse(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Derives the subset of `DocumentStatus` the preflight checks and context builder need (`notes` for
 * `isDecided`, `references` for the bet-dated-before-its-proposition check) from the SAME cached
 * document text `./context.ts` already reads for the tier-1 extract and full-text passages
 * (`tools/out/riksdag-text/<dok_id>.xml`), via `tools/lib/decided-by.ts`'s already-tested
 * `isBetDecided`/`propsHandledBy` regex parsing — rather than a second live call to the
 * `/dokumentstatus/{id}.json` endpoint for the same fact. This means a `--fake` run (which seeds that
 * same cached text, never a second live-status fixture) gets real preflight behaviour for free, and
 * a standalone review job still never needs anything beyond the one document fetch design D-12
 * already asks for. The `document`/`committeeProposals`/`activities` fields of `DocumentStatus` are
 * filled with harmless placeholders, except the one `BES` activity that carries the decision date.
 */
export function docStatusFromXml(xml: string): DocMeta[string] {
  const decided = isBetDecided(xml);
  const decisionDate = betDecisionDate(xml);
  return {
    document: {
      dok_id: '',
      doktyp: '',
      subtyp: '',
      rm: '',
      beteckning: '',
      nummer: '',
      datum: '',
      publicerad: '',
      titel: '',
      organ: '',
      status: '',
      dokument_url_html: '',
      dokumentstatus_url_xml: '',
    },
    references: propsHandledBy(xml).map((ref_dok_id) => ({
      referenstyp: 'behandlar',
      ref_dok_id,
      ref_dok_typ: 'prop',
      ref_dok_subtyp: '',
      ref_dok_rm: '',
      ref_dok_bet: '',
      ref_dok_titel: '',
    })),
    committeeProposals: [],
    activities: decisionDate
      ? [{ kod: 'BES', namn: '', datum: decisionDate, status: 'inträffat', ordning: '' }]
      : [],
    notes: decided
      ? [{ kod: 'rdbeslut', text: '(decided; see the cached dokumentstatus text)' }]
      : [],
  };
}

export interface PreparedFile {
  path: string;
  id: string;
  term: string;
  base: PromiseRecord | undefined;
  head: PromiseRecord;
  /** `runPreflight`'s own findings plus (design) a hard finding when the file is genuinely new (no
   * base file at all, see `PrepareFileInput.isNewFile`): the pipeline never creates a new promise
   * file, so one appearing in this diff is always indefensible. A base file that exists but failed
   * to parse is a different, non-fatal case and never gets this finding. */
  preflightFindings: Finding[];
  hasHardFinding: boolean;
  context: ReviewContext;
}

export interface PrepareFileInput {
  path: string;
  id: string;
  term: string;
  /** Parsed base-branch content; `undefined` when there either is no base file (a genuinely new
   * promise file, see `isNewFile`) or the base file exists but failed to parse (its own separate,
   * non-fatal case — never a new-file finding, see `isNewFile`'s own doc). */
  base: PromiseRecord | undefined;
  /** The record to review: the head commit's parsed content for a first-pass file, or an in-memory
   * re-grounded candidate for `reviewCandidate` below — this function does not care which. */
  head: PromiseRecord;
  /** Whether this promise file is genuinely new on head (no base file at all), always a hard
   * finding — deliberately NOT derived from `base === undefined`: a base file that exists but fails
   * JSON/schema parsing also leaves `base` undefined, and that is a different, non-fatal case (the
   * base ref's own content is never this run's concern) that must never be reported as a new file.
   * `prepareReviewFiles` passes `baseText === undefined` (git's own answer); `reviewCandidate` below
   * passes `opts.base === undefined` (it never has a base file to parse at all). */
  isNewFile: boolean;
  fetchText: PrepareOptions['fetchText'];
  furtherPassages?: ReviewCandidateOptions['furtherPassages'];
}

/**
 * Builds one promise file's `PreparedFile`: the new-file hard finding (`isNewFile`), the new riksdag
 * documents (`diffEvidence`) and their cached text/live status (`docStatusFromXml`), the free
 * preflight checks (`runPreflight`) and the review context (`buildReviewContext`). Pulled out of
 * `prepareReviewFiles` so a caller reviewing an in-memory candidate (`reviewCandidate` below) runs
 * the EXACT same preflight/context pipeline as a first-pass file, without going through git at all
 * — the key property re-grounding depends on: a candidate reviewed in memory and the same candidate
 * reviewed after being committed must produce the same `ReviewContext`, and therefore the same
 * `reviewCacheKey` (`./judge.ts`).
 */
export async function prepareFile(input: PrepareFileInput): Promise<PreparedFile> {
  const { path, id, term, base, head, isNewFile, fetchText } = input;
  const extraFindings: Finding[] = [];
  if (isNewFile) {
    extraFindings.push({
      category: 'other_rule_violation',
      severity: 'hard',
      detail: `${path} is a NEW promise file; this pipeline only ever edits existing promise files`,
    });
  }

  const newDocs = diffEvidence(base?.evidence, head.evidence).added.filter(isRiksdagEvidence);
  const docMeta: Record<string, DocMeta[string]> = {};
  const rawTextByDokId: Record<string, string> = {};
  for (const doc of newDocs) {
    const text = await fetchText(doc.dok_id);
    if (text) {
      rawTextByDokId[doc.dok_id] = text;
      docMeta[doc.dok_id] = docStatusFromXml(text);
    }
  }

  const preflightFindings = [...extraFindings, ...runPreflight({ path, base, head, docMeta })];
  const context = buildReviewContext({
    path,
    base,
    head,
    docMeta,
    rawTextByDokId,
    preflightFindings,
    ...(input.furtherPassages ? { furtherPassages: input.furtherPassages } : {}),
  });
  return {
    path,
    id,
    term,
    base,
    head,
    preflightFindings,
    hasHardFinding: preflightFindings.some((f) => f.severity === 'hard'),
    context,
  };
}

export interface PrepareResult {
  headSha: string;
  changedPaths: string[];
  promiseFiles: PreparedFile[];
  /** Every changed path that failed to parse as a promise file or a promise schema error — reported
   * as a PR-level finding, never silently dropped. */
  prFindings: Finding[];
  /** Terms inferred from the changed promise files (usually zero or one). */
  terms: string[];
}

export interface PrepareOptions {
  root: string;
  baseRef: string;
  headRef: string;
  /** Explicit term override; inferred from the changed promise files when omitted. */
  term?: string;
  /** `tools/lib/riksdag-text.ts`'s `createTextFetcher`, or a no-op for `--dry-run`/`--fake` without
   * seeded text (a missing entry just means no full-text passages/live status for that document —
   * the tier-1-less, status-unknown case `./context.ts`/`./checks.ts` already handle). */
  fetchText: (dokId: string) => Promise<string | null>;
}

/**
 * Finds the changed promise files, builds each one's review context (design D-1b) and runs the free
 * preflight checks (design D-1a) on it. Used by the CLI's `--dry-run` path (a no-op `fetchText`, no
 * credentials) and by `runReview` below (the real fetcher) alike — one code path for "which files
 * would be reviewed and which already have a hard preflight finding", so a dry run's file list cannot
 * drift from what a real run judges. Its preflight decisions can: the no-op fetcher gives no live
 * document status, which downgrades some hard findings to attention. Its COST ESTIMATE can
 * also differ from the real spend: `prepareReviewFiles` never consults the on-disk review cache
 * (`./cache.ts`), so the estimate is always the full per-file cost, even for a file a real run would
 * get as a free cache hit.
 */
export async function prepareReviewFiles(opts: PrepareOptions): Promise<PrepareResult> {
  const headSha = gitAt(opts.root, 'rev-parse', opts.headRef);
  const changedPaths = diffPaths(opts.root, opts.baseRef, opts.headRef);

  const promisePaths: { path: string; term: string; id: string }[] = [];
  for (const p of changedPaths) {
    const m = PROMISE_PATH_RE.exec(p);
    if (m) promisePaths.push({ path: p, term: m[1]!, id: m[2]! });
  }
  const terms = [...new Set(promisePaths.map((p) => p.term))].sort();

  const prFindings: Finding[] = [];
  const promiseFiles: PreparedFile[] = [];

  for (const { path, term, id } of promisePaths) {
    const baseText = showAt(opts.root, opts.baseRef, path);
    const headText = showAt(opts.root, opts.headRef, path);
    if (headText === undefined) {
      prFindings.push({
        category: 'other_rule_violation',
        severity: 'hard',
        detail: `${path} was deleted between base and head; this pipeline never deletes a promise file`,
      });
      continue;
    }
    let headJson: unknown;
    try {
      headJson = JSON.parse(headText);
    } catch (err) {
      prFindings.push({
        category: 'other_rule_violation',
        severity: 'hard',
        detail: `${path} is not valid JSON on head: ${err instanceof Error ? err.message : String(err)}`,
      });
      continue;
    }
    const headParsed = promiseSchema.safeParse(headJson);
    if (!headParsed.success) {
      prFindings.push({
        category: 'other_rule_violation',
        severity: 'hard',
        detail: `${path} does not parse against the promise schema: ${headParsed.error.message}`,
      });
      continue;
    }
    const head = headParsed.data;
    let base: PromiseRecord | undefined;
    if (baseText !== undefined) {
      // An unparseable/invalid base is treated the same as "no base" for `prepareFile` below (never
      // thrown): it is not itself this bead's concern (the base ref's own content is never
      // something this run wrote), but a malformed head must still surface as a finding above.
      try {
        const baseParsed = promiseSchema.safeParse(JSON.parse(baseText));
        if (baseParsed.success) base = baseParsed.data;
      } catch {
        // Base does not parse as JSON at all: fall through with `base` left undefined.
      }
    }

    promiseFiles.push(
      await prepareFile({
        path,
        id,
        term,
        base,
        head,
        isNewFile: baseText === undefined,
        fetchText: opts.fetchText,
      }),
    );
  }

  return { headSha, changedPaths, promiseFiles, prFindings, terms };
}

/** The term of the first `riksdag-<term>` dataset that differs between two freshness manifests. */
function changedFreshnessTerm(
  base: string | undefined,
  head: string | undefined,
): string | undefined {
  type Manifest = { datasets?: Record<string, unknown> } | undefined;
  const before = (safeJsonParse(base) as Manifest)?.datasets ?? {};
  const after = (safeJsonParse(head) as Manifest)?.datasets ?? {};
  for (const [key, value] of Object.entries(after)) {
    const term = /^riksdag-(\d{4}-\d{4})$/.exec(key)?.[1];
    if (term && JSON.stringify(before[key]) !== JSON.stringify(value)) return term;
  }
  return undefined;
}

/**
 * The PR-level checks (hemsida-bss6.1's `runPrChecks`): flags a path outside
 * `assertStagingGuard`'s allow-list, AND checks the content of changed decision and motion files,
 * `freshness.json`, `reasoning-pending.json` and `sfs-considered-laws.json`. `term` is the single term inferred/given for this run; when more than one term
 * appears in `terms` and none was given explicitly, the freshness/reasoning-pending checks are
 * skipped for every term but the first (a PR touching more than one term's dataset in one run has
 * never happened in this pipeline; this is a defensive fallback, not an expected case).
 */
export function runPrLevelChecks(
  root: string,
  baseRef: string,
  headRef: string,
  changedPaths: readonly string[],
  terms: readonly string[],
  explicitTerm: string | undefined,
): Finding[] {
  const freshnessPath = 'src/data/freshness.json';
  const factsFiles = (pattern: RegExp) =>
    changedPaths
      .filter((path) => pattern.test(path))
      .map((path) => ({
        path,
        base: showAt(root, baseRef, path),
        head: showAt(root, headRef, path),
      }));
  const decisions = factsFiles(DECISION_PATH_RE);
  const motions = factsFiles(MOTION_PATH_RE);
  const decisionTexts = factsFiles(DECISION_TEXT_PATH_RE).map((f) => ({
    ...f,
    decision: showAt(root, headRef, f.path.replace('/decision-texts/', '/decisions/')),
  }));
  // A run with no promise change (decision files, a quiet week) still names its term in the
  // freshness dataset it moved or in a per-term file.
  const term =
    explicitTerm ??
    terms[0] ??
    changedPaths
      .map((p) => /^src\/data\/(\d{4}-\d{4})\/(?:reasoning|sfs-considered)[^/]*$/.exec(p)?.[1])
      .find((t) => t !== undefined) ??
    (changedPaths.includes(freshnessPath)
      ? changedFreshnessTerm(
          showAt(root, baseRef, freshnessPath),
          showAt(root, headRef, freshnessPath),
        )
      : undefined);
  if (term === undefined) {
    return runPrChecks({ changedPaths, term: '', decisions, motions, decisionTexts });
  }
  const pendingPath = `src/data/${term}/reasoning-pending.json`;
  const ledgerPath = `src/data/${term}/sfs-considered-laws.json`;
  const input: PrCheckInput = {
    changedPaths,
    term,
    decisions,
    motions,
    decisionTexts,
    freshness: changedPaths.includes(freshnessPath)
      ? {
          base: safeJsonParse(showAt(root, baseRef, freshnessPath)) ?? {},
          head: safeJsonParse(showAt(root, headRef, freshnessPath)) ?? {},
        }
      : undefined,
    reasoningPending: changedPaths.includes(pendingPath)
      ? {
          content: safeJsonParse(showAt(root, headRef, pendingPath)),
          knownIds: listPromiseIdsAt(root, headRef, term),
        }
      : undefined,
    consideredLaws: changedPaths.includes(ledgerPath)
      ? {
          base: safeJsonParse(showAt(root, baseRef, ledgerPath)) ?? [],
          head: safeJsonParse(showAt(root, headRef, ledgerPath)),
        }
      : undefined,
  };
  return runPrChecks(input);
}

export interface RunReviewOptions extends PrepareOptions {
  judge: FileJudge;
  judgeKind: string;
  model: string;
  rulesText: string;
  /** Required: the caller (the CLI) never falls back to an unlimited run. */
  maxCostUsd: number;
  concurrency?: number;
  cache?: ReviewCache;
  log?: (message: string) => void;
}

export type FileOutcome =
  | { kind: 'preflight' }
  | { kind: 'cached'; result: FileJudgeResult }
  | { kind: 'judged'; result: FileJudgeResult; costUsd: number }
  | { kind: 'unjudged'; reason: string };

export interface JudgeOneOptions {
  judge: FileJudge;
  judgeKind: string;
  model: string;
  systemPrompt: string;
  rulesHashHex: string;
  cache: ReviewCache;
  /** The budget this one call is charged against (`record`) and checked against (`remaining`)
   * before sending — the caller's own budget, never one this function creates (R-5 of the
   * hemsida-rbfg epic design: a retry's spend must land on the caller's retry ledger). */
  budget: Budget;
}

/**
 * Judges exactly one prepared file: cache lookup (`reviewCacheKey`), a pre-send budget check
 * (`estimateReviewCostUsd`), the judge call itself, and the resulting `FileOutcome` — cache.put and
 * budget.record on success, budget.record on a `FileJudgementError` that still carries a known cost
 * (contrast hemsida-oc1c). Pulled out of `judgeFiles` (hemsida-rbfg.2) so a caller judging a single
 * in-memory candidate (`reviewCandidate` below) gets EXACTLY the same cache key, estimate and
 * budget accounting as a first-pass file in the worker pool below, without needing that pool's own
 * concurrency/inflight bookkeeping (which only matters once more than one file can be in flight at
 * once).
 */
export async function judgeOne(file: PreparedFile, opts: JudgeOneOptions): Promise<FileOutcome> {
  const key = reviewCacheKey(
    opts.judgeKind,
    opts.model,
    opts.rulesHashHex,
    opts.systemPrompt,
    file.context,
  );
  const cached = opts.cache.get(key);
  if (cached) return { kind: 'cached', result: fromCacheEntry(cached) };

  const estimate = estimateReviewCostUsd(opts.systemPrompt, file.context, opts.model);
  if (opts.budget.remaining() < estimate) {
    return { kind: 'unjudged', reason: 'budget_exceeded' };
  }
  try {
    const result = await opts.judge.judge({
      instructions: opts.systemPrompt,
      context: file.context,
    });
    const costUsd = result.cost_usd ?? estimate;
    // `Budget.record` throws if `costUsd` lands far enough above `estimate` (a real cost that
    // wildly overshot its own pre-send guess, code review on hemsida-rbfg.5 round 3): caught here
    // rather than left to propagate, so one surprising invoice reverts/unjudges this one file
    // instead of crashing every caller of `judgeOne` (both `runReview`'s own worker pool and
    // `reviewCandidate`'s retry-loop caller). The cache write happens only once `record` has
    // actually succeeded (code review round 4, M2): caching an overspent call before the budget
    // accepted it would let a later run read it back as a free `cached` hit for a judgement whose
    // real cost was never actually recorded against any ledger.
    try {
      opts.budget.record(`review:${file.path}`, costUsd, estimate);
    } catch (budgetErr) {
      // The call was already billed: record the real cost anyway (hemsida-50gr) so
      // `summary().spent_usd` reflects it even though this file is reverted to unjudged.
      opts.budget.recordRegardless(`review:${file.path}`, costUsd);
      return {
        kind: 'unjudged',
        reason: `budget_exceeded: ${budgetErr instanceof Error ? budgetErr.message : String(budgetErr)}`,
      };
    }
    opts.cache.put(key, toCacheEntry(result));
    return { kind: 'judged', result, costUsd };
  } catch (err) {
    const costUsd = err instanceof FileJudgementError ? err.cost_usd : undefined;
    if (costUsd !== undefined) {
      try {
        opts.budget.record(`review:${file.path}`, costUsd, estimate);
      } catch (budgetErr) {
        // The judge call itself failed AND the (known) cost it still billed could not be charged:
        // record the real cost anyway (hemsida-50gr) so the ledger does not under-report it, then
        // report the budget failure, not the judge's own message — a caller tracking this ledger
        // (e.g. `runRetries`) needs to know the ledger is effectively dead for every later file,
        // which `reason === 'budget_exceeded'`-prefixed is exactly how it recognizes that case.
        opts.budget.recordRegardless(`review:${file.path}`, costUsd);
        return {
          kind: 'unjudged',
          reason: `budget_exceeded: ${budgetErr instanceof Error ? budgetErr.message : String(budgetErr)}`,
        };
      }
    }
    const message = err instanceof Error ? err.message : String(err);
    return { kind: 'unjudged', reason: message };
  }
}

/**
 * Judges every prepared file not already made indefensible by a hard preflight finding (design: "a
 * file whose preflight already has a hard finding is indefensible regardless; saves money"), under
 * one shared budget, with up to `concurrency` judge calls in flight at once. The pre-send cache
 * lookup/budget check here (before incrementing `inflight`) mirrors `judgeOne`'s own, so the
 * `budgetExceeded` latch accounts for every call already reserved by a concurrent worker, not just
 * this file's own estimate; `judgeOne` then does the real cache lookup, estimate check (against the
 * now-current `budget.remaining()`, already known to cover it) and judge call.
 */
async function judgeFiles(
  files: readonly PreparedFile[],
  opts: {
    judge: FileJudge;
    judgeKind: string;
    model: string;
    systemPrompt: string;
    rulesHashHex: string;
    cache: ReviewCache;
    budget: Budget;
    concurrency: number;
    log: (message: string) => void;
  },
): Promise<Map<string, FileOutcome>> {
  const results = new Map<string, FileOutcome>();
  const toJudge = files.filter((f) => !f.hasHardFinding);
  for (const f of files) if (f.hasHardFinding) results.set(f.path, { kind: 'preflight' });

  let next = 0;
  let inflight = 0;
  let budgetExceeded = false;

  async function worker(): Promise<void> {
    while (next < toJudge.length) {
      const file = toJudge[next++]!;
      if (budgetExceeded) {
        results.set(file.path, { kind: 'unjudged', reason: 'budget_exceeded' });
        continue;
      }
      const key = reviewCacheKey(
        opts.judgeKind,
        opts.model,
        opts.rulesHashHex,
        opts.systemPrompt,
        file.context,
      );
      const cached = opts.cache.get(key);
      if (cached) {
        results.set(file.path, { kind: 'cached', result: fromCacheEntry(cached) });
        continue;
      }
      const estimate = estimateReviewCostUsd(opts.systemPrompt, file.context, opts.model);
      if (opts.budget.remaining() - inflight < estimate) {
        budgetExceeded = true;
        opts.log(
          `budget_exceeded before judging ${file.path}: $${opts.budget.remaining().toFixed(4)} ` +
            `left, next request estimated $${estimate.toFixed(4)}`,
        );
        results.set(file.path, { kind: 'unjudged', reason: 'budget_exceeded' });
        continue;
      }
      inflight += estimate;
      try {
        const outcome = await judgeOne(file, {
          judge: opts.judge,
          judgeKind: opts.judgeKind,
          model: opts.model,
          systemPrompt: opts.systemPrompt,
          rulesHashHex: opts.rulesHashHex,
          cache: opts.cache,
          budget: opts.budget,
        });
        if (outcome.kind === 'unjudged' && outcome.reason.startsWith('budget_exceeded')) {
          // `judgeOne` itself hit the cap (its own pre-send check, or a `Budget.record` throw it
          // caught rather than let propagate — code review on hemsida-rbfg.5 round 4): latch the
          // same flag the pool's own pre-send check sets above, so every other in-flight/later
          // worker stops sending and billing further files instead of treating this as an ordinary
          // judge failure that leaves the cap unenforced.
          budgetExceeded = true;
          opts.log(`${file.path}: ${outcome.reason}`);
        } else if (outcome.kind === 'unjudged') {
          opts.log(`${file.path}: judge failed: ${outcome.reason}`);
        }
        results.set(file.path, outcome);
      } finally {
        inflight -= estimate;
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(opts.concurrency, toJudge.length)) }, worker),
  );
  return results;
}

/** Builds one file's report row from its prepared state and judging outcome. */
function toFileResult(file: PreparedFile, outcome: FileOutcome | undefined): FileReviewResult {
  const common = {
    path: file.path,
    id: file.id,
    base_verdict: file.base?.verdict.value,
    head_verdict: file.head.verdict.value,
  };
  if (!outcome) {
    // Unreachable in practice (`judgeFiles` sets an outcome for every prepared file, hard finding
    // or not), but a missing outcome must never be reported as confirmed-indefensible: that would
    // claim a preflight decision that was never actually made. Per the "never defensible, and never
    // a confirmed decision that wasn't made" rule, this defaults to `unjudged`, same as a budget cap
    // or a judge error.
    return {
      ...common,
      decision: 'unjudged',
      decided_by: 'unjudged',
      findings: file.preflightFindings,
      error: 'internal error: no judging outcome was recorded for this file',
    };
  }
  if (outcome.kind === 'preflight') {
    return {
      ...common,
      decision: 'indefensible',
      decided_by: 'preflight',
      findings: file.preflightFindings,
    };
  }
  if (outcome.kind === 'unjudged') {
    return {
      ...common,
      decision: 'unjudged',
      decided_by: 'unjudged',
      findings: file.preflightFindings,
      error: outcome.reason,
    };
  }
  const result = outcome.result;
  return {
    ...common,
    decision: result.decision,
    decided_by: 'judge',
    findings: result.findings,
    confidence: result.confidence,
    summary_en: result.summary_en,
    ...(outcome.kind === 'judged' ? { cost_usd: outcome.costUsd } : {}),
  };
}

/**
 * Full run: `prepareReviewFiles` + PR-level checks + `judgeFiles`, assembled into a `ReviewRunReport`
 * (`./report.ts`). The report's `status` follows the same precedence every other billed tool in this
 * repo uses (`tools/lib/riksdag-incremental.ts`'s `aggregateStatus`): `incomplete` if any file could
 * not be judged for a reason other than the budget cap, else `budget_exceeded` if any file hit the
 * cap, else `complete`.
 */
export async function runReview(opts: RunReviewOptions): Promise<ReviewRunReport> {
  const log = opts.log ?? ((m: string) => console.error(m));
  const concurrency = opts.concurrency ?? 4;
  const prepared = await prepareReviewFiles(opts);
  const prFindings = [
    ...prepared.prFindings,
    ...runPrLevelChecks(
      opts.root,
      opts.baseRef,
      opts.headRef,
      prepared.changedPaths,
      prepared.terms,
      opts.term,
    ),
  ];

  const systemPrompt = buildReviewSystemPrompt(opts.rulesText);
  const rulesHashHex = rulesHash(opts.rulesText);
  const budget = createBudget(opts.maxCostUsd);
  const cache = opts.cache ?? createReviewFileCache(`${opts.root}/tools/out/data-review-cache`);

  const outcomes = await judgeFiles(prepared.promiseFiles, {
    judge: opts.judge,
    judgeKind: opts.judgeKind,
    model: opts.model,
    systemPrompt,
    rulesHashHex,
    cache,
    budget,
    concurrency,
    log,
  });

  const files = prepared.promiseFiles.map((f) => toFileResult(f, outcomes.get(f.path)));
  const indefensible = files.filter((f) => f.decision === 'indefensible').length;
  const defensible = files.filter((f) => f.decision === 'defensible').length;
  const unjudged = files.filter((f) => f.decision === 'unjudged').length;
  const anyOtherUnjudged = files.some(
    (f) => f.decision === 'unjudged' && !f.error?.startsWith('budget_exceeded'),
  );
  const anyBudgetExceeded = files.some(
    (f) => f.decision === 'unjudged' && f.error?.startsWith('budget_exceeded'),
  );
  const status = anyOtherUnjudged
    ? 'incomplete'
    : anyBudgetExceeded
      ? 'budget_exceeded'
      : 'complete';

  const summary = budget.summary();
  return {
    status,
    base_ref: opts.baseRef,
    head_sha: prepared.headSha,
    rules_hash: rulesHashHex,
    template_version: REVIEW_TEMPLATE_VERSION,
    judge_kind: opts.judgeKind,
    model: opts.model,
    files,
    pr_findings: prFindings,
    totals: {
      changed_paths: prepared.changedPaths.length,
      reviewed_promise_files: prepared.promiseFiles.length,
      defensible,
      indefensible,
      unjudged,
    },
    spend: {
      cap_usd: summary.cap_usd,
      spent_usd: summary.spent_usd,
      remaining_usd: summary.remaining_usd,
    },
  };
}

export interface ReviewCandidateOptions {
  path: string;
  id: string;
  term: string;
  /** Parsed base-branch content; a re-grounding candidate (hemsida-rbfg epic) always has one — a
   * retry is only ever attempted on a file that already exists on base. */
  base: PromiseRecord | undefined;
  /** The in-memory candidate to review, never written to disk by this function. */
  candidate: PromiseRecord;
  fetchText: PrepareOptions['fetchText'];
  judge: FileJudge;
  judgeKind: string;
  model: string;
  rulesText: string;
  cache: ReviewCache;
  /** The caller's own budget (e.g. the retry ledger, R-5 of the hemsida-rbfg epic design) — this
   * function never creates its own, so every call here is charged to whatever ledger the caller is
   * tracking. */
  budget: Budget;
  /** Verbatim passages per `dok_id` to show besides the reviewer's own (a user submission's
   * extract, `../submission/extract.ts`). */
  furtherPassages?: Readonly<Record<string, readonly string[]>>;
}

/**
 * Reviews one in-memory candidate promise file exactly as `runReview` would review it after it was
 * written to disk with `writeJsonAtomic` and committed (hemsida-rbfg.2, prerequisite for the
 * re-grounding retry loop, hemsida-rbfg.5): the same `prepareFile` (preflight + context) and
 * `judgeOne` (cache key, pre-send estimate, judge call, budget accounting) a first-pass file goes
 * through, assembled into the same `FileReviewResult` shape (`toFileResult`) a report row uses.
 * Because the context only depends on `path`/`base`/`head`/`docMeta`/`rawTextByDokId` — never on
 * where `head` came from — a candidate reviewed here and the same candidate reviewed by `runReview`
 * after being committed produce the same `ReviewContext` and therefore the same `reviewCacheKey`:
 * whichever one runs second is a cache hit.
 */
export async function reviewCandidate(opts: ReviewCandidateOptions): Promise<FileReviewResult> {
  const file = await prepareFile({
    path: opts.path,
    id: opts.id,
    term: opts.term,
    base: opts.base,
    head: opts.candidate,
    // reviewCandidate never has a base file to parse (there is no `baseText` here at all): a
    // candidate is new iff the caller has no base record, exactly `opts.base === undefined`.
    isNewFile: opts.base === undefined,
    fetchText: opts.fetchText,
    furtherPassages: opts.furtherPassages,
  });
  const systemPrompt = buildReviewSystemPrompt(opts.rulesText);
  const rulesHashHex = rulesHash(opts.rulesText);
  const outcome: FileOutcome = file.hasHardFinding
    ? { kind: 'preflight' }
    : await judgeOne(file, {
        judge: opts.judge,
        judgeKind: opts.judgeKind,
        model: opts.model,
        systemPrompt,
        rulesHashHex,
        cache: opts.cache,
        budget: opts.budget,
      });
  return toFileResult(file, outcome);
}
