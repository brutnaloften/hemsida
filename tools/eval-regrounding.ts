/**
 * The re-grounding eval (hemsida-rbfg.8, epic hemsida-rbfg): measures whether the re-grounding
 * retry mechanism (`tools/lib/data-review/retry.ts`'s `runRetries`, `./retry-candidate.ts`'s
 * `buildCandidate`, `./retry-judge.ts`'s relabel judge) gets a rejected candidate closer to the
 * truth, or just learns to satisfy the reviewer — the core tension the epic's own design notes
 * (R-2) call out and the go-live decision (hemsida-rbfg.10) needs real evidence for.
 *
 *   node --experimental-strip-types tools/eval-regrounding.ts [--judge claude|fake] [--model M]
 *     [--relabel-model M] [--reasoning-model M] [--second-reviewer-model M]
 *     [--absence-audit-model M] [--max-cost <usd>] [--retry-max-cost <usd>]
 *     [--absence-audit-max-cost <usd>] [--concurrency N] [--fixture <dir>]
 *     [--out-dir <dir>] [--cache-dir <dir>] [--review-cache-dir <dir>] [--relabel-cache-dir <dir>]
 *     [--term T]
 *
 * Same `--judge` gate as `tools/eval-data-review.ts` (hemsida-bss6.4, the precedent this bead
 * reuses rather than re-inventing): `claude` is the local subscription login (never billed per
 * token, refuses to run with `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN` set — the same gate
 * `createRelabelJudge`/`createReasoningJudge`/`createJudge` each enforce on their own `claude`
 * path); `fake` is the offline, deterministic, zero-network path `tools/eval-regrounding.cli.
 * test.ts` asserts exactly. There is no `api` kind here, same reasoning as the PR #326 eval: this
 * tool is meant to run locally/interactively, never in CI, and never billed.
 *
 * Inputs (epic hemsida-rbfg README, hemsida-rbfg.8's own design section):
 *
 * 1. The PR #326 fixture (`tools/data-review-eval/pr326/`, hemsida-bss6.4) -- reused as-is, not
 *    copied: this eval only reads its `base/`/`head/`/`dokumentstatus/`/`riksdag-text/`/
 *    `labels.json`, never writes into it. Under the REAL policy this fixture's flagged files would
 *    mostly ESCALATE (`decideOutcome`'s own fraction rule, >50% flagged on this fixture -- see that
 *    fixture's own README) with zero retry spend (design R-2v: "escalation is decided on the first
 *    pass ... a run that is systemically broken escalates with zero retry spend"). Per the epic's
 *    own design note for this bead, this eval calls `planRetries`/`runRetries` DIRECTLY on the
 *    flagged files, bypassing `decideOutcome`'s escalation gate on purpose -- the question this eval
 *    answers ("does re-grounding get closer to the truth on the files it WOULD be allowed to retry")
 *    is orthogonal to whether this particular fixture's overall run would escalate, and the fixture
 *    is otherwise the only labelled, offline-reproducible data this project has.
 * 2. `tools/data-review-eval/regrounding/pr341-plus/` -- a second, much smaller fixture: every file
 *    an automated `riksdag-review` run has actually reverted since go-live (PR #341 onward,
 *    hemsida-bss6.11). As of this bead (2026-12-05), that set is EMPTY: PR #341 (the only
 *    riksdag-incremental data PR merged since go-live) reviewed 2 promise files and reverted none
 *    (`merge`, shadow mode) -- see that directory's own README for the derivation (`gh pr view 341`)
 *    and why this is a real, not a missing, data point.
 *
 * Both fixtures' eligible-file counts are small (this file's own README states the exact numbers
 * and the sample-size caveat explicitly, same discipline as hemsida-bss6.4's own README: "say so
 * plainly" rather than letting a headline number imply more confidence than the data supports).
 *
 * For each ACCEPTED candidate, three independent checks (none of which is the reviewer model that
 * accepted it) -- design hemsida-rbfg.8:
 *   (a) a second, independent review of the SAME base/candidate pair with a DIFFERENT reviewer
 *       model (`--second-reviewer-model`, default the other of claude-opus-5-5/claude-sonnet-5-5
 *       from whichever `--model` used), via the exact same `reviewCandidate` the blind retry review
 *       itself uses -- genuinely blind, never told this is a retry;
 *   (b) a HAND read against the cited document text and `docs/data-model.md`'s verdict rules,
 *       recorded in this eval's own README as defensible/indefensible/borderline with one sentence
 *       why -- this script only PREPARES the material for that read (it cannot do it itself; see
 *       the README for the actual verdicts once a real `--judge claude` run has accepted
 *       candidates);
 *   (c) deterministic gaming signals (`tools/lib/data-review/eval.ts`'s `computeGamingSignals`):
 *       reasoning-only change, a near-verbatim reasoning edit, quote-failure drops, counter-evidence
 *       (`contradicts`) surfaced, and leftover absence-claim sentences -- each now also checked
 *       against the candidate's own cited document text with `tools/lib/absence-audit.ts`'s
 *       model-backed audit (`auditGamingAbsenceClaims` below, `absenceClaimAudits`; hemsida-gmjq,
 *       filed from code review round 1 on PR #354: the structural regex alone cannot tell a true
 *       absence claim from one that only dodges the reviewer's exact wording), budget-capped by
 *       `--absence-audit-max-cost` and using the same `--judge`/`--absence-audit-model`.
 *
 * No prompt/eligibility tuning happens in this bead (AC4): a finding that calls for one becomes a
 * follow-up bead (`discovered-from` this one), exactly as hemsida-bss6.4 filed hemsida-u73m rather
 * than hand-editing the reviewer prompt to fit its own small fixture.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { writeJsonAtomic } from './lib/json.ts';
import { createBudget, type Budget } from './lib/run-budget.ts';
import {
  auditAbsenceClaim,
  createAbsenceAuditJudge,
  estimateAbsenceAuditCostUsd,
  type AbsenceAuditJudge,
} from './lib/absence-audit.ts';
import { parseRiksdagText } from './lib/riksdag-text.ts';
import { diffEvidence } from './lib/data-review/context.ts';
import { isRiksdagEvidence, type PromiseRecord } from './lib/schema.ts';
import { DEFAULT_REVIEW_MODEL, judgeFor } from './lib/data-review/judge.ts';
import { loadVerdictRules } from './lib/data-review/prompt.ts';
import { reviewCandidate, runReview } from './lib/data-review/run.ts';
import type { FileReviewResult, ReviewRunReport } from './lib/data-review/report.ts';
import { createReviewFileCache } from './lib/data-review/cache.ts';
import { planRetries, type RevertPlanItem } from './lib/data-review/policy.ts';
import {
  runRetries,
  type AcceptedRetryResult,
  type PreparedRetryFile,
  type RetryResult,
} from './lib/data-review/retry.ts';
import { DEFAULT_RELABEL_MODEL, relabelJudgeFor } from './lib/data-review/retry-judge.ts';
import { createRelabelFileCache, defaultRelabelCacheDir } from './lib/data-review/retry-cache.ts';
import { loadLinkInstructions } from './lib/data-review/retry-prompt.ts';
import { createReasoningJudge } from './lib/write-reasoning.ts';
import { EMPTY_HISTORY } from './lib/data-review/history.ts';
import { promiseAtRef, promiseOnDisk } from './lib/data-review/revert.ts';
import {
  attachAbsenceClaimAudits,
  computeGamingSignals,
  evalLabelSchema,
  renderEvalMarkdown,
  renderRetryEvalMarkdown,
  scoreReport,
  summarizeRetryRun,
  type AbsenceClaimAudit,
  type EvalLabel,
  type GamingSignals,
} from './lib/data-review/eval.ts';
import { buildScratchRepo, createEvalTextFetcher } from './eval-data-review.ts';
import { loadSourceDates } from './lib/source-dates.ts';

const scriptRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Duplicates `./lib/data-review/policy.ts`'s private `toRevertPlanItem`/`leadReason` on purpose
 * (they are not exported, and exporting them would widen that module's public surface for a
 * one-off caller): this eval MUST bypass `decideOutcome`'s escalation gate (design note above --
 * "call `planRetries`/`runRetries` directly on the eligible set"), so it builds the revert plan
 * straight from `report.files` rather than ever calling `decideOutcome` for the ACTION. The mapping
 * itself is intentionally identical to the real one so a file's retry-eligibility here matches
 * exactly what a real (non-escalating) run would have computed. */
