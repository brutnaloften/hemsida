/**
 * Drafter step (a)+(b) of an EVIDENCE submission (epic hemsida-fngu, design doc section 2; epic
 * design S-3): one billed RELABEL call (`../data-review/retry-judge.ts`'s `RelabelJudge`, reused —
 * never re-implemented) judging whether one submitted Riksdag document is evidence for one existing
 * promise, followed by the SAME deterministic `verifyAndClamp` post-processing re-grounding uses
 * (quote verification against `MIN_QUOTE_LENGTH`, confidence floor, relevance/stage clamp) — the
 * model's raw label is never taken on trust. The submission bar is HIGH confidence
 * (`minConfidence: 'high'`), stricter than re-grounding's caller-chosen floor: there is no existing
 * evidence entry or reviewer finding to ground this document in, so the design calls for "defensible
 * at high confidence" rather than a lower bar. That bar applies to `contradicts` too: `verifyAndClamp`
 * itself reports a `contradicts` label at ANY confidence (it only floors `match`/`partial`), so
 * `draftSubmissionEvidenceLabel` checks the RAW model output for a sub-`high`-confidence
 * `contradicts` label before calling `verifyAndClamp` and rejects it there — a low-confidence
 * contradiction must never become a public "Motverkar" entry (code review, this bead).
 *
 * Every call goes through a caller-supplied `Budget` (`../run-budget.ts`, design S-5): the cost is
 * estimated with `estimateRelabelCostUsd` BEFORE sending, and the call is refused — the judge is
 * never invoked — when the estimate would exceed what the budget has left.
 */
import { designationOf, type StoreDocument } from '../apply-links.ts';
import {
  CONFIDENCE_RANK,
  MIN_QUOTE_LENGTH,
  RelabelJudgementError,
  estimateRelabelCostUsd,
  verifyAndClamp,
  type RelabelJudge,
} from '../data-review/retry-judge.ts';
import type {
  DroppedRelabelDocument,
  KeptRelabelDocument,
  RelabelCandidate,
  RelabelInput,
} from '../data-review/types.ts';
import type { Budget } from '../run-budget.ts';
import {
  buildSubmissionEvidenceSystemPrompt,
  buildSubmissionEvidenceUserMessage,
} from './evidence-prompt.ts';

/** The submission bar (design doc: "defensible at high confidence") — stricter than re-grounding's
 * caller-chosen `minConfidence`, which can accept `medium`. */
const MIN_SUBMISSION_CONFIDENCE = 'high' as const;

/** Budget ledger step name for `Budget.record`, shared by every call this module makes. */
const BUDGET_STEP = 'submission-evidence-relabel';

export interface DraftSubmissionEvidenceInput {
  /** The target promise, trusted repo data (not the submitter's claim about it). */
  promise: { id: string; title: string; description: string; type: string; baseVerdict: string };
  /** The submitted document's own metadata, already resolved (epic hemsida-fngu.4's source
   * resolution step) — a `StoreDocument`, the same shape `applyLinksIncremental` consumes. */
  doc: StoreDocument;
  /** The document text the model is shown: `./extract.ts`'s bounded extract. */
  text: string;
  /** The document's own stretches of `text`, the only ones the quote is checked against. */
  quotable?: readonly string[];
  judge: RelabelJudge;
  /** Model id, for `estimateRelabelCostUsd`'s pricing lookup — not necessarily the same string the
   * judge itself was constructed with, but it must be (the caller's responsibility, same contract
   * `estimateAttemptCostUsd`'s callers already have). */
  model: string;
  /** The term's own link-config `instructions` (label/stage definitions), loaded by the caller
   * (`../data-review/retry-prompt.ts`'s `loadLinkInstructions`). */
  linkInstructions: string;
  /** The verdict rules, loaded by the caller (`../data-review/prompt.ts`'s `loadVerdictRules`). */
  verdictRules: string;
  budget: Budget;
  /** `--revise` only (epic S-2, hemsida-fngu.11): the triggering PR comment's own text, threaded
   * into the drafter's user message as an untrusted block (`./evidence-prompt.ts`'s
   * `buildSubmissionEvidenceUserMessage`) — never into the reviewer, which stays blind to it.
   * Absent on a first-time submission. */
  prComment?: string;
}

