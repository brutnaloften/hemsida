/**
 * The per-file re-grounding attempt loop (epic hemsida-rbfg, design R-2/R-4/R-5): for each
 * retry-eligible flagged file (`./policy.ts`'s `planRetries`), relabel (`./retry-judge.ts`) ->
 * candidate (`./retry-candidate.ts`) -> blind full review (`./run.ts`'s `reviewCandidate`) ->
 * accept at the stricter bar or try again, up to `maxRetries` extra attempts, under a separate
 * retry budget (`../run-budget.ts`'s `Budget`). Pure of git: this module only ever returns
 * `RetryResult[]`; writing the accepted candidates to disk and reverting everything else is
 * `hemsida-rbfg.6`'s job (the commit step).
 *
 * Blindness (design R-2iii) is structural, not a convention this module has to uphold by
 * discipline: `reviewCandidate` (`./run.ts`) builds the SAME `ReviewContext` a first-pass file
 * gets, from `path`/`base`/`candidate`/`docMeta`/`rawTextByDokId` alone — nothing about an
 * objection, a retry, or an attempt number is in any of those inputs, so none of it can reach the
 * reviewer's system prompt or user message. This module never passes the retry's own `objections`
 * (or anything else retry-specific) to `reviewCandidate`; it only ever hands it `base` and the
 * freshly built `candidate` record.
 */
import { isRiksdagEvidence, type Evidence, type PromiseRecord } from '../schema.ts';
import type { Budget } from '../run-budget.ts';
import {
  reasoningInstructions,
  buildReasoningPrompt,
  estimateReasoningCostUsd,
  type ReasoningItem,
  type ReasoningJudge,
} from '../write-reasoning.ts';
import { diffEvidence, type ReviewContext, type ReviewDocument } from './context.ts';
import { buildReviewSystemPrompt, rulesHash } from './prompt.ts';
import { estimateReviewCostUsd, type FileJudge, type ReviewConfidence } from './judge.ts';
import type { ReviewCache } from './cache.ts';
import type { RelabelCache } from './retry-cache.ts';
import { fromRelabelCacheEntry, toRelabelCacheEntry } from './retry-cache.ts';
import {
  estimateRelabelCostUsd,
  relabelCacheKey,
  RelabelJudgementError,
  verifyAndClamp,
  type RelabelJudge,
} from './retry-judge.ts';
import { buildRelabelSystemPrompt } from './retry-prompt.ts';
import { buildCandidate, type DroppedCandidateDocument } from './retry-candidate.ts';
import { prepareFile, reviewCandidate, type PrepareOptions } from './run.ts';
import type { FileReviewResult } from './report.ts';
import type { VerdictHistoryFile } from './history.ts';
import type { RevertPlanItem } from './policy.ts';
import type { Finding, RelabelCandidate, RelabelInput, RelabelObjection } from './types.ts';

/** Default bound on extra attempts after the first pass (design R-4: "Andreas suggested ~2 extra
 * tries"). Attempt 1 always runs when a file is eligible at all; attempts beyond this many stop
 * the loop and revert. */
export const DEFAULT_MAX_RETRIES = 2;

/** Default acceptance bar for a retried candidate (design R-2iv): stricter than a first pass,
 * which accepts `medium`. */
export const DEFAULT_ACCEPT_CONFIDENCE: ReviewConfidence = 'high';

/** Default minimum confidence `verifyAndClamp` keeps a relabelled document at (same floor the
 * original link-config thresholds use). */
export const DEFAULT_MIN_CONFIDENCE: ReviewConfidence = 'medium';

const CONFIDENCE_RANK: Record<ReviewConfidence, number> = { low: 0, medium: 1, high: 2 };

/** What the attempt loop needs about one eligible file, beyond `RevertPlanItem` (design R-4: the
 * caller already has `base`/`head`/the first pass's own hard findings before it ever calls
 * `runRetries` — this module never re-derives them from git). */