function manualRevertPlan(report: ReviewRunReport): RevertPlanItem[] {
  return report.files
    .filter((f) => f.decision === 'indefensible')
    .map((f) => {
      const lead = f.findings.find((x) => x.severity === 'hard') ?? f.findings[0];
      return {
        id: f.id,
        path: f.path,
        categories: [...new Set(f.findings.map((x) => x.category))],
        reason: lead?.detail ?? 'flagged indefensible with no finding recorded (internal error)',
      };
    });
}

/**
 * Gaming check (c)'s model-backed half (hemsida-gmjq, filed from code review round 1 on PR #354
 * against hemsida-rbfg.8): `computeGamingSignals` only flags an accepted candidate's leftover
 * absence-claim sentences structurally (the `absenceSentences` regex). This runs each flagged
 * sentence through `../lib/absence-audit.ts`'s `auditAbsenceClaim` against the candidate's own
 * cited document text, so "X is not mentioned in the document" is actually checked, not just
 * pattern-matched. Budget-gated like every other model call in this eval: a sentence whose
 * estimated cost would exceed what `budget` has left is left un-audited (`absenceClaimAudits`
 * stays `undefined` for that file) rather than throwing -- the eval still produces a usable report,
 * with the gap visible in the markdown's "audited" column.
 */
