/**
 * Step (c) of an EVIDENCE submission (epic hemsida-fngu, design doc section 2; epic design S-3):
 * turns an already-run, already-verified evidence label (`./evidence-draft.ts`'s
 * `SubmissionEvidenceDraftOutcome`, restricted here to its `kept`/`contradicts` cases — a
 * `rejected`/`budget_exceeded` outcome never reaches a candidate at all) into a candidate promise
 * file. Evidence and verdict come from `applyLinksIncremental`'s own deterministic rules applied to
 * the promise as it is today — the model never picks a verdict, only `verifyAndClamp` upstream
 * decided whether the document is kept at all. The Swedish reasoning is written through
 * `write-reasoning.ts`'s existing prompt and validator. No git, no review here.
 *
 * Mirrors `../data-review/retry-candidate.ts`'s `buildCandidate` (design S-3: reuse, not
 * re-implementation) but is simpler in one structural way: a submission has no "head" the way a
 * pipeline run does — there is only the promise as it stands today (`base`) and the one document
 * being proposed, so there is no diff-against-head step and no reviewer-objection plumbing.
 */
import {
  applyLinksIncremental,
  explainApplyLinksNoChange,
  type ApplyLinksNoChangeReason,
  type JudgedPair,
  type StoreDocument,
} from '../apply-links.ts';
import { betDecisionDate, isBetDecided } from '../decided-by.ts';
import { isRiksdagEvidence, promiseSchema, type Evidence, type PromiseRecord } from '../schema.ts';
import {
  buildReasoningPrompt,
  hasLawInForce,
  reasoningJobFlags,
  runReasoningJobs,
  submissionReasoningInstructions,
  type ReasoningItem,
  type ReasoningJob,
  type ReasoningJudge,
} from '../write-reasoning.ts';
import { buildDecidedByAndBets, buildDocsMap } from '../data-review/retry-candidate.ts';
import { blockedDokIds, type VerdictHistoryFile } from '../data-review/history.ts';
import type { DroppedRelabelDocument, KeptRelabelDocument } from '../data-review/types.ts';
import { renderUntrusted } from './untrusted.ts';

/** No real per-token invoice is computed here for the `claude`/`fake` judge kinds; this is only the
 * fallback model id the reasoning estimate prices a pre-send/accounting estimate against when the
 * judge itself reports no real cost (same pattern `../data-review/retry-candidate.ts` uses). */
const COST_ESTIMATE_MODEL = 'claude-sonnet-5-5';

/** One already-verified evidence label for the submitted document — never `rejected`/
 * `budget_exceeded`, which the caller (the submission orchestrator, hemsida-fngu.8) must handle
 * before ever reaching this module. */
export type SubmissionEvidenceLabel =
  | { kind: 'kept'; label: KeptRelabelDocument }
  | { kind: 'contradicts'; label: DroppedRelabelDocument };

/** Why a document produced `{ kind: 'no_change' }`: `already_present` is this module's own cheap
 * pre-check (code review #367), the rest are `explainApplyLinksNoChange`'s distinct guards on
 * `applyLinksIncremental`'s own null return — never collapsed into one generic cause. */
export type SubmissionEvidenceNoChangeReason = 'already_present' | ApplyLinksNoChangeReason;

export type SubmissionEvidenceCandidateOutcome =
  | { kind: 'candidate'; record: PromiseRecord; cost_usd: number }
  | { kind: 'no_change'; reason: SubmissionEvidenceNoChangeReason }
  | { kind: 'failed'; reason: string; cost_usd: number };

export interface BuildSubmissionEvidenceCandidateInput {
  /** The promise as it stands today. */
  base: PromiseRecord;
  doc: StoreDocument;
  /** The document's full fetched text (raw dokumentstatus XML), for its decision status and
   * references. The drafter is shown only a bounded extract of it. */
  text: string;
  label: SubmissionEvidenceLabel;
  history: VerdictHistoryFile;
  today: string;
  /** When the promise was made (`../source-dates.ts`), for the reasoning prompt's level-change
   * rule (hemsida-jail). */
  madeOn?: string | undefined;
  reasoningJudge: ReasoningJudge;
  term: string;
  /** Caps `runReasoningJobs`'s own real spend on this one reasoning call (same contract
   * `../data-review/retry-candidate.ts`'s `BuildCandidateInput.maxCostUsd` has: a caller tracking a
   * shared budget MUST pass its own remaining budget here). Omitted means unlimited. */
  maxCostUsd?: number;
}

