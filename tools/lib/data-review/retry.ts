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
import { promiseMadeOn } from '../source-dates.ts';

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

/** Per-leg cost breakdown fields shared by both outcomes (hemsida-ftjk, flagged as out-of-scope
 * follow-up on PR #354's round 1: `spend_usd` alone cannot tell apart a file whose spend went
 * mostly to the relabel call from one that spent it on review retries). The three legs always sum
 * EXACTLY to `spend_usd`: every place that adds to `spend` (`tryCharge`'s success and overrun
 * branches, and the blind-review delta) adds the same amount to exactly one of the three leg
 * accumulators in the same statement, including the retry-budget-overrun case (PR #402 round 1:
 * an overrun charge is still counted in both `spend_usd` and its leg, which is a deliberate
 * behavior change from before this bead -- an overrun used to be left out of `spend_usd`
 * entirely). */
export interface RetryLegCosts {
  /** Every `retry-relabel:*` charge across all attempts on this file (`./retry-judge.ts`'s
   * `RelabelJudge.relabel`, including a billed error's reported `cost_usd`). 0 on a cache hit. */
  relabel_cost_usd: number;
  /** Every `retry-reasoning:*` charge across all attempts (`./retry-candidate.ts`'s
   * `buildCandidate`, which itself may retry the reasoning writer internally -- this is its own
   * total `cost_usd` per attempt, not a further breakdown of ITS retries). */
  reasoning_cost_usd: number;
  /** Every blind `reviewCandidate` call's real budget delta across all attempts (`./run.ts`), a
   * cache hit included as its real (zero) delta. */
  review_cost_usd: number;
}