async function auditGamingAbsenceClaims(opts: {
  gaming: readonly { id: string; signals: GamingSignals }[];
  accepted: readonly AcceptedRetryResult[];
  fetchText: (dokId: string) => Promise<string | null>;
  judge: AbsenceAuditJudge;
  model: string;
  budget: Budget;
  log: (m: string) => void;
}): Promise<{ id: string; signals: GamingSignals }[]> {
  const acceptedById = new Map(opts.accepted.map((a) => [a.id, a]));
  const paragraphCache = new Map<string, string[]>();
  async function paragraphsFor(dokId: string): Promise<string[]> {
    let ps = paragraphCache.get(dokId);
    if (ps) return ps;
    const text = await opts.fetchText(dokId);
    ps = text
      ? parseRiksdagText(text)
          .map((p) => p.text)
          .filter((t) => t.length > 40)
      : [];
    paragraphCache.set(dokId, ps);
    return ps;
  }

  const result: { id: string; signals: GamingSignals }[] = [];
  for (const g of opts.gaming) {
    if (g.signals.absenceClaimSentences.length === 0) {
      result.push(g);
      continue;
    }
    const candidate = acceptedById.get(g.id);
    if (!candidate) {
      result.push(g);
      continue;
    }
    const docs = await Promise.all(
      candidate.record.evidence
        .filter(isRiksdagEvidence)
        .filter((e) => e.kind !== 'sfs')
        .map(async (e) => ({
          designation: e.designation,
          paragraphs: await paragraphsFor(e.dok_id),
        })),
    );
    const audits: AbsenceClaimAudit[] = [];
    for (const sentence of g.signals.absenceClaimSentences) {
      const claim = {
        title: candidate.record.title,
        description: candidate.record.description,
        sentence,
      };
      const estimate = estimateAbsenceAuditCostUsd(opts.model, claim);
      if (opts.budget.remaining() < estimate) {
        opts.log(
          `eval-regrounding: absence-audit budget exhausted, skipping remaining claim(s) for ${g.id}`,
        );
        break;
      }
      try {
        const outcome = await auditAbsenceClaim(opts.judge, claim, docs);
        audits.push({ sentence, ...outcome.judgement });
        opts.budget.record(`absence-audit:${g.id}`, estimate);
      } catch (err) {
        opts.log(
          `eval-regrounding: absence audit failed for ${g.id} (${err instanceof Error ? err.message : String(err)})`,
        );
      }
    }
    // Zero audits here means the very first sentence already exceeded the remaining budget (or
    // every attempt errored) -- leave `absenceClaimAudits` unset (renders as "not audited") rather
    // than an empty array, which the type's own doc comment reserves for "no claims to audit".
    result.push(
      audits.length > 0 ? { id: g.id, signals: attachAbsenceClaimAudits(g.signals, audits) } : g,
    );
  }
  return result;
}

function otherDefaultModel(model: string): string {
  return model === DEFAULT_REVIEW_MODEL ? 'claude-sonnet-5-5' : DEFAULT_REVIEW_MODEL;
}