export interface PreparedRetryFile {
  base: PromiseRecord;
  head: PromiseRecord;
  path: string;
  term: string;
  /** First pass's `hard` findings for this file (`./report.ts`'s `FileReviewResult.findings`,
   * already filtered to `severity === 'hard'` by the caller, or not — this module filters again
   * defensively so a caller that forgets never silently treats a `minor` finding as an objection). */
  firstPassFindings: readonly Finding[];
}

export interface AcceptedRetryResult {
  id: string;
  path: string;
  outcome: 'accepted';
  /** 1-based attempt that was accepted. */
  attempt: number;
  record: PromiseRecord;
  review: FileReviewResult;
  dropped: DroppedCandidateDocument[];
  original_findings: readonly Finding[];
  spend_usd: number;
}

export interface RevertedRetryResult {
  id: string;
  path: string;
  outcome: 'reverted';
  /** How many attempts actually ran (0 when the retry budget was exhausted before attempt 1, or
   * this file had no prepared base/head). */
  attempts: number;
  reason: string;
  original_findings: readonly Finding[];
  spend_usd: number;
  /** The last blind review this file got, when at least one attempt reached that step. */
  last_review?: FileReviewResult;
}

export type RetryResult = AcceptedRetryResult | RevertedRetryResult;

export interface RunRetriesOptions {
  items: readonly RevertPlanItem[];
  preparedById: ReadonlyMap<string, PreparedRetryFile>;

  relabelJudge: RelabelJudge;
  relabelModel: string;
  /** Content-addressed cache for the relabel call (design R-9); optional so a caller/test that
   * does not care about caching can omit it (every call is then a fresh one). */
  relabelCache?: RelabelCache;

  reasoningJudge: ReasoningJudge;
  reasoningModel: string;

  /** Reviewer deps for `./run.ts`'s `reviewCandidate` — the exact same system a first-pass file
   * was judged by (design R-2iii/vi). */
  reviewJudge: FileJudge;
  judgeKind: string;
  reviewModel: string;
  reviewCache: ReviewCache;

  /** The term's own link-config `instructions` (label/stage definitions), injected rather than
   * read from disk here so this module (and its tests) never touch the filesystem directly
   * (`./retry-prompt.ts`'s `loadLinkInstructions` is the real caller's implementation). */
  loadLinkInstructions: (term: string) => string;
  /** `./prompt.ts`'s `loadVerdictRules` output — the same rules text the first pass's reviewer
   * read, shared by both the relabel system prompt and the blind reviewer's own. */
  verdictRulesText: string;

  fetchText: PrepareOptions['fetchText'];
  history: VerdictHistoryFile;
  today: string;

  /** The separate retry ledger (design R-5); never the first pass's own `REVIEW_MAX_COST_USD`
   * budget. */
  retryBudget: Budget;
  maxRetries?: number;
  acceptConfidence?: ReviewConfidence;
  minConfidence?: ReviewConfidence;

  log?: (message: string) => void;
}

function objectionFrom(f: Finding): RelabelObjection {
  return { category: f.category, detail: f.detail, designation: f.designation };
}

/** The one line a failed-after-last-attempt revert uses: the last review's lead `hard` finding,
 * falling back to its first finding of any severity (mirrors `./report.ts`'s `leadFinding` /
 * `./policy.ts`'s `leadReason`, so every revert reason in this pipeline is chosen the same way). */
function leadReviewReason(review: FileReviewResult): string {
  const lead = review.findings.find((f) => f.severity === 'hard') ?? review.findings[0];
  return lead?.detail ?? `indefensible with no finding recorded (internal error): ${review.path}`;
}

/** Renders one `ReviewDocument` (tier-1 extract + full-text passages) into the text a relabel
 * candidate is shown (design R-1: "the producer must see no less than the reviewer did") — the
 * same two sections `./context.ts`'s `renderReviewContext` renders per document, extracted here so
 * a single document can be rendered standalone for the relabel's own per-document view. */
