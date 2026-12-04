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
import { isBetDecided, propsHandledBy } from '../decided-by.ts';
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

/** Every path the base/head diff touched, `git diff --name-only <base>...<head>` (the standard
 * three-dot "what did head add on top of base's merge base" diff a PR review wants, not a plain
 * two-dot diff of two arbitrary points). */
export function diffPaths(root: string, baseRef: string, headRef: string): string[] {
  return parseNameList(gitAt(root, 'diff', '--name-only', `${baseRef}...${headRef}`));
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
 * filled with harmless placeholders: nothing downstream (`./checks.ts`, `./context.ts`) reads them.
 */
export function docStatusFromXml(xml: string): DocMeta[string] {
  const decided = isBetDecided(xml);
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
    activities: [],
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
  /** `runPreflight`'s own findings plus (design) a hard finding when `base` is absent: the pipeline
   * never creates a new promise file, so one appearing in this diff is always indefensible. */
  preflightFindings: Finding[];
  hasHardFinding: boolean;
  context: ReviewContext;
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
 * would be reviewed and which already have a hard preflight finding", so a dry run's file list and
 * preflight decisions can never drift from what a real run actually judges. Its COST ESTIMATE can
 * still differ from the real spend: `prepareReviewFiles` never consults the on-disk review cache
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
    const extraFindings: Finding[] = [];
    if (baseText === undefined) {
      extraFindings.push({
        category: 'other_rule_violation',
        severity: 'hard',
        detail: `${path} is a NEW promise file; this pipeline only ever edits existing promise files`,
      });
    } else {
      // An unparseable/invalid base is treated the same as "no base" for the diff below (never
      // thrown): it is not itself this bead's concern (the base ref's own content is never
      // something this run wrote), but a malformed head must still surface as a finding above.
      try {
        const baseParsed = promiseSchema.safeParse(JSON.parse(baseText));
        if (baseParsed.success) base = baseParsed.data;
      } catch {
        // Base does not parse as JSON at all: fall through with `base` left undefined.
      }
    }

    const newDocs = diffEvidence(base?.evidence, head.evidence).added.filter(isRiksdagEvidence);
    const docMeta: Record<string, DocMeta[string]> = {};
    const rawTextByDokId: Record<string, string> = {};
    for (const doc of newDocs) {
      const text = await opts.fetchText(doc.dok_id);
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
    });
    promiseFiles.push({
      path,
      id,
      term,
      base,
      head,
      preflightFindings,
      hasHardFinding: preflightFindings.some((f) => f.severity === 'hard'),
      context,
    });
  }

  return { headSha, changedPaths, promiseFiles, prFindings, terms };
}

/**
 * The PR-level checks (hemsida-bss6.1's `runPrChecks`): every changed path must be a promise file,
 * `freshness.json` or `reasoning-pending.json` (`assertStagingGuard`'s own allow-list) — this is what
 * flags a non-allow-listed path, AND checks `freshness.json`/`reasoning-pending.json`'s own content
 * when either changed. `term` is the single term inferred/given for this run; when more than one term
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
  const term = explicitTerm ?? terms[0];
  if (term === undefined) {
    // No promise file changed and no explicit --term: still run the staging-guard/other-path check,
    // just with no freshness/reasoning-pending content to validate.
    return runPrChecks({ changedPaths, term: '' });
  }
  const freshnessPath = 'src/data/freshness.json';
  const pendingPath = `src/data/${term}/reasoning-pending.json`;
  const input: PrCheckInput = {
    changedPaths,
    term,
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

type FileOutcome =
  | { kind: 'preflight' }
  | { kind: 'cached'; result: FileJudgeResult }
  | { kind: 'judged'; result: FileJudgeResult; costUsd: number }
  | { kind: 'unjudged'; reason: string };

/**
 * Judges every prepared file not already made indefensible by a hard preflight finding (design: "a
 * file whose preflight already has a hard finding is indefensible regardless; saves money"), under
 * one shared budget, with up to `concurrency` judge calls in flight at once. Pre-send budget check
 * via `estimateReviewCostUsd`; a request that still comes back over-cost (or errors) is still
 * charged via `budget.record` when a cost is known, same as every other billed tool in this repo.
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
        const result = await opts.judge.judge({
          instructions: opts.systemPrompt,
          context: file.context,
        });
        opts.cache.put(key, toCacheEntry(result));
        const costUsd = result.cost_usd ?? estimate;
        opts.budget.record(`review:${file.path}`, costUsd, estimate);
        results.set(file.path, { kind: 'judged', result, costUsd });
      } catch (err) {
        const costUsd = err instanceof FileJudgementError ? err.cost_usd : undefined;
        if (costUsd !== undefined) opts.budget.record(`review:${file.path}`, costUsd, estimate);
        const message = err instanceof Error ? err.message : String(err);
        opts.log(`${file.path}: judge failed: ${message}`);
        results.set(file.path, { kind: 'unjudged', reason: message });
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
    (f) => f.decision === 'unjudged' && f.error !== 'budget_exceeded',
  );
  const anyBudgetExceeded = files.some(
    (f) => f.decision === 'unjudged' && f.error === 'budget_exceeded',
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
