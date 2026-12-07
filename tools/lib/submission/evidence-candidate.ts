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
import { isBetDecided } from '../decided-by.ts';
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
  /** The document's full fetched text, the same text `./evidence-draft.ts` verified the quote
   * against. */
  text: string;
  label: SubmissionEvidenceLabel;
  history: VerdictHistoryFile;
  today: string;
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
): ReasoningItem[] {
  return evidence.filter(isRiksdagEvidence).map((e) => ({
    kind: e.kind,
    date: e.date,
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
 */
function reasoningJobFor(
  promise: PromiseRecord,
  value: string,
  items: readonly ReasoningItem[],
  candidateDesignations: readonly string[],
  today: string,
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

/**
 * Turns one already-verified evidence label into a candidate promise file. Pure except for the
 * single reasoning-judge call it makes through `reasoningJudge`; never touches git or any review
 * step. Any thrown error (a bug in this module, never an expected runtime outcome) is turned into
 * `{ kind: 'failed', ... }` by the top-level try/catch, never a crash.
 */
export async function buildSubmissionEvidenceCandidate(
  input: BuildSubmissionEvidenceCandidateInput,
): Promise<SubmissionEvidenceCandidateOutcome> {
  const { base, doc, text, label, history, today, reasoningJudge, term, maxCostUsd } = input;
  if (base.term !== term) {
    return { kind: 'failed', reason: `term mismatch: expected ${term}`, cost_usd: 0 };
  }

  // A document already on the promise is never re-added through a submission (acceptance
  // criterion 1): `applyLinksIncremental`'s own baseline synthesis would otherwise re-judge it
  // alongside the submitted pair, which is not what "already present" should do.
  const alreadyPresent = base.evidence
    .filter(isRiksdagEvidence)
    .some((e) => e.dok_id === doc.dok_id);
  if (alreadyPresent) return { kind: 'no_change', reason: 'already_present' };

  let costUsd = 0;
  try {
    const textByDokId: Record<string, string> = { [doc.dok_id]: text };
    const baseDocs = buildDocsMap(base, base, textByDokId);
    const docs = new Map(baseDocs);
    docs.set(doc.dok_id, doc);
    const { decidedBy, decidedBets } = buildDecidedByAndBets(docs, textByDokId);

    const pair = pairFromLabel(base.id, doc, label);

    const rejected = blockedDokIds(history, base.id, {
      currentlyDecidedOf: (dokId) => {
        const t = textByDokId[dokId];
        return t === undefined ? undefined : isBetDecided(t);
      },
    });

    const applied = applyLinksIncremental(
      base,
      [pair],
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
      return { kind: 'no_change', reason: explainApplyLinksNoChange(base, undefined, rejected) };
    }

    const noteByDokId = new Map([
      [doc.dok_id, label.kind === 'kept' ? label.label.note_en : label.label.reason],
    ]);
    const designations = applied.evidence.filter(isRiksdagEvidence).map((e) => e.designation);

    let reasoning = applied.verdict.reasoning;
    if (applied.verdict.value !== 'unassessed') {
      const items = reasoningItemsFor(applied.evidence, noteByDokId);
      const job = reasoningJobFor(base, applied.verdict.value, items, designations, today);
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
        return { kind: 'failed', reason, cost_usd: costUsd };
      }
      reasoning = written;
    }

    const record = promiseSchema.parse({
      ...base,
      evidence: applied.evidence,
      verdict: { ...applied.verdict, reasoning },
    }) as PromiseRecord;

    return { kind: 'candidate', record, cost_usd: costUsd };
  } catch (err) {
    return {
      kind: 'failed',
      reason: `unexpected error: ${err instanceof Error ? err.message : String(err)}`,
      cost_usd: costUsd,
    };
  }
}