function reasoningItemsFor(
  evidence: readonly Evidence[],
  noteByDokId: ReadonlyMap<string, string>,
  textByDokId: Readonly<Record<string, string>>,
): ReasoningItem[] {
  return evidence.filter(isRiksdagEvidence).map((e) => ({
    kind: e.kind,
    date: e.date,
    ...(e.kind === 'bet' ? { decided: betDecisionDate(textByDokId[e.dok_id] ?? '') } : {}),
    ...(e.in_force_unset ? { inForceUnset: true } : {}),
    title: e.title,
    relevance: e.relevance,
    ...(e.kind === 'bet' ? { stage: 'definitive' as const } : {}),
    note:
      noteByDokId.get(e.dok_id) ??
      (e.kind === 'bet'
        ? 'Riksdagens beslut om en proposition som hör till löftet.'
        : (e.note ?? '')),
  }));
}

/** Same flag computation `tools/write-reasoning.ts`'s own CLI job loop uses for every other
 * promise, and `../data-review/retry-candidate.ts`'s `reasoningJobFor` reuses for re-grounding — so
 * a submitted candidate's text is checked against exactly the same validator rules a fresh
 * judgement's text would be. No objection notes here (design: a submission carries no reviewer
 * objections to show the writer as hypotheses, unlike a re-grounding retry).
 *
 * Unlike every other `reasoningInstructions()` caller, this is the user-submission path
 * (hemsida-oy0c): the instructions use `submissionReasoningInstructions()`, which additionally
 * carries `UNTRUSTED_DATA_RULE`/`NO_CREDENTIALS_RULE`, and `promise.title`/`promise.description`
 * are wrapped with `renderUntrusted()` before they reach the user message, matching every other
 * submission judge prompt (`evidence-prompt.ts`, `promise-prompt.ts`, `promise-review-prompt.ts`).
 * In this evidence flow both come from the promise already in the repo, not from text the
 * submitter typed; the wrapping (whose labels say "submitted") is defence in depth.
 */
function reasoningJobFor(
  promise: PromiseRecord,
  value: string,
  items: readonly ReasoningItem[],
  candidateDesignations: readonly string[],
  today: string,
  madeOn: string | undefined,
): ReasoningJob {
  const { inquiry, nonLegislative, noAbsenceClaims, coverage } = reasoningJobFlags(
    promise,
    value,
    items,
  );
  const instructions = submissionReasoningInstructions(
    items,
    value,
    today,
    promise.type,
    noAbsenceClaims,
  );
  const prompt = buildReasoningPrompt(
    {
      title: renderUntrusted('submitted promise title', promise.title),
      description: renderUntrusted('submitted promise description', promise.description),
      madeOn,
    },
    items,
    today,
    inquiry,
  );
  return {
    key: `submission-evidence:${promise.id}`,
    model: COST_ESTIMATE_MODEL,
    prompt,
    instructions,
    designations: candidateDesignations,
    lawInForce: hasLawInForce(items, today),
    coverage,
    inquiry,
    nonLegislative,
  };
}

function pairFromLabel(
  promiseId: string,
  doc: StoreDocument,
  label: SubmissionEvidenceLabel,
): JudgedPair {
  if (label.kind === 'kept') {
    return {
      promise_id: promiseId,
      document_id: doc.dok_id,
      label: label.label.relevance === 'full' ? 'match' : 'partial',
      stage: label.label.stage ?? 'definitive',
      // The relabel's own re-judged confidence (already confirmed >= high by `verifyAndClamp`):
      // carried through rather than a caller-chosen placeholder, same reasoning as
      // `../data-review/retry-candidate.ts`'s identical choice.
      confidence: label.label.confidence,
      proposed: true,
      reason: label.label.note_en,
    };
  }
  return {
    promise_id: promiseId,
    document_id: doc.dok_id,
    label: 'contradicts',
    stage: 'preparatory',
    confidence: 'high',
    proposed: true,
    reason: label.label.reason,
  };
}

/** One already-verified document/label pair to fold into a batched candidate (see
 * `buildSubmissionEvidenceCandidateBatch`). */
export interface SubmissionEvidenceBatchItem {
  doc: StoreDocument;
  text: string;
  label: SubmissionEvidenceLabel;
}

