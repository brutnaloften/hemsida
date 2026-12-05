/**
 * Steps (b) and (c) of re-grounding (epic hemsida-rbfg, R-1, R-2 i/ii/vii): turn a `RelabelResult`
 * (hemsida-rbfg.3's billed RELABEL call, already run and verified by the caller) into a candidate
 * promise file. Evidence and verdict come from `applyLinksIncremental`'s own deterministic rules
 * applied to the BASE promise — the model never picks a verdict, `buildCandidate` only decides which
 * of the head's own documents the retry keeps; the Swedish reasoning is written through
 * `write-reasoning.ts`'s existing prompt and validator. No git, no review here (hemsida-rbfg.5).
 *
 * Every structural guarantee this module makes is an ASSERTION, not a hope: `assertInvariant` throws
 * on violation, and `buildCandidate`'s own top-level try/catch turns any such throw (a bug in this
 * module, never an expected runtime outcome) into `{ kind: 'failed', ... }` rather than letting one
 * bad promise crash a whole batch run.
 */
import {
  applyLinksIncremental,
  verdictProgressRank,
  type JudgedPair,
  type StoreDocument,
} from '../apply-links.ts';
import { addDecisions, isBetDecided } from '../decided-by.ts';
import {
  isRiksdagEvidence,
  promiseSchema,
  type Evidence,
  type PromiseRecord,
  type RiksdagEvidence,
} from '../schema.ts';
import {
  buildReasoningPrompt,
  hasLawInForce,
  reasoningInstructions,
  runReasoningJobs,
  type ReasoningItem,
  type ReasoningJob,
  type ReasoningJudge,
} from '../write-reasoning.ts';
import { diffEvidence } from './context.ts';
import { blockedDokIds, type VerdictHistoryFile } from './history.ts';
import type { FindingCategory } from './types.ts';
import type { RelabelObjection, RelabelResult } from './types.ts';

/** No real per-token invoice is computed here for the `claude`/`fake` judge kinds; this is only the
 * fallback model id `estimateReasoningCostUsd` prices a pre-send/accounting estimate against when the
 * judge itself reports no real cost (see `write-reasoning.ts`'s own doc comments on that estimate). */
const COST_ESTIMATE_MODEL = 'claude-sonnet-5-5';

/** The `RelabelObjection` categories `write-reasoning`'s prompt is shown as a hypothesis (design
 * R-2ii): only the categories about the REASONING TEXT itself, never an evidence-shape category like
 * `planned_not_decided` (which the relabel/apply-links steps already handle structurally). */
const REASONING_OBJECTION_CATEGORIES: ReadonlySet<FindingCategory> = new Set([
  'false_absence_claim',
  'unit_error',
  'false_decision_claim',
]);

/** Riksdag document kinds `applyLinks`'s own pipeline ever turns a judged pair into evidence for
 * (`PAIRABLE_KINDS` in `./context.ts`'s sibling, `apply-links.ts`'s `synthesizeBaselinePairs`); `sfs`,
 * `mot` and `skr` evidence is never built from a `StoreDocument` and is left untouched either way. */
const PAIRABLE_KINDS: ReadonlySet<string> = new Set(['dir', 'sou', 'ds', 'prop', 'bet']);

/** The exact inverse of `apply-links.ts`'s `designationOf`, so a `StoreDocument` synthesized from a
 * `RiksdagEvidence` entry's own `designation` string round-trips through it unchanged. */
const DESIGNATION_PREFIX: Readonly<Record<string, string>> = {
  prop: 'Prop. ',
  bet: 'Bet. ',
  dir: 'Dir. ',
  sou: 'SOU ',
  ds: 'Ds ',
};

export function parseDesignation(
  kind: string,
  designation: string,
): { rm: string; beteckning: string } {
  const prefix = DESIGNATION_PREFIX[kind];
  if (!prefix || !designation.startsWith(prefix)) {
    throw new Error(`cannot parse designation "${designation}" for kind ${kind}`);
  }
  const rest = designation.slice(prefix.length);
  const idx = rest.indexOf(':');
  if (idx === -1) {
    throw new Error(`cannot parse designation "${designation}" for kind ${kind}: missing ':'`);
  }
  return { rm: rest.slice(0, idx), beteckning: rest.slice(idx + 1) };
}

/** `StoreDocument`s synthesized from every one of `head`'s own `RiksdagEvidence` entries of a
 * pairable kind (design: "the head's own evidence entries ... plus the cached text start"), so
 * `applyLinksIncremental` can resolve a deciding betänkande (`decidedBy`) for a document that is not
 * itself a relabel candidate, same as `apply-links.ts`'s CLI does from its own document store. */