function documentTextFor(doc: ReviewDocument): string {
  const passagesText = doc.passages.length
    ? doc.passages.map((p) => `- ${p.text}`).join('\n')
    : "(no full-text passage matched the reasoning's claim stems)";
  return [
    `Tier-1 extract:\n${doc.tier1Text}`,
    `Full-text passages near the reasoning's claims:\n${passagesText}`,
  ].join('\n\n');
}

/** The relabel candidate set (design R-2i): every Riksdag document head ADDED over base at
 * `full`/`partial` relevance — never `contradicts` (its own outcome, fed back into
 * `buildCandidate` separately) and never a document this retry invented. */
function candidatesFor(
  base: PromiseRecord,
  head: PromiseRecord,
  headDocuments: readonly ReviewDocument[],
): RelabelCandidate[] {
  const added = diffEvidence(base.evidence, head.evidence).added.filter(isRiksdagEvidence);
  const byDokId = new Map(headDocuments.map((d) => [d.dok_id, d]));
  return added
    .filter((e) => e.relevance !== 'contradicts')
    .map((e) => ({
      dok_id: e.dok_id,
      designation: e.designation,
      kind: e.kind,
      title: e.title,
      date: e.date,
      headRelevance: e.relevance === 'full' ? 'full' : 'partial',
      documentText: (() => {
        const doc = byDokId.get(e.dok_id);
        return doc ? documentTextFor(doc) : '';
      })(),
    }));
}

/** Upper-bound `ReasoningItem[]` for the PRE-SEND cost estimate only (design R-5): built from
 * head's own full evidence, a superset of whatever the eventual candidate's own evidence turns
 * out to be (design R-2i: the candidate's evidence is always a subset of head's), so the estimate
 * this produces is always at least as large as the real reasoning call. Deliberately NOT
 * `./retry-candidate.ts`'s own (private) `reasoningItemsFor` — this never needs to match the real
 * call exactly, only to never underestimate it. */
function reasoningItemsEstimate(evidence: readonly Evidence[]): ReasoningItem[] {
  return evidence.filter(isRiksdagEvidence).map((e) => ({
    kind: e.kind,
    date: e.date,
    title: e.title,
    relevance: e.relevance,
    note: e.note ?? '',
  }));
}

/** Raw document text for every Riksdag evidence dok_id on `base` or `head` (design R-1:
 * `buildCandidate`'s own `textByDokId`, used for `decidedBy`/`decidedBets` resolution and the
 * short document snippet fed to `applyLinksIncremental`'s document store — NOT the same text as
 * `documentTextFor`'s tier-1-plus-passages view a relabel candidate is shown). A missing fetch is
 * left out, never thrown (same "unknown, not absent" convention `./run.ts`'s `prepareFile` uses). */
async function fetchTextByDokId(
  base: PromiseRecord,
  head: PromiseRecord,
  fetchText: PrepareOptions['fetchText'],
): Promise<Record<string, string>> {
  const ids = new Set<string>();
  for (const e of [...base.evidence, ...head.evidence]) if (isRiksdagEvidence(e)) ids.add(e.dok_id);
  const out: Record<string, string> = {};
  await Promise.all(
    [...ids].map(async (id) => {
      const text = await fetchText(id);
      if (text) out[id] = text;
    }),
  );
  return out;
}

/** Pre-send budget estimate for one attempt (design R-5): relabel + a reasoning estimate + the
 * blind review's own estimate, summed. Exported so a test can construct an exact retry-budget cap
 * from the same formula this loop checks against, rather than guessing at one. */