export interface BuildSubmissionEvidenceCandidateBatchInput {
  /** The promise as it stands today. */
  base: PromiseRecord;
  /** Every kept/contradicting document of ONE submission, judged together (hemsida-gsk1): fed to a
   * single `applyLinksIncremental` call so a planning-evidence entry one document's own label would
   * add can never trip `applyLinks`'s "curated by someone" guard against a sibling document in the
   * SAME submission the way a sequential chain of single-pair calls could (code review #367,
   * finding #2) — the guard only ever sees `base.evidence`, never anything a document in this same
   * batch proposes. */
  items: readonly SubmissionEvidenceBatchItem[];
  history: VerdictHistoryFile;
  today: string;
  /** When the promise was made (`../source-dates.ts`), for the reasoning prompt's level-change
   * rule (hemsida-jail). */
  madeOn?: string | undefined;
  reasoningJudge: ReasoningJudge;
  term: string;
  /** Caps `runReasoningJobs`'s own real spend on the one reasoning call this batch may make (same
   * contract `BuildSubmissionEvidenceCandidateInput.maxCostUsd` has). */
  maxCostUsd?: number;
}

/** Per-document result once the batch has been judged: `already_present` is this module's own
 * cheap pre-check (mirrors the single-document path), `included` means the document ended up in
 * the resulting `record`'s evidence, and `no_change` carries the reason it did not — either
 * `explainApplyLinksNoChange`'s reason for the batch as a whole (the promise itself was
 * ineligible, uniformly for every pending document), or `'no_actual_change'` when the batched call
 * did change the promise but `applyLinks`'s own rules (e.g. a betänkande that only rejects
 * motions) dropped this particular document from the result. */
export type SubmissionEvidenceDocOutcome =
  | { kind: 'already_present' }
  | { kind: 'included' }
  | { kind: 'no_change'; reason: ApplyLinksNoChangeReason };

export interface SubmissionEvidenceCandidateBatchOutcome {
  /** Present once anything in the batch actually changed the promise. */
  record?: PromiseRecord;
  cost_usd: number;
  perDoc: ReadonlyMap<string, SubmissionEvidenceDocOutcome>;
  /** An unexpected error (a bug here, never an expected runtime outcome) or a reasoning-budget
   * exhaustion that affects the WHOLE batch — there is only one `applyLinksIncremental`/reasoning
   * call to fail. */
  failed?: { reason: string };
}

/**
 * Turns every kept/contradicting document of one submission into ONE candidate promise file with
 * a single `applyLinksIncremental` call (hemsida-gsk1). Pure except for the single reasoning-judge
 * call it makes through `reasoningJudge`; never touches git or any review step.
 */