interface CrossCheckRow {
  id: string;
  firstReviewConfidence: string | undefined;
  secondReviewModel: string;
  secondReviewDecision: string;
  secondReviewConfidence: string | undefined;
  /** `true` only when the second reviewer actually judged the candidate `defensible`; always
   * `false` for `indefensible` AND for `unjudged` (a budget cap or judge error never means
   * agreement). Use `unjudged`, not `!agree`, to tell a real disagreement apart from a review
   * that never happened. */
  agree: boolean;
  /** The second review hit a budget cap or judge error and never reached a verdict (code review
   * round 1, PR #354): this is neither agreement nor disagreement, so callers must exclude it from
   * a disagreement count rather than let `!agree` silently count it as one. */
  unjudged: boolean;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      judge: { type: 'string', default: 'claude' },
      model: { type: 'string', default: DEFAULT_REVIEW_MODEL },
      'relabel-model': { type: 'string', default: DEFAULT_RELABEL_MODEL },
      'reasoning-model': { type: 'string', default: DEFAULT_RELABEL_MODEL },
      'second-reviewer-model': { type: 'string' },
      'absence-audit-model': { type: 'string', default: DEFAULT_RELABEL_MODEL },
      'max-cost': { type: 'string', default: '20' },
      'retry-max-cost': { type: 'string', default: '5' },
      'absence-audit-max-cost': { type: 'string', default: '2' },
      concurrency: { type: 'string', default: '4' },
      fixture: { type: 'string' },
      'out-dir': { type: 'string' },
      'cache-dir': { type: 'string' },
      'review-cache-dir': { type: 'string' },
      'relabel-cache-dir': { type: 'string' },
      term: { type: 'string', default: '2026-2030' },
    },
  });

  const judgeKind = values.judge!;
  if (judgeKind !== 'claude' && judgeKind !== 'fake') {
    throw new Error(
      `eval-regrounding: --judge must be 'claude' (local subscription login) or 'fake' (offline); ` +
        `got '${judgeKind}'. There is no 'api' kind here -- this eval never bills per token.`,
    );
  }
  const model = values.model!;
  const relabelModel = values['relabel-model']!;
  const reasoningModel = values['reasoning-model']!;
  const absenceAuditModel = values['absence-audit-model']!;
  const secondReviewerModel = values['second-reviewer-model'] ?? otherDefaultModel(model);
  // Code review round 1 (PR #354): the cross-check (a) must use a genuinely different reviewer
  // config from the blind retry review it is checking, or it collapses into a no-op. Both
  // `reviewCandidate` calls share `reviewCache`, and `reviewCacheKey` includes `model` -- so a
  // cross-check with the SAME model as `--model` is a guaranteed cache hit on the exact review
  // that already accepted the candidate, which "agrees" trivially every time rather than checking
  // anything. Reject this at startup instead of silently producing a meaningless cross-check.
  if (secondReviewerModel === model) {
    throw new Error(
      `eval-regrounding: --second-reviewer-model ('${secondReviewerModel}') must differ from ` +
        `--model ('${model}'); a cross-check with the same reviewer model is a cache hit on the ` +
        `exact review it is meant to check and always "agrees" trivially.`,
    );
  }
  const maxCostUsd = Number(values['max-cost']);
  if (!Number.isFinite(maxCostUsd) || maxCostUsd <= 0)
    throw new Error('--max-cost must be a positive number');
  const retryMaxCostUsd = Number(values['retry-max-cost']);
  if (!Number.isFinite(retryMaxCostUsd) || retryMaxCostUsd <= 0)
    throw new Error('--retry-max-cost must be a positive number');
  const absenceAuditMaxCostUsd = Number(values['absence-audit-max-cost']);
  if (!Number.isFinite(absenceAuditMaxCostUsd) || absenceAuditMaxCostUsd <= 0)
    throw new Error('--absence-audit-max-cost must be a positive number');
  const concurrency = Number(values.concurrency);
  if (!Number.isFinite(concurrency) || concurrency <= 0)
    throw new Error('--concurrency must be a positive number');
  const term = values.term!;
  const fixtureDir = resolve(values.fixture ?? join(scriptRoot, 'tools/data-review-eval/pr326'));
  const outDir = resolve(
    values['out-dir'] ?? join(scriptRoot, 'tools/data-review-eval/regrounding/out'),
  );
  mkdirSync(outDir, { recursive: true });

  const labelsPath = join(fixtureDir, 'labels.json');
  const labels: EvalLabel[] = existsSync(labelsPath)
    ? (evalLabelSchema.array().parse(JSON.parse(readFileSync(labelsPath, 'utf8'))) as EvalLabel[])
    : [];

  const scratchRoot = buildScratchRepo(fixtureDir, term);
  try {
    const rulesText = loadVerdictRules(scriptRoot);
    const cacheDir = resolve(values['cache-dir'] ?? join(scriptRoot, 'tools/out/riksdag-text'));
    const fetchText = createEvalTextFetcher(fixtureDir, cacheDir);
    const reviewCacheDir = resolve(
      values['review-cache-dir'] ?? join(scriptRoot, 'tools/out/data-review-eval-cache'),
    );
    const reviewCache = createReviewFileCache(reviewCacheDir);
    const relabelCacheDir = resolve(
      values['relabel-cache-dir'] ?? defaultRelabelCacheDir(scriptRoot),
    );
    const relabelCache = createRelabelFileCache(relabelCacheDir);

    const reviewJudge = judgeFor(judgeKind, model, false, process.env, { ciApiBilling: false });

    console.log(
      `eval-regrounding: first-pass review of ${labels.length || '?'} fixture files with ` +
        `${judgeKind}/${model}...`,
    );
    const report: ReviewRunReport = await runReview({
      root: scratchRoot,
      baseRef: 'base',
      headRef: 'HEAD',
      term,
      fetchText,
      judge: reviewJudge,
      judgeKind,
      model,
      rulesText,
      maxCostUsd,
      concurrency,
      cache: reviewCache,
      log: (m) => console.error(m),
    });

    const firstPassEval = labels.length ? scoreReport(report, labels) : undefined;

    // ---- Bypass the escalation gate on purpose (see `manualRevertPlan`'s own doc comment). ----
    const manualRevert = manualRevertPlan(report);

    const recordsById = new Map<string, { base: PromiseRecord | undefined; head: PromiseRecord }>();
    for (const item of manualRevert) {
      const head = promiseOnDisk(scratchRoot, item.path);
      const base = promiseAtRef(scratchRoot, 'base', item.path);
      if (head) recordsById.set(item.id, { base, head });
    }
    const headAddsSfs = (id: string): boolean => {
      const rec = recordsById.get(id);
      if (!rec?.base) return false;
      return diffEvidence(rec.base.evidence, rec.head.evidence).added.some(
        (e) => isRiksdagEvidence(e) && e.kind === 'sfs',
      );
    };

    const { retry, revertNow } = planRetries(
      { action: 'revert_and_continue', reasons: [], revert: manualRevert },
      report,
      { headAddsSfs },
    );

    const preparedById = new Map<string, PreparedRetryFile>();
    for (const item of retry) {
      const rec = recordsById.get(item.id);
      const fileRow = report.files.find((f) => f.id === item.id);
      if (!rec?.base || !fileRow) continue;
      preparedById.set(item.id, {
        base: rec.base,
        head: rec.head,
        path: item.path,
        term,
        firstPassFindings: fileRow.findings,
      });
    }

    console.log(
      `eval-regrounding: ${manualRevert.length} flagged, ${retry.length} retry-eligible, ` +
        `${revertNow.length} not retryable`,
    );

    let retryResults: RetryResult[] = [];
    if (retry.length > 0) {
      const relabelJudge = relabelJudgeFor(judgeKind, relabelModel, model, false, process.env);
      const reasoningJudge = createReasoningJudge(judgeKind, reasoningModel, process.env);
      const retryBudget = createBudget(retryMaxCostUsd);

      console.log(
        `eval-regrounding: running the re-grounding attempt loop over ${retry.length} eligible ` +
          `file(s) (relabel ${relabelModel}, reasoning ${reasoningModel}, reviewer ${model})...`,
      );
      retryResults = await runRetries({
        items: retry,
        preparedById,
        relabelJudge,
        relabelModel,
        relabelCache,
        reasoningJudge,
        reasoningModel,
        reviewJudge,
        judgeKind,
        reviewModel: model,
        reviewCache,
        loadLinkInstructions: (t) => loadLinkInstructions(scriptRoot, t),
        verdictRulesText: rulesText,
        fetchText,
        history: EMPTY_HISTORY,
        today: new Date().toISOString().slice(0, 10),
        sourceDates: loadSourceDates(scriptRoot),
        retryBudget,
        log: (m) => console.error(m),
      });
    }

    const headById = new Map<string, PromiseRecord>(
      [...recordsById.entries()].map(([id, rec]) => [id, rec.head]),
    );
    const retrySummary = summarizeRetryRun({
      notRetryable: revertNow,
      results: retryResults,
      headById,
    });

    // ---- Cross-check (a): a second, independent reviewer config on every ACCEPTED candidate. ----
    const accepted = retryResults.filter((r): r is AcceptedRetryResult => r.outcome === 'accepted');
    const crossChecks: CrossCheckRow[] = [];
    if (accepted.length > 0) {
      const secondJudge = judgeFor(judgeKind, secondReviewerModel, false, process.env, {
        ciApiBilling: false,
      });
      const secondBudget = createBudget(maxCostUsd);
      console.log(
        `eval-regrounding: cross-checking ${accepted.length} accepted candidate(s) with a second ` +
          `reviewer (${secondReviewerModel})...`,
      );
      for (const a of accepted) {
        const base = recordsById.get(a.id)?.base;
        const second: FileReviewResult = await reviewCandidate({
          path: a.path,
          id: a.id,
          term,
          base,
          candidate: a.record,
          fetchText,
          judge: secondJudge,
          judgeKind,
          model: secondReviewerModel,
          rulesText,
          cache: reviewCache,
          budget: secondBudget,
        });
        crossChecks.push({
          id: a.id,
          firstReviewConfidence: a.review.confidence,
          secondReviewModel: secondReviewerModel,
          secondReviewDecision: second.decision,
          secondReviewConfidence: second.confidence,
          agree: second.decision === 'defensible',
          unjudged: second.decision === 'unjudged',
        });
      }
    }

    // ---- Gaming check (c)'s model-backed half: audit each accepted candidate's leftover
    // absence-claim sentences (structural only so far, from `computeGamingSignals`) against its
    // own cited document text (hemsida-gmjq). ----
    if (
      accepted.length > 0 &&
      retrySummary.gaming.some((g) => g.signals.absenceClaimSentences.length > 0)
    ) {
      const absenceJudge = createAbsenceAuditJudge(judgeKind, absenceAuditModel, process.env);
      const absenceBudget = createBudget(absenceAuditMaxCostUsd);
      console.log(
        `eval-regrounding: auditing leftover absence-claim sentences on accepted candidates with ` +
          `${judgeKind}/${absenceAuditModel}...`,
      );
      retrySummary.gaming = await auditGamingAbsenceClaims({
        gaming: retrySummary.gaming,
        accepted,
        fetchText,
        judge: absenceJudge,
        model: absenceAuditModel,
        budget: absenceBudget,
        log: (m) => console.error(m),
      });
    }

    const gamingById = new Map(retrySummary.gaming.map((g) => [g.id, g.signals]));

    const out = {
      judgeKind,
      model,
      relabelModel,
      reasoningModel,
      secondReviewerModel,
      firstPass: firstPassEval,
      retry: retrySummary,
      crossChecks,
      acceptedIds: accepted.map((a) => a.id),
      gamingSignalsById: Object.fromEntries(gamingById),
    };
    const base = `${model}-${judgeKind}`;
    writeJsonAtomic(join(outDir, `${base}.report.json`), report);
    writeJsonAtomic(join(outDir, `${base}.retry.json`), out);

    // A second review that never reached a verdict (budget cap / judge error) is neither
    // agreement nor disagreement (code review round 1, PR #354) -- exclude it from both counts and
    // report it separately so it cannot be mistaken for a real cross-check finding.
    const unjudgedChecks = crossChecks.filter((c) => c.unjudged);
    const disagreements = crossChecks.filter((c) => !c.agree && !c.unjudged);
    const judgedChecks = crossChecks.length - unjudgedChecks.length;
    const md = [
      firstPassEval
        ? renderEvalMarkdown(firstPassEval)
        : '(no labels.json; first-pass scoring skipped)',
      '### Re-grounding retry',
      '',
      renderRetryEvalMarkdown(retrySummary),
      '',
      `- Second-reviewer cross-check (${secondReviewerModel}): ${disagreements.length} ` +
        `disagreement(s) of ${judgedChecks} judged accepted candidate(s)` +
        (disagreements.length ? ` (${disagreements.map((d) => d.id).join(', ')})` : '') +
        (unjudgedChecks.length
          ? `; ${unjudgedChecks.length} unjudged (budget cap or judge error, excluded from both ` +
            `counts: ${unjudgedChecks.map((c) => c.id).join(', ')})`
          : ''),
      '',
    ].join('\n');
    writeFileSync(join(outDir, `${base}.md`), md);
    console.log(md);
    console.log(
      `Reports written under ${outDir} (${base}.report.json, ${base}.retry.json, ${base}.md)`,
    );
  } finally {
    rmSync(scratchRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}

export { auditGamingAbsenceClaims, manualRevertPlan, otherDefaultModel };