export function estimateAttemptCostUsd(opts: {
  relabelSystemPrompt: string;
  relabelInput: RelabelInput;
  relabelModel: string;
  head: PromiseRecord;
  reasoningModel: string;
  today: string;
  reviewSystemPrompt: string;
  reviewContext: ReviewContext;
  reviewModel: string;
}): number {
  const relabelEstimate = estimateRelabelCostUsd(
    opts.relabelSystemPrompt,
    opts.relabelInput,
    opts.relabelModel,
  );
  const items = reasoningItemsEstimate(opts.head.evidence);
  const instructions = reasoningInstructions(
    items,
    opts.head.verdict.value,
    opts.today,
    opts.head.type,
    false,
  );
  const prompt = buildReasoningPrompt(opts.head, items, opts.today, opts.head.type === 'inquiry');
  const reasoningEstimate = estimateReasoningCostUsd(opts.reasoningModel, prompt, instructions);
  const reviewEstimate = estimateReviewCostUsd(
    opts.reviewSystemPrompt,
    opts.reviewContext,
    opts.reviewModel,
  );
  return relabelEstimate + reasoningEstimate + reviewEstimate;
}

interface FileRunOutcome {
  result: RetryResult;
  /** Whether this file's own attempt loop hit the retry budget cap (design R-5: when true, every
   * LATER file in this run also reverts for 'retry budget exhausted', without even trying). */
  budgetExhausted: boolean;
}