export type SubmissionEvidenceDraftOutcome =
  // `quote`: the model's own verbatim quote from the document's text (`raw.documents[].quote`,
  // already verified to exist in the document text for `kept` by `verifyAndClamp`'s own check;
  // `''` when the model gave none, which `verifyAndClamp` only requires for `match`/`partial`, not
  // for `contradicts`). This is what `../../process-submission.ts`'s caller surfaces as the
  // drafter's quote in the English PR body (code review #367, blocking finding #1) — never the
  // Swedish `reasons[]` strings, which must stay out of that body.
  | { kind: 'kept'; label: KeptRelabelDocument; quote: string; cost_usd: number }
  | { kind: 'contradicts'; label: DroppedRelabelDocument; quote: string; cost_usd: number }
  | { kind: 'rejected'; reason_en: string; reason_sv: string; cost_usd: number }
  | { kind: 'budget_exceeded'; estimated_usd: number; remaining_usd: number }
  /** A thrown judge error (e.g. a transient API error), distinct from `rejected` (design doc: the
   * caller, hemsida-fngu.8's orchestrator, must be able to tell a transient failure from an actual
   * content rejection without sniffing `reason_en`'s string prefix) — same `failed` kind name
   * `./evidence-candidate.ts`'s `SubmissionEvidenceCandidateOutcome` already uses for its own
   * unexpected-error path. */
  | { kind: 'failed'; reason: string; cost_usd: number };

/** `RelabelCandidate` for the one submitted document, at `headRelevance: 'full'`: there is no
 * "head" to clamp against for a fresh submission — the ceiling is `verifyAndClamp`'s own
 * confidence/quote checks, not a relevance already claimed elsewhere. */
export function candidateFromDoc(
  doc: StoreDocument,
  text: string,
  quotable?: readonly string[],
): RelabelCandidate {
  return {
    dok_id: doc.dok_id,
    designation: designationOf(doc),
    kind: doc.doktyp,
    title: doc.titel,
    date: doc.datum,
    headRelevance: 'full',
    documentText: text,
    ...(quotable ? { quotable } : {}),
  };
}

/**
 * Maps one `verifyAndClamp` drop reason to the Swedish sentence posted back to the submitter
 * (design doc: "rejected with a reason string mapped to Swedish ... ambiguity"). Matched against
 * the EXACT strings `../data-review/retry-judge.ts`'s `verifyAndClamp` produces, never re-derived
 * independently — a wording change there must fall through to the generic fallback below, not
 * silently produce a wrong Swedish sentence.
 */
export function swedishRejectionReason(reasonEn: string): string {
  if (reasonEn === 'labelled no_match') {
    return 'Granskningen bedömer att dokumentet inte är belägg för löftet.';
  }
  if (reasonEn === 'missing from the relabel output') {
    return 'Granskningen gav inget svar för dokumentet.';
  }
  if (reasonEn === 'the quote was not found verbatim in the document text') {
    return 'Det angivna citatet kunde inte hittas ordagrant i dokumentets text.';
  }
  if (/^the quote is only \d+ characters, short of the minimum \d+$/.test(reasonEn)) {
    return `Citatet ur dokumentet är för kort (minst ${MIN_QUOTE_LENGTH} tecken krävs).`;
  }
  if (/^confidence \w+ is below the minimum \w+$/.test(reasonEn)) {
    return 'Granskningen var inte säker nog för att dokumentet ska kunna läggas till som belägg.';
  }
  return 'Dokumentet kunde inte verifieras som belägg för löftet.';
}

/** Records `costUsd` against `budget`, never letting `Budget.record`'s own overspend guard throw
 * out of this function (the real call has already happened and is billed either way; a ledger
 * bookkeeping mismatch must not crash the caller — mirrors `../data-review/retry.ts`'s own
 * `tryCharge` wrapper around the identical call). */
function recordSpend(budget: Budget, costUsd: number, estimateUsd: number): void {
  try {
    budget.record(BUDGET_STEP, costUsd, estimateUsd);
  } catch {
    // Already billed; record the real cost anyway (hemsida-50gr) so `summary().spent_usd` never
    // silently under-reports it — a ledger mismatch here is still a bookkeeping problem for the
    // caller to notice via its own budget summary, never a reason to crash this call.
    budget.recordRegardless(BUDGET_STEP, costUsd);
  }
}