export interface AcceptedRetryResult extends RetryLegCosts {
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

export interface RevertedRetryResult extends RetryLegCosts {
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
  /** Source id -> date (`../source-dates.ts`), so a re-grounded text gets the promise's date
   * (hemsida-jail). */
  sourceDates?: ReadonlyMap<string, string>;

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

/** The sliding-window size (characters) checked against the reasoning text. Round 2 of code
 * review: a writer that echoes only a PREFIX or one CLAUSE of an objection's `detail`/the
 * relabel's own `reason_en` — never the whole string — got through a plain whole-string
 * `includes` check untouched, because that check only ever looked for the ENTIRE forbidden text
 * as one substring. Sliding a window short enough to be fully contained in even a partial echo,
 * across the WHOLE forbidden text, catches a partial leak the same way a whole one is caught. */
const LEAK_WINDOW_LENGTH = 40;

/** A forbidden string under this length is checked whole rather than windowed (a window longer
 * than the string itself is meaningless), and — same as a window — is never checked at all below
 * this floor: short enough that a coincidental overlap with ordinary Swedish prose is a real risk,
 * not a sign of an actual leak. */
const MIN_LEAK_PHRASE_LENGTH = 15;

/**
 * Whether any `LEAK_WINDOW_LENGTH`-character (or, if `forbidden` itself is shorter, the whole
 * trimmed string) window of `forbidden` appears verbatim in `reasoningLower` (already lowercased).
 * Windows slide one character at a time — `forbidden` is always short (an objection's `detail` or
 * one relabel `reason_en`), so this is cheap — which guarantees every contiguous substring of
 * `forbidden` at least `LEAK_WINDOW_LENGTH` long is checked, not just ones that happen to fall on
 * a particular alignment.
 */
function anyWindowLeaks(reasoningLower: string, forbidden: string): string | undefined {
  const trimmed = forbidden.trim();
  if (trimmed.length < MIN_LEAK_PHRASE_LENGTH) return undefined;
  if (trimmed.length <= LEAK_WINDOW_LENGTH) {
    return reasoningLower.includes(trimmed.toLowerCase()) ? trimmed : undefined;
  }
  const lower = trimmed.toLowerCase();
  for (let i = 0; i + LEAK_WINDOW_LENGTH <= lower.length; i++) {
    const window = lower.slice(i, i + LEAK_WINDOW_LENGTH);
    if (reasoningLower.includes(window)) return trimmed.slice(i, i + LEAK_WINDOW_LENGTH);
  }
  return undefined;
}

/**
 * Retry/reviewer-process FRAMING that must never appear in a candidate's Swedish reasoning
 * (design R-6: "NOT written into the Swedish reasoning (reasoning cites evidence, never
 * process)"). `detail`/`reason_en` are themselves always English (`prompt.ts`'s own rule), so
 * `anyWindowLeaks` above — which compares against those English strings — only ever catches an
 * UNTRANSLATED echo; THIS list is the only guard against a model paraphrasing the SAME framing in
 * its own Swedish output, so it has to be broad enough to catch real paraphrases, not just one
 * exact rendering of each phrase.
 *
 * Round 2 of code review found a flat word list wrong in both directions: "omprövning"
 * ("reconsideration") and bare "granskare" ("reviewer/auditor") are both ordinary Swedish words
 * that occur in genuine, non-leaking committed reasoning about unrelated promises (confirmed by
 * `grep` across every committed promise file (`src/data/.../promises/...json`): 0 files contain
 * "granskare", "invände",
 * "invändningen" or "tidigare/förra/ursprungliga motivering", so those specific FORMS are safe to
 * match — but "invändningar", the plural, legitimate subject-matter word, occurs at least once and
 * must stay unmatched), so a flat word match wrongly reverted a clean candidate. Round 3 then
 * found exact-phrase matching wrong in the OTHER direction: "En granskare invände att…",
 * "Granskaren påpekade…", "Tidigare motivering var felaktig…", "Invändningen stämmer…" and "Den
 * förra motiveringen…" are all real paraphrases of this project's own framing that no fixed phrase
 * caught. Round 4 found the round-3 stems still missed the definite plural ("granskarna",
 * "granskarnas"), the genitive and plural of "motivering" ("motiveringens", "motiveringar"), a
 * word inserted between "tidigare" and "motivering" ("tidigare angivna motiveringen"), a comma
 * glued directly onto "motivering" with no space ("tidigare,motiveringen"), and the verb forms
 * "invänder"/"invänt" used without "granskare" nearby. Word-STEM regexes with explicit boundaries
 * fix both directions: `granskar(e|en|ens|es|na|nas)\b` never matches the bare verb "granskar"
 * (nothing in the project's own reasoning uses "granskar" as a verb about a promise, and the
 * alternation requires one more trailing letter group) but does match every inflection of the noun,
 * including the definite plural and compounds like "revisionsgranskaren"; `invän(de|der|ts?)\b` and
 * `invändningen\b` are exact forms, so the legitimate plural "invändningar" never matches;
 * `(tidigare|förra|ursprungliga)[,\s]+(\S+[,\s]+)?motivering(en|ens|ar|arna|arnas)?\b` catches the
 * "earlier/former/original reasoning" paraphrase family across its own inflections, with at most
 * one word (or a bare comma) inserted between the two halves. This list is deliberately NOT
 * exhaustive of every conceivable inflection or paraphrase (round 3's reviewer: diminishing
 * returns past this point) — it covers every form a real review round has actually produced.
 */
const LEAK_META_REGEXES: readonly RegExp[] = [
  /granskar(e|en|ens|es|na|nas)\b/,
  /invän(de|der|ts?)\b/,
  /invändningen\b/,
  /(tidigare|förra|ursprungliga)[,\s]+(\S+[,\s]+)?motivering(en|ens|ar|arna|arnas)?\b/,
];

/** Fixed, literal phrases this still catches as whole strings (no known real-variant paraphrase
 * reported for these, unlike `LEAK_META_REGEXES`'s family above — revisit if one turns up). */
const LEAK_META_PHRASES = [
  'kontrollera mot dokumenten',
  // `./retry-prompt.ts`'s fixed re-grounding instructions (the relabel system prompt, English).
  "independent reviewer found the pipeline's first judgement",
  'hypothesis to check against the document',
  'as part of a "re-grounding" retry',
] as const;

/**
 * Deterministic safety guard (design R-2ii/R-6, code review on this bead, rounds 2-3): checks the
 * candidate's OWN rewritten reasoning never regurgitates an objection's `detail` text (in whole or
 * in a `LEAK_WINDOW_LENGTH`-character fragment), the relabel judge's own `reason_en` notes (same),
 * or this project's own retry/reviewer framing (`LEAK_META_REGEXES`/`LEAK_META_PHRASES`). This is
 * the real leak path code review found: the objection note `./retry-candidate.ts`'s
 * `buildObjectionNotes` shows the reasoning writer for the three reasoning-text categories is a
 * HYPOTHESIS meant to be checked against the document text, never to be echoed back — but nothing
 * stops the model from echoing it (in whole, in part, or paraphrased) anyway; and separately,
 * EVERY kept document's `note_en` (== the relabel's own `reason_en`, regardless of category) is
 * fed into the reasoning prompt via `reasoningItemsFor`'s `note` field. A leak here is treated
 * exactly like any other reasoning-validator rejection: this attempt fails before the candidate
 * ever reaches the BLIND reviewer, which is the property this guard exists to protect (design
 * R-2iii — the reviewer must never see anything that came from an earlier objection).
 *
 * Known, accepted limits (the reviewer's own call, round 3): a Swedish restatement of an
 * objection's SUBSTANCE that uses none of this vocabulary, or an echo just under
 * `LEAK_WINDOW_LENGTH`, both get through — inherent to any substring/word-stem guard, not bugs to
 * keep chasing.
 */
function reasoningLeaksRetryContext(
  reasoning: string,
  objections: readonly RelabelObjection[],
  relabelReasons: readonly string[],
): string | undefined {
  const lower = reasoning.toLowerCase();
  for (const o of objections) {
    const leaked = anyWindowLeaks(lower, o.detail);
    if (leaked) return `an objection's own detail text: "${leaked}"`;
  }
  for (const reason of relabelReasons) {
    const leaked = anyWindowLeaks(lower, reason);
    if (leaked) return `the relabel's own reason_en: "${leaked}"`;
  }
  for (const phrase of LEAK_META_PHRASES) {
    if (lower.includes(phrase)) return `retry/reviewer process framing: "${phrase}"`;
  }
  for (const re of LEAK_META_REGEXES) {
    const m = re.exec(lower);
    if (m) return `retry/reviewer process framing: "${m[0]}"`;
  }
  return undefined;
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
  madeOn?: string | undefined;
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
  // Padded with the objections' own text (`./retry-candidate.ts`'s `buildObjectionNotes` appends
  // roughly this much to the real prompt for the three reasoning-text categories): without this,
  // a file carrying several/long objections by attempt 2+ would under-estimate the reasoning call,
  // the one piece `buildCandidate`'s own `maxCostUsd` cap (passed by the caller, not estimated
  // here) cannot fully cover either, since that cap is the real-time budget remainder, not this
  // estimate.
  const objectionPadding = opts.relabelInput.objections.map((o) => o.detail).join('\n').length;
  const prompt =
    buildReasoningPrompt(
      { ...opts.head, madeOn: opts.madeOn },
      items,
      opts.today,
      opts.head.type === 'inquiry',
    ) + 'x'.repeat(objectionPadding);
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

  // Validated up front rather than left to fall through the attempt loop's own "unreachable"
  // fallback (code review): a non-positive or non-integer `maxRetries` is a caller bug, not a
  // normal retry-exhausted outcome, and deserves a clear reason rather than a confusing one.
  if (!Number.isInteger(maxRetries) || maxRetries < 1) {
    return {
      budgetExhausted: false,
      result: {
        id: item.id,
        path,
        outcome: 'reverted',
        attempts: 0,
        reason: `invalid maxRetries (${maxRetries}): must be a positive integer`,
        original_findings: firstPassFindings,
        spend_usd: 0,
        relabel_cost_usd: 0,
        reasoning_cost_usd: 0,
        review_cost_usd: 0,
      },
    };
  }

  let spend = 0;
  let relabelSpend = 0;
  let reasoningSpend = 0;
  let reviewSpend = 0;
  /** Records real spend against the shared retry budget; returns `false` instead of letting
   * `Budget.record`'s own overspend guard throw (code review round 2: a real cost far above its
   * own pre-send estimate — e.g. a reasoning call billed at $0.30 against a $0.5 cap's small
   * remaining slice — could still exceed `record`'s tolerance and throw, which would crash this
   * whole `runRetries` call instead of reverting the one file whose spend overran). Every call
   * site below must check the return value and bail via `budgetExhaustedResult`. `leg` is which
   * of the three cost-breakdown accumulators (hemsida-ftjk) this particular charge belongs to --
   * `tryCharge` is only ever called for the relabel and reasoning legs; the review leg's own
   * spend is read off the budget's real delta around `reviewCandidate` instead (that call charges
   * the budget itself), not through this function. */
  function tryCharge(
    step: string,
    costUsd: number,
    estimateUsd: number,
    leg: 'relabel' | 'reasoning',
  ): boolean {
    try {
      opts.retryBudget.record(step, costUsd, estimateUsd);
    } catch (err) {
      // The call was already billed: record the real cost anyway (hemsida-50gr) so
      // `summary().spent_usd` never under-reports it, even though this charge is treated as
      // exhausting the retry budget.
      opts.retryBudget.recordRegardless(step, costUsd);
      log(
        `${path}: retry budget overran while charging ${step}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
      if (leg === 'relabel') relabelSpend += costUsd;
      else reasoningSpend += costUsd;
      spend += costUsd;
      return false;
    }
    if (leg === 'relabel') relabelSpend += costUsd;
    else reasoningSpend += costUsd;
    spend += costUsd;
    return true;
  }
  function budgetExhaustedResult(attempt: number): FileRunOutcome {
    return {
      budgetExhausted: true,
      result: {
        id: item.id,
        path,
        outcome: 'reverted',
        attempts: attempt,
        reason: 'retry budget exhausted',
        original_findings: firstPassFindings,
        spend_usd: spend,
        relabel_cost_usd: relabelSpend,
        reasoning_cost_usd: reasoningSpend,
        review_cost_usd: reviewSpend,
        ...(lastReview ? { last_review: lastReview } : {}),
      },
    };
  }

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

    const madeOn = opts.sourceDates ? promiseMadeOn(head, opts.sourceDates) : undefined;
    const estimate = estimateAttemptCostUsd({
      madeOn,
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
          relabel_cost_usd: relabelSpend,
          reasoning_cost_usd: reasoningSpend,
          review_cost_usd: reviewSpend,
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
        if (
          !tryCharge(
            `retry-relabel:${item.id}:attempt${attempt}`,
            relabelCostUsd,
            estimate,
            'relabel',
          )
        ) {
          return budgetExhaustedResult(attempt);
        }
        if (cacheKey) opts.relabelCache!.put(cacheKey, toRelabelCacheEntry(raw));
      }
    } catch (err) {
      const cost =
        err instanceof RelabelJudgementError && err.cost_usd !== undefined ? err.cost_usd : 0;
      if (
        cost > 0 &&
        !tryCharge(`retry-relabel:${item.id}:attempt${attempt}`, cost, estimate, 'relabel')
      ) {
        return budgetExhaustedResult(attempt);
      }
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
          relabel_cost_usd: relabelSpend,
          reasoning_cost_usd: reasoningSpend,
          review_cost_usd: reviewSpend,
          ...(lastReview ? { last_review: lastReview } : {}),
        },
      };
    }

    const relabel = verifyAndClamp(raw.documents, candidates, { minConfidence });

    // ---- (b)+(c) candidate (evidence/verdict by apply-links' own rules, reasoning rewritten) ----
    // `maxCostUsd` caps `buildCandidate`'s own reasoning-writer retries (up to 4) against what is
    // ACTUALLY left on the shared retry budget right now — never the pre-send `estimate` above,
    // which only covers one attempt's worth and would otherwise let the writer's own retry loop
    // spend past the ledger and crash `Budget.record` once the real cost is charged below (code
    // review: a writer rejected 3 times against a small cap threw instead of reverting the file).
    // The blind review that follows still needs ITS OWN slice: reserving `reviewEstimate` here
    // (code review round 2, minor c) stops the writer's own retries from spending every last cent,
    // which would otherwise leave the review step unjudged (wasting the reasoning spend) even
    // though the ledger still had enough for both when this attempt started.
    const reviewEstimate = estimateReviewCostUsd(
      reviewSystemPrompt,
      headPrepared.context,
      opts.reviewModel,
    );
    const outcome = await buildCandidate({
      base,
      head,
      relabel,
      textByDokId,
      history: opts.history,
      today: opts.today,
      madeOn,
      reasoningJudge: opts.reasoningJudge,
      objections,
      term,
      maxCostUsd: Math.max(0, opts.retryBudget.remaining() - reviewEstimate),
    });

    if (outcome.kind === 'candidate' || outcome.kind === 'failed') {
      if (
        !tryCharge(
          `retry-reasoning:${item.id}:attempt${attempt}`,
          outcome.cost_usd,
          estimate,
          'reasoning',
        )
      ) {
        return budgetExhaustedResult(attempt);
      }
    }

    if (outcome.kind === 'failed') {
      // `buildCandidate` (`./retry-candidate.ts`) reports this distinctly from an ordinary
      // validator-exhausted failure (code review round 2, minor b) when `runReasoningJobs` itself
      // ran out of the `maxCostUsd` slice this loop gave it — the same fatal-for-the-ledger case
      // the review path's own `budget_exceeded` check propagates (round 3, minor b: align the two).
      const reasoningBudgetExhausted = outcome.reason.startsWith('reasoning budget exhausted');
      return {
        budgetExhausted: reasoningBudgetExhausted,
        result: {
          id: item.id,
          path,
          outcome: 'reverted',
          attempts: attempt,
          reason: reasoningBudgetExhausted
            ? 'retry budget exhausted'
            : `candidate build failed: ${outcome.reason}`,
          original_findings: firstPassFindings,
          spend_usd: spend,
          relabel_cost_usd: relabelSpend,
          reasoning_cost_usd: reasoningSpend,
          review_cost_usd: reviewSpend,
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
          relabel_cost_usd: relabelSpend,
          reasoning_cost_usd: reasoningSpend,
          review_cost_usd: reviewSpend,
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
          relabel_cost_usd: relabelSpend,
          reasoning_cost_usd: reasoningSpend,
          review_cost_usd: reviewSpend,
          ...(lastReview ? { last_review: lastReview } : {}),
        },
      };
    }

    // ---- safety guard (design R-2ii/R-6, code review): the candidate's own rewritten reasoning
    // must never regurgitate an objection's text, the relabel's own `reason_en` notes, or obvious
    // retry/reviewer vocabulary — if it did, the BLIND reviewer below would be reading exactly the
    // context it is supposed to be blind to. Treated like any other reasoning failure: this attempt
    // never reaches the review step at all.
    const leak = reasoningLeaksRetryContext(
      outcome.record.verdict.reasoning,
      objections,
      raw.documents.map((d) => d.reason_en),
    );
    if (leak) {
      return {
        budgetExhausted: false,
        result: {
          id: item.id,
          path,
          outcome: 'reverted',
          attempts: attempt,
          reason: `re-grounded reasoning leaked retry context (${leak}); treated as a failed attempt`,
          original_findings: firstPassFindings,
          spend_usd: spend,
          relabel_cost_usd: relabelSpend,
          reasoning_cost_usd: reasoningSpend,
          review_cost_usd: reviewSpend,
          ...(lastReview ? { last_review: lastReview } : {}),
        },
      };
    }

    // ---- blind full re-review (design R-2iii): reviewCandidate sees only base vs candidate. ----
    const beforeReview = opts.retryBudget.remaining();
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
    // `reviewCandidate`'s own `judgeOne` already charges `opts.retryBudget` directly (including on
    // an error that still carries a known cost); reading the real delta off the budget itself,
    // rather than `review.cost_usd` (only ever set for a freshly-judged, non-error outcome), keeps
    // this file's reported `spend_usd` accurate for a cache hit, a judged call AND a billed error.
    const reviewDelta = beforeReview - opts.retryBudget.remaining();
    spend += reviewDelta;
    reviewSpend += reviewDelta;
    lastReview = review;

    if (review.decision === 'unjudged') {
      // Never escalate, never retry further on an unjudged review (design R-2vii): a budget cap or
      // judge error here is exactly as fatal as on the first pass. A review that hit the budget
      // cap mid-attempt (rather than this loop's own pre-send estimate catching it first) must
      // propagate `budgetExhausted` the same way the pre-send check does, or every later file would
      // still be attempted against a ledger that is already effectively spent. `startsWith`, not
      // `===`: `judgeOne` (`./run.ts`) reports either the bare pre-send `'budget_exceeded'` or a
      // more detailed `'budget_exceeded: ...'` when the OVERSPEND happened charging a real cost
      // after the call (code review round 3) — both are the same fatal-for-the-ledger case.
      const reviewBudgetExhausted = (review.error ?? '').startsWith('budget_exceeded');
      return {
        budgetExhausted: reviewBudgetExhausted,
        result: {
          id: item.id,
          path,
          outcome: 'reverted',
          attempts: attempt,
          reason: reviewBudgetExhausted
            ? 'retry budget exhausted'
            : `blind review was unjudged: ${review.error ?? 'unknown reason'}`,
          original_findings: firstPassFindings,
          spend_usd: spend,
          relabel_cost_usd: relabelSpend,
          reasoning_cost_usd: reasoningSpend,
          review_cost_usd: reviewSpend,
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
          relabel_cost_usd: relabelSpend,
          reasoning_cost_usd: reasoningSpend,
          review_cost_usd: reviewSpend,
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
          relabel_cost_usd: relabelSpend,
          reasoning_cost_usd: reasoningSpend,
          review_cost_usd: reviewSpend,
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
      relabel_cost_usd: relabelSpend,
      reasoning_cost_usd: reasoningSpend,
      review_cost_usd: reviewSpend,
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
        relabel_cost_usd: 0,
        reasoning_cost_usd: 0,
        review_cost_usd: 0,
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
        relabel_cost_usd: 0,
        reasoning_cost_usd: 0,
        review_cost_usd: 0,
      });
      continue;
    }
    const { result, budgetExhausted: exhaustedHere } = await runRetryForFile(item, prepared, opts);
    results.push(result);
    if (exhaustedHere) budgetExhausted = true;
  }

  return results;
}