async function runRetryForFile(
  item: RevertPlanItem,
  prepared: PreparedRetryFile,
  opts: RunRetriesOptions,
): Promise<FileRunOutcome> {
  const { base, head, path, term } = prepared;
  const firstPassFindings = prepared.firstPassFindings.filter((f) => f.severity === 'hard');
  const maxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;
  const acceptConfidence = opts.acceptConfidence ?? DEFAULT_ACCEPT_CONFIDENCE;
  const minConfidence = opts.minConfidence ?? DEFAULT_MIN_CONFIDENCE;
  const log = opts.log ?? (() => {});

  let spend = 0;
  const charge = (step: string, costUsd: number, estimateUsd: number) => {
    opts.retryBudget.record(step, costUsd, estimateUsd);
    spend += costUsd;
  };

  const headPrepared = await prepareFile({
    path,
    id: item.id,
    term,
    base,
    head,
    isNewFile: false,
    fetchText: opts.fetchText,
  });
  const textByDokId = await fetchTextByDokId(base, head, opts.fetchText);

  const linkInstructions = opts.loadLinkInstructions(term);
  const relabelSystemPrompt = buildRelabelSystemPrompt(linkInstructions, opts.verdictRulesText);
  const reviewSystemPrompt = buildReviewSystemPrompt(opts.verdictRulesText);
  const reviewRulesHashHex = rulesHash(opts.verdictRulesText);

  const candidates = candidatesFor(base, head, headPrepared.context.documents);

  let objections: RelabelObjection[] = firstPassFindings.map(objectionFrom);
  let lastReview: FileReviewResult | undefined;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    const relabelInput: RelabelInput = {
      promise: {
        id: head.id,
        title: head.title,
        description: head.description,
        type: head.type,
        baseVerdict: base.verdict.value,
      },
      candidates,
      objections,
    };

    const estimate = estimateAttemptCostUsd({
      relabelSystemPrompt,
      relabelInput,
      relabelModel: opts.relabelModel,
      head,
      reasoningModel: opts.reasoningModel,
      today: opts.today,
      reviewSystemPrompt,
      reviewContext: headPrepared.context,
      reviewModel: opts.reviewModel,
    });

    if (opts.retryBudget.remaining() < estimate) {
      log(
        `${path}: retry budget exhausted before attempt ${attempt} ($${opts.retryBudget
          .remaining()
          .toFixed(4)} left, next attempt estimated $${estimate.toFixed(4)})`,
      );
      return {
        budgetExhausted: true,
        result: {
          id: item.id,
          path,
          outcome: 'reverted',
          attempts: attempt - 1,
          reason: 'retry budget exhausted',
          original_findings: firstPassFindings,
          spend_usd: spend,
          ...(lastReview ? { last_review: lastReview } : {}),
        },
      };
    }

    // ---- (a) relabel ----
    let raw;
    try {
      const cacheKey = opts.relabelCache
        ? relabelCacheKey(
            opts.relabelJudge.kind,
            opts.relabelModel,
            reviewRulesHashHex,
            relabelSystemPrompt,
            relabelInput,
          )
        : undefined;
      const cached = cacheKey ? opts.relabelCache!.get(cacheKey) : undefined;
      if (cached) {
        raw = fromRelabelCacheEntry(cached);
      } else {
        raw = await opts.relabelJudge.relabel({
          instructions: relabelSystemPrompt,
          input: relabelInput,
        });
        const relabelCostUsd =
          raw.cost_usd ??
          estimateRelabelCostUsd(relabelSystemPrompt, relabelInput, opts.relabelModel);
        charge(`retry-relabel:${item.id}:attempt${attempt}`, relabelCostUsd, estimate);
        if (cacheKey) opts.relabelCache!.put(cacheKey, toRelabelCacheEntry(raw));
      }
    } catch (err) {
      const cost =
        err instanceof RelabelJudgementError && err.cost_usd !== undefined ? err.cost_usd : 0;
      if (cost > 0) charge(`retry-relabel:${item.id}:attempt${attempt}`, cost, estimate);
      const message = err instanceof Error ? err.message : String(err);
      return {
        budgetExhausted: false,
        result: {
          id: item.id,
          path,
          outcome: 'reverted',
          attempts: attempt,
          reason: `relabel error: ${message}`,
          original_findings: firstPassFindings,
          spend_usd: spend,
          ...(lastReview ? { last_review: lastReview } : {}),
        },
      };
    }

    const relabel = verifyAndClamp(raw.documents, candidates, { minConfidence });

    // ---- (b)+(c) candidate (evidence/verdict by apply-links' own rules, reasoning rewritten) ----
    const outcome = await buildCandidate({
      base,
      head,
      relabel,
      textByDokId,
      history: opts.history,
      today: opts.today,
      reasoningJudge: opts.reasoningJudge,
      objections,
      term,
    });

    if (outcome.kind === 'candidate' || outcome.kind === 'failed') {
      charge(`retry-reasoning:${item.id}:attempt${attempt}`, outcome.cost_usd, estimate);
    }

    if (outcome.kind === 'failed') {
      return {
        budgetExhausted: false,
        result: {
          id: item.id,
          path,
          outcome: 'reverted',
          attempts: attempt,
          reason: `candidate build failed: ${outcome.reason}`,
          original_findings: firstPassFindings,
          spend_usd: spend,
          ...(lastReview ? { last_review: lastReview } : {}),
        },
      };
    }
    if (outcome.kind === 'same_as_base') {
      return {
        budgetExhausted: false,
        result: {
          id: item.id,
          path,
          outcome: 'reverted',
          attempts: attempt,
          reason: 're-grounded candidate is identical to base (no new candidate to review)',
          original_findings: firstPassFindings,
          spend_usd: spend,
          ...(lastReview ? { last_review: lastReview } : {}),
        },
      };
    }
    if (outcome.kind === 'same_as_head') {
      // Same cache key, same verdict as the file the first pass already flagged indefensible: a
      // blind review of it would reach the SAME conclusion for the SAME reason, so skip it rather
      // than spend a review call confirming what is already known (design R-2vii).
      return {
        budgetExhausted: false,
        result: {
          id: item.id,
          path,
          outcome: 'reverted',
          attempts: attempt,
          reason: 're-grounded candidate is identical to the already-flagged head',
          original_findings: firstPassFindings,
          spend_usd: spend,
          ...(lastReview ? { last_review: lastReview } : {}),
        },
      };
    }

    // ---- blind full re-review (design R-2iii): reviewCandidate sees only base vs candidate. ----
    const review = await reviewCandidate({
      path,
      id: item.id,
      term,
      base,
      candidate: outcome.record,
      fetchText: opts.fetchText,
      judge: opts.reviewJudge,
      judgeKind: opts.judgeKind,
      model: opts.reviewModel,
      rulesText: opts.verdictRulesText,
      cache: opts.reviewCache,
      budget: opts.retryBudget,
    });
    spend += review.cost_usd ?? 0;
    lastReview = review;

    if (review.decision === 'unjudged') {
      // Never escalate, never retry further on an unjudged review (design R-2vii): a budget cap or
      // judge error here is exactly as fatal as on the first pass.
      return {
        budgetExhausted: false,
        result: {
          id: item.id,
          path,
          outcome: 'reverted',
          attempts: attempt,
          reason: `blind review was unjudged: ${review.error ?? 'unknown reason'}`,
          original_findings: firstPassFindings,
          spend_usd: spend,
          last_review: review,
        },
      };
    }

    const confidenceOk =
      review.confidence !== undefined &&
      CONFIDENCE_RANK[review.confidence] >= CONFIDENCE_RANK[acceptConfidence];
    if (review.decision === 'defensible' && confidenceOk) {
      return {
        budgetExhausted: false,
        result: {
          id: item.id,
          path,
          outcome: 'accepted',
          attempt,
          record: outcome.record,
          review,
          dropped: outcome.dropped,
          original_findings: firstPassFindings,
          spend_usd: spend,
        },
      };
    }

    if (attempt === maxRetries) {
      return {
        budgetExhausted: false,
        result: {
          id: item.id,
          path,
          outcome: 'reverted',
          attempts: attempt,
          reason: leadReviewReason(review),
          original_findings: firstPassFindings,
          spend_usd: spend,
          last_review: review,
        },
      };
    }

    // Not accepted, attempts remain: the next attempt's objections are the first pass's hard
    // findings PLUS this attempt's own blind review's hard findings (design R-4), never a
    // replacement of the earlier ones.
    objections = [
      ...objections,
      ...review.findings.filter((f) => f.severity === 'hard').map(objectionFrom),
    ];
  }

  // Unreachable (the loop above always returns by its last iteration), but keeps the function
  // total rather than relying on that being obvious at every call site.
  return {
    budgetExhausted: false,
    result: {
      id: item.id,
      path,
      outcome: 'reverted',
      attempts: maxRetries,
      reason: 'retry loop ended without a decision (internal error)',
      original_findings: firstPassFindings,
      spend_usd: spend,
      ...(lastReview ? { last_review: lastReview } : {}),
    },
  };
}