/**
 * Runs the billed RELABEL call for one submitted document against one promise and classifies the
 * result: `kept` (match/partial, quote verified, confidence >= high), `contradicts` (kept as its
 * own entry that never counts toward a verdict), or `rejected` with a Swedish reason. Estimates the
 * call's cost against `budget.remaining()` BEFORE sending (design S-5) and never calls
 * `judge.relabel` at all if it would not fit.
 */
export async function draftSubmissionEvidenceLabel(
  input: DraftSubmissionEvidenceInput,
): Promise<SubmissionEvidenceDraftOutcome> {
  const { promise, doc, text, judge, model, linkInstructions, verdictRules, budget, prComment } =
    input;
  const candidate = candidateFromDoc(doc, text, input.quotable);
  const relabelInput: RelabelInput = { promise, candidates: [candidate], objections: [] };
  const systemPrompt = buildSubmissionEvidenceSystemPrompt(linkInstructions, verdictRules);
  const userMessage = buildSubmissionEvidenceUserMessage(relabelInput, prComment);

  const estimate = estimateRelabelCostUsd(systemPrompt, relabelInput, model, { userMessage });
  const remaining = budget.remaining();
  if (remaining < estimate) {
    return { kind: 'budget_exceeded', estimated_usd: estimate, remaining_usd: remaining };
  }

  let raw;
  try {
    raw = await judge.relabel({ instructions: systemPrompt, input: relabelInput, userMessage });
  } catch (err) {
    const cost =
      err instanceof RelabelJudgementError && err.cost_usd !== undefined ? err.cost_usd : 0;
    if (cost > 0) recordSpend(budget, cost, estimate);
    const message = err instanceof Error ? err.message : String(err);
    return { kind: 'failed', reason: `relabel error: ${message}`, cost_usd: cost };
  }

  const costUsd = raw.cost_usd ?? estimate;
  recordSpend(budget, costUsd, estimate);

  // A `contradicts` label is reported by `verifyAndClamp` at ANY confidence (that function checks
  // confidence only for `match`/`partial`, never for `contradicts` — see its own doc comment), so
  // the submission bar's confidence floor has to be applied here, against the model's RAW output,
  // before a low-confidence contradiction is ever treated as a verified `contradicts` outcome (code
  // review on this bead: an unverified low-confidence contradiction could otherwise reach a public
  // "Motverkar" entry at a hard-coded `confidence: 'high'`, which the model never actually gave).
  const rawEntry = raw.documents.find((d) => d.dok_id === doc.dok_id);
  if (
    rawEntry?.label === 'contradicts' &&
    CONFIDENCE_RANK[rawEntry.confidence] < CONFIDENCE_RANK[MIN_SUBMISSION_CONFIDENCE]
  ) {
    const reasonEn = `confidence ${rawEntry.confidence} is below the minimum ${MIN_SUBMISSION_CONFIDENCE}`;
    return {
      kind: 'rejected',
      reason_en: reasonEn,
      reason_sv: swedishRejectionReason(reasonEn),
      cost_usd: costUsd,
    };
  }

  const result = verifyAndClamp(raw.documents, [candidate], {
    minConfidence: MIN_SUBMISSION_CONFIDENCE,
  });

  const quote = rawEntry?.quote ?? '';

  const kept = result.kept.find((k) => k.dok_id === doc.dok_id);
  if (kept) return { kind: 'kept', label: kept, quote, cost_usd: costUsd };

  const contradicts = result.contradicts.find((c) => c.dok_id === doc.dok_id);
  if (contradicts) return { kind: 'contradicts', label: contradicts, quote, cost_usd: costUsd };

  const dropped = result.dropped.find((d) => d.dok_id === doc.dok_id);
  const reasonEn = dropped?.reason ?? 'the model did not return a judgement for the document';
  return {
    kind: 'rejected',
    reason_en: reasonEn,
    reason_sv: swedishRejectionReason(reasonEn),
    cost_usd: costUsd,
  };
}