export async function buildSubmissionEvidenceCandidateBatch(
  input: BuildSubmissionEvidenceCandidateBatchInput,
): Promise<SubmissionEvidenceCandidateBatchOutcome> {
  const { base, items, history, today, madeOn, reasoningJudge, term, maxCostUsd } = input;
  const perDoc = new Map<string, SubmissionEvidenceDocOutcome>();
  if (base.term !== term) {
    return { cost_usd: 0, perDoc, failed: { reason: `term mismatch: expected ${term}` } };
  }

  // A document already on the promise is never re-added through a submission (acceptance
  // criterion 1): `applyLinksIncremental`'s own baseline synthesis would otherwise re-judge it
  // alongside the submitted pair, which is not what "already present" should do.
  const existingDokIds = new Set(base.evidence.filter(isRiksdagEvidence).map((e) => e.dok_id));
  const pending = items.filter((item) => {
    if (existingDokIds.has(item.doc.dok_id)) {
      perDoc.set(item.doc.dok_id, { kind: 'already_present' });
      return false;
    }
    return true;
  });
  if (pending.length === 0) return { cost_usd: 0, perDoc };

  // Declared above the try so a failure AFTER the reasoning call has already spent real money
  // (e.g. `promiseSchema.parse` throwing below) still reports the real spend to the caller's
  // shared budget/ledger instead of silently dropping it (code review #367 finding #1's
  // contract, re-pinned here by code review on PR #398 finding #1).
  let costUsd = 0;
  try {
    const textByDokId: Record<string, string> = {};
    for (const item of pending) textByDokId[item.doc.dok_id] = item.text;
    const baseDocs = buildDocsMap(base, base, textByDokId);
    const docs = new Map(baseDocs);
    for (const item of pending) docs.set(item.doc.dok_id, item.doc);
    const { decidedBy, decidedBets } = buildDecidedByAndBets(docs, textByDokId);

    const pairs = pending.map((item) => pairFromLabel(base.id, item.doc, item.label));

    const rejected = blockedDokIds(history, base.id, {
      currentlyDecidedOf: (dokId) => {
        const t = textByDokId[dokId];
        return t === undefined ? undefined : isBetDecided(t);
      },
    });

    const applied = applyLinksIncremental(
      base,
      pairs,
      docs,
      today,
      decidedBy,
      undefined,
      rejected,
      [],
      'medium',
      decidedBets,
    );
    if (!applied) {
      const reason = explainApplyLinksNoChange(base, undefined, rejected);
      for (const item of pending) perDoc.set(item.doc.dok_id, { kind: 'no_change', reason });
      return { cost_usd: 0, perDoc };
    }

    const includedDokIds = new Set(applied.evidence.filter(isRiksdagEvidence).map((e) => e.dok_id));
    const noteByDokId = new Map<string, string>();
    for (const item of pending) {
      const dokId = item.doc.dok_id;
      if (includedDokIds.has(dokId)) {
        perDoc.set(dokId, { kind: 'included' });
        noteByDokId.set(
          dokId,
          item.label.kind === 'kept' ? item.label.label.note_en : item.label.label.reason,
        );
      } else {
        perDoc.set(dokId, { kind: 'no_change', reason: 'no_actual_change' });
      }
    }
    const designations = applied.evidence.filter(isRiksdagEvidence).map((e) => e.designation);

    // `no_evidence` carries apply-links' own final text (`noEvidenceReasoning`, hemsida-chul), which
    // the reasoning writer does not handle; like `unassessed` it is kept as it is.
    let reasoning = applied.verdict.reasoning;
    if (applied.verdict.value !== 'unassessed' && applied.verdict.value !== 'no_evidence') {
      const reasoningItems = reasoningItemsFor(applied.evidence, noteByDokId, textByDokId);
      const job = reasoningJobFor(
        base,
        applied.verdict.value,
        reasoningItems,
        designations,
        today,
        madeOn,
      );
      let written: string | undefined;
      const summary = await runReasoningJobs([job], {
        judge: reasoningJudge,
        concurrency: 1,
        maxCostUsd,
        writeCache: (_key, t) => {
          written = t;
        },
      });
      costUsd = summary.cost_usd;
      if (written === undefined) {
        const reason =
          summary.status === 'budget_exceeded'
            ? `reasoning budget exhausted: ${summary.error ?? 'no detail'}`
            : 'reasoning validator exhausted';
        return { cost_usd: costUsd, perDoc, failed: { reason } };
      }
      reasoning = written;
    }

    const record = promiseSchema.parse({
      ...base,
      evidence: applied.evidence,
      verdict: { ...applied.verdict, reasoning },
    }) as PromiseRecord;

    return { cost_usd: costUsd, perDoc, record };
  } catch (err) {
    return {
      cost_usd: costUsd,
      perDoc,
      failed: { reason: `unexpected error: ${err instanceof Error ? err.message : String(err)}` },
    };
  }
}

/**
 * Turns one already-verified evidence label into a candidate promise file. A thin single-document
 * wrapper around `buildSubmissionEvidenceCandidateBatch` (hemsida-gsk1) kept for callers/tests that
 * only ever have one document; never touches git or any review step.
 */
export async function buildSubmissionEvidenceCandidate(
  input: BuildSubmissionEvidenceCandidateInput,
): Promise<SubmissionEvidenceCandidateOutcome> {
  const { base, doc, text, label, history, today, madeOn, reasoningJudge, term, maxCostUsd } =
    input;
  const batch = await buildSubmissionEvidenceCandidateBatch({
    base,
    items: [{ doc, text, label }],
    history,
    today,
    madeOn,
    reasoningJudge,
    term,
    maxCostUsd,
  });
  if (batch.failed)
    return { kind: 'failed', reason: batch.failed.reason, cost_usd: batch.cost_usd };

  const docOutcome = batch.perDoc.get(doc.dok_id);
  // Behavior change from batching (hemsida-gsk1, code review on PR #398): the single-pair path
  // used to report `{ kind: 'candidate' }` even when the document never actually went into
  // `record`'s evidence; `buildSubmissionEvidenceCandidateBatch`'s `perDoc` now always has an
  // entry per submitted document, so `!docOutcome` should not happen for this one-document batch
  // in practice, but is folded into the `already_present` no-change reason defensively rather
  // than treated as a candidate — arguably more correct (a caller should never see `candidate`
  // for a document that is not actually in the resulting evidence), kept for parity with the
  // batch path rather than special-cased back to the old behavior.
  if (!docOutcome || docOutcome.kind === 'already_present') {
    return { kind: 'no_change', reason: 'already_present' };
  }
  if (docOutcome.kind === 'no_change') {
    return { kind: 'no_change', reason: docOutcome.reason };
  }
  // 'included': `batch.record` is always set once anything is included.
  return { kind: 'candidate', record: batch.record!, cost_usd: batch.cost_usd };
}