function buildDocsMap(
  head: PromiseRecord,
  textByDokId: Readonly<Record<string, string>>,
): Map<string, StoreDocument> {
  const docs = new Map<string, StoreDocument>();
  for (const e of head.evidence.filter(isRiksdagEvidence)) {
    if (!PAIRABLE_KINDS.has(e.kind)) continue;
    const { rm, beteckning } = parseDesignation(e.kind, e.designation);
    docs.set(e.dok_id, {
      dok_id: e.dok_id,
      doktyp: e.kind,
      rm,
      beteckning,
      titel: e.title,
      datum: e.date,
      url: e.url,
      text: textByDokId[e.dok_id]?.slice(0, 600),
    });
  }
  return docs;
}

/** `decidedBy` (proposition -> deciding betänkanden) and `decidedBets` (betänkande dok_ids with a
 * real recorded decision), both from each bet's own cached text — same source and the same two
 * functions (`addDecisions`, `isBetDecided`) `apply-links.ts`'s CLI reads straight off disk for. A
 * bet with no cached text at all is treated as unknown (never "decided"), the same conservative
 * default `decidedBets` being merely absent already gives every other caller. */
function buildDecidedByAndBets(
  docs: ReadonlyMap<string, StoreDocument>,
  textByDokId: Readonly<Record<string, string>>,
): { decidedBy: Map<string, string[]>; decidedBets: Set<string> } {
  const decidedBy = new Map<string, string[]>();
  const decidedBets = new Set<string>();
  for (const doc of docs.values()) {
    if (doc.doktyp !== 'bet') continue;
    const text = textByDokId[doc.dok_id];
    if (text === undefined) continue;
    addDecisions(decidedBy, doc.dok_id, text);
    if (isBetDecided(text)) decidedBets.add(doc.dok_id);
  }
  return { decidedBy, decidedBets };
}

const RELEVANCE_RANK: Readonly<Record<RiksdagEvidence['relevance'], number>> = {
  contradicts: 0,
  partial: 1,
  full: 2,
};

function assertInvariant(condition: boolean, message: string): void {
  if (!condition) throw new Error(`re-grounding invariant violated: ${message}`);
}

/**
 * Design R-2i/R-2vii, asserted rather than merely hoped for: every candidate Riksdag evidence
 * dok_id was either already on `base` or was part of what `head` added over `base` (never a document
 * this retry invented); no candidate relevance for a shared dok_id exceeds `head`'s own relevance for
 * it; no `sfs` entry is present that was not already on `base` (this bead never passes `sfs` to
 * `applyLinksIncremental`, so none should ever appear, but the check is explicit rather than implicit
 * in that omission); and the candidate's verdict never outranks `head`'s own verdict
 * (`verdictProgressRank`, the same ordering `isDowngrade` uses).
 */
export function assertCandidateInvariants(
  base: PromiseRecord,
  head: PromiseRecord,
  candidateEvidence: readonly Evidence[],
  candidateVerdictValue: string,
): void {
  const baseRiksdagIds = new Set(base.evidence.filter(isRiksdagEvidence).map((e) => e.dok_id));
  const headAddedIds = new Set(
    diffEvidence(base.evidence, head.evidence)
      .added.filter(isRiksdagEvidence)
      .map((e) => e.dok_id),
  );
  const headByDokId = new Map(head.evidence.filter(isRiksdagEvidence).map((e) => [e.dok_id, e]));
  const baseSfsIds = new Set(
    base.evidence
      .filter(isRiksdagEvidence)
      .filter((e) => e.kind === 'sfs')
      .map((e) => e.dok_id),
  );

  for (const e of candidateEvidence.filter(isRiksdagEvidence)) {
    assertInvariant(
      baseRiksdagIds.has(e.dok_id) || headAddedIds.has(e.dok_id),
      `${e.dok_id} is neither on base nor among head's added documents`,
    );
    const headEntry = headByDokId.get(e.dok_id);
    if (headEntry) {
      assertInvariant(
        RELEVANCE_RANK[e.relevance] <= RELEVANCE_RANK[headEntry.relevance],
        `${e.dok_id} relevance ${e.relevance} exceeds head's ${headEntry.relevance}`,
      );
    }
    if (e.kind === 'sfs') {
      assertInvariant(baseSfsIds.has(e.dok_id), `${e.dok_id} is an sfs entry not already on base`);
    }
  }
  assertInvariant(
    verdictProgressRank(candidateVerdictValue) <= verdictProgressRank(head.verdict.value),
    `candidate verdict ${candidateVerdictValue} outranks head's ${head.verdict.value}`,
  );
}