/**
 * Runs the re-grounding attempt loop over every retry-eligible item (design R-4). Processes files
 * in path order (deterministic, design R-5) so a shared-budget exhaustion always reverts the SAME
 * set of files regardless of the order `items` was given in. Once ANY file's attempt hits the
 * retry budget cap, every file after it in path order reverts for the same reason without this
 * loop even preparing it (no extra text fetch, no extra spend) — the budget is shared and the
 * design deliberately does not re-litigate it per remaining file.
 */
export async function runRetries(opts: RunRetriesOptions): Promise<RetryResult[]> {
  const items = [...opts.items].sort((a, b) => a.path.localeCompare(b.path));
  const results: RetryResult[] = [];
  let budgetExhausted = false;

  for (const item of items) {
    const prepared = opts.preparedById.get(item.id);
    if (budgetExhausted) {
      results.push({
        id: item.id,
        path: item.path,
        outcome: 'reverted',
        attempts: 0,
        reason: 'retry budget exhausted',
        original_findings: prepared?.firstPassFindings.filter((f) => f.severity === 'hard') ?? [],
        spend_usd: 0,
      });
      continue;
    }
    if (!prepared) {
      results.push({
        id: item.id,
        path: item.path,
        outcome: 'reverted',
        attempts: 0,
        reason: `internal error: no prepared base/head for ${item.id}`,
        original_findings: [],
        spend_usd: 0,
      });
      continue;
    }
    const { result, budgetExhausted: exhaustedHere } = await runRetryForFile(item, prepared, opts);
    results.push(result);
    if (exhaustedHere) budgetExhausted = true;
  }

  return results;
}