/** A stable identity for comparing two Riksdag evidence lists "as a set": dok_id and relevance only
 * (not note/votes/figures, which the candidate's freshly-built entries never carry anyway). */
function riksdagSignature(evidence: readonly Evidence[]): string {
  return JSON.stringify(
    evidence
      .filter(isRiksdagEvidence)
      .map((e) => [e.dok_id, e.relevance] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

export interface DroppedCandidateDocument {
  dok_id: string;
  designation: string;
  reason: string;
}

export type CandidateOutcome =
  | {
      kind: 'candidate';
      record: PromiseRecord;
      dropped: DroppedCandidateDocument[];
      cost_usd: number;
    }
  | { kind: 'same_as_base' }
  | { kind: 'same_as_head' }
  | { kind: 'failed'; reason: string; cost_usd: number };

export interface BuildCandidateInput {
  /** The promise before the pipeline run touched it; always exists for a retry (R-3 eligibility). */
  base: PromiseRecord;
  /** The promise as the pipeline proposed it (what the review flagged). */
  head: PromiseRecord;
  /** The already-run, already-verified RELABEL result (`./retry-judge.ts`'s `verifyAndClamp`). */
  relabel: RelabelResult;
  /** Cached document text keyed by dok_id (the same text shown to the relabel/reviewer, `./context.ts`'s
   * `rawTextByDokId` shape), covering at minimum every Riksdag document on `head`. A missing entry is
   * unknown, never treated as "not a bet" or "not a skrivelse". */
  textByDokId: Readonly<Record<string, string>>;
  history: VerdictHistoryFile;
  today: string;
  reasoningJudge: ReasoningJudge;
  /** Hard findings from the first pass and any earlier retry attempt's blind review, shown to the
   * reasoning writer as hypotheses only for the reasoning-text categories (design R-2ii). */
  objections: readonly RelabelObjection[];
  term: string;
}

/**
 * The objection sentences shown to the reasoning writer as hypotheses (design R-2ii): one per
 * objection whose category is about the reasoning TEXT itself (`false_absence_claim`, `unit_error`,
 * `false_decision_claim`); any other category (an evidence-shape finding `applyLinksIncremental`
 * already resolved structurally) produces no sentence here. Exported so a test can check which
 * categories do and do not surface a note without needing the whole reasoning pipeline.
 */
export function buildObjectionNotes(objections: readonly RelabelObjection[]): string[] {
  return objections
    .filter((o) => REASONING_OBJECTION_CATEGORIES.has(o.category))
    .map(
      (o) =>
        `En oberoende granskare invände mot den tidigare motiveringen: ${o.detail}. Kontrollera mot dokumenten; invändningen kan vara fel.`,
    );
}

/** Builds the Swedish reasoning prompt instructions the same way `write-reasoning.ts`'s own CLI job
 * loop does for a given promise/verdict/evidence, so a re-grounded candidate's text is checked by
 * exactly the same rules a fresh judgement's text would be. */
function reasoningJobFor(
  promise: PromiseRecord,
  value: string,
  items: readonly ReasoningItem[],
  candidateDesignations: readonly string[],
  objections: readonly RelabelObjection[],
  today: string,
): ReasoningJob {
  const manifesto = (promise.source as { id?: string }).id !== 'tidoavtalet';
  const hasSfs = items.some((i) => i.kind === 'sfs');
  const inquiry = promise.type === 'inquiry' && value !== 'in_progress';
  const nonLegislative = manifesto && value === 'in_progress' && !hasSfs;
  const noAbsenceClaims = manifesto && !hasSfs;
  const coverage = value === 'partially_fulfilled' ? ('partial' as const) : undefined;
  const instructions = reasoningInstructions(items, value, today, promise.type, noAbsenceClaims);
  const basePrompt = buildReasoningPrompt(promise, items, today, inquiry);
  const objectionNotes = buildObjectionNotes(objections);
  const prompt =
    objectionNotes.length > 0 ? `${basePrompt}\n\n${objectionNotes.join('\n')}` : basePrompt;
  return {
    key: `retry-candidate:${promise.id}`,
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

/** Builds the `ReasoningItem[]` for the candidate's own evidence, the same shape
 * `tools/write-reasoning.ts`'s CLI job loop builds: a bet's note falls back to the standard "Riksdagens
 * beslut" sentence only when the relabel never judged it directly (it decided a linked proposition and
 * was carried over from `base`/`head` rather than being one of the retry's own candidates). */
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

/**
 * Turns an already-run, already-verified `RelabelResult` into a candidate promise file (design R-1
 * steps b/c). Pure except for the single reasoning-judge call(s) it makes through `reasoningJudge`;
 * never touches git or any review step (hemsida-rbfg.5 owns both).
 */
export async function buildCandidate(input: BuildCandidateInput): Promise<CandidateOutcome> {
  const { base, head, relabel, textByDokId, history, today, reasoningJudge, objections, term } =
    input;
  if (base.term !== term || head.term !== term) {
    return { kind: 'failed', reason: `term mismatch: expected ${term}`, cost_usd: 0 };
  }
  let costUsd = 0;
  try {
    const docs = buildDocsMap(head, textByDokId);
    const { decidedBy, decidedBets } = buildDecidedByAndBets(docs, textByDokId);

    const pairs: JudgedPair[] = relabel.kept.map((k) => ({
      promise_id: base.id,
      document_id: k.dok_id,
      label: k.relevance === 'full' ? ('match' as const) : ('partial' as const),
      stage: k.stage ?? 'definitive',
      // KeptRelabelDocument does not carry the model's raw confidence (verifyAndClamp already
      // dropped anything below the relabel's own minimum confidence); `medium` is a deliberately
      // conservative floor that never lets a kept document claim more than that minimum, since
      // claiming `high` unconditionally could wrongly let an inquiry promise reach `fulfilled`
      // (applyInquiry only counts a `match` at `high` confidence) on a document the model only
      // rated `medium`.
      confidence: 'medium',
      proposed: true,
      reason: k.note_en,
    }));

    // A document the history already blocked for this promise (a reviewer-revert entry) can never
    // come back through a retry, same as `apply-links.ts`'s CLI feeds `rejected-candidates.json`
    // plus the verdict history into `applyLinksIncremental` together.
    const rejected = blockedDokIds(history, base.id, {
      currentlyDecidedOf: (dokId) => {
        const text = textByDokId[dokId];
        return text === undefined ? undefined : isBetDecided(text);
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
    if (!applied) return { kind: 'same_as_base' };

    assertCandidateInvariants(base, head, applied.evidence, applied.verdict.value);

    const noteByDokId = new Map(relabel.kept.map((k) => [k.dok_id, k.note_en]));
    const designations = applied.evidence.filter(isRiksdagEvidence).map((e) => e.designation);

    let reasoning = applied.verdict.reasoning;
    if (applied.verdict.value !== 'unassessed') {
      const items = reasoningItemsFor(applied.evidence, noteByDokId);
      const job = reasoningJobFor(
        base,
        applied.verdict.value,
        items,
        designations,
        objections,
        today,
      );
      let written: string | undefined;
      const summary = await runReasoningJobs([job], {
        judge: reasoningJudge,
        concurrency: 1,
        writeCache: (_key, text) => {
          written = text;
        },
      });
      costUsd = summary.cost_usd;
      if (written === undefined) {
        return { kind: 'failed', reason: 'reasoning validator exhausted', cost_usd: costUsd };
      }
      // Never write apply-links' own mechanical placeholder sentence into a candidate: by this
      // point the text is either validated model reasoning, or the whole attempt has already
      // failed above.
      reasoning = written;
    }

    const record = promiseSchema.parse({
      ...base,
      evidence: applied.evidence,
      verdict: { ...applied.verdict, reasoning },
    }) as PromiseRecord;

    const dropped: DroppedCandidateDocument[] = [...relabel.dropped, ...relabel.contradicts].map(
      (d) => {
        const headEntry = head.evidence
          .filter(isRiksdagEvidence)
          .find((e) => e.dok_id === d.dok_id);
        return {
          dok_id: d.dok_id,
          designation: headEntry?.designation ?? d.dok_id,
          reason: d.reason,
        };
      },
    );

    const sameEvidence = riksdagSignature(record.evidence) === riksdagSignature(head.evidence);
    const sameVerdict = record.verdict.value === head.verdict.value;
    const sameReasoning = record.verdict.reasoning === head.verdict.reasoning;
    if (sameEvidence && sameVerdict && sameReasoning) return { kind: 'same_as_head' };

    return { kind: 'candidate', record, dropped, cost_usd: costUsd };
  } catch (err) {
    return {
      kind: 'failed',
      reason: err instanceof Error ? err.message : String(err),
      cost_usd: costUsd,
    };
  }
}
