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
import { addDecisions, betDecisionDate, isBetDecided } from '../decided-by.ts';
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
  reasoningJobFlags,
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

/** `StoreDocument`s synthesized from `base`'s AND `head`'s own `RiksdagEvidence` entries together
 * (head's entry wins when both have one for the same dok_id), so `applyLinksIncremental` can resolve
 * a deciding betänkande (`decidedBy`) for a document that is not itself a relabel candidate, same as
 * `apply-links.ts`'s CLI does from its own document store.
 *
 * Covering `base` too (not head alone) matters for a reason that has nothing to do with the retry's
 * own candidates (code review round 2 on this bead): `applyLinksIncremental`'s baseline synthesis
 * (`synthesizeBaselinePairs`, `apply-links.ts`) only produces a pair for a `base` document that
 * resolves in `docs` — one it CANNOT resolve is treated as "unjudged this run" and carried through
 * `applyLinks`'s own passthrough UNCHANGED, at whatever relevance it had on `base`, regardless of
 * whether `head` still carries it at all. A document `head` removed entirely relative to `base`
 * (never in `head.evidence`, so never in the old head-only `docs`) would otherwise be invisible to
 * the baseline synthesis and resurface in the candidate exactly as it was on `base` — e.g. an
 * inquiry's directive head's own pipeline run dropped, silently reappearing and driving the
 * candidate back to `fulfilled` regardless of what `head` actually decided. Building `docs` from
 * both sides lets the baseline synthesis see and correctly re-judge every `base` document too, so
 * nothing outside the retry's own scope can resurface purely through an unresolved docs lookup.
 *
 * Exported for `tools/lib/submission/evidence-candidate.ts` (epic hemsida-fngu, design S-3): the
 * evidence-submission candidate builder reuses this exact synthesis rather than re-implementing it,
 * passing the same promise as both `base` and `head` (it has no separate "head" of its own). */
export function buildDocsMap(
  base: PromiseRecord,
  head: PromiseRecord,
  textByDokId: Readonly<Record<string, string>>,
): Map<string, StoreDocument> {
  const docs = new Map<string, StoreDocument>();
  for (const e of [...base.evidence, ...head.evidence].filter(isRiksdagEvidence)) {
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
/** Exported for `tools/lib/submission/evidence-candidate.ts` (epic hemsida-fngu, design S-3). */
export function buildDecidedByAndBets(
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
/** The only verdict values `applyLinks`/`applyInquiry` (and therefore a candidate built from them)
 * ever produce. A candidate verdict outside this set is never legitimate, and `verdictProgressRank`
 * alone cannot catch it (an unranked value, e.g. `broken` or a typo, ranks as `unassessed` — "fails
 * open" against a head at a higher rank, code review round 1 on this bead: a value the ranking table
 * does not know about must be rejected outright, not silently treated as the lowest rank). */
const RANKED_VERDICT_VALUES: ReadonlySet<string> = new Set([
  'unassessed',
  // Set by applyLinks for documents that do not qualify (hemsida-chul); ranks as unassessed (0).
  'no_evidence',
  'in_progress',
  'partially_fulfilled',
  'fulfilled',
]);

export function assertCandidateInvariants(
  base: PromiseRecord,
  head: PromiseRecord,
  candidateEvidence: readonly Evidence[],
  candidateVerdictValue: string,
): void {
  const baseByDokId = new Map(base.evidence.filter(isRiksdagEvidence).map((e) => [e.dok_id, e]));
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
      baseByDokId.has(e.dok_id) || headAddedIds.has(e.dok_id),
      `${e.dok_id} is neither on base nor among head's added documents`,
    );
    // The relevance ceiling is head's own relevance when head carries the document; when it does
    // not (the document is only on base, untouched by this retry at all), the ceiling is base's own
    // relevance instead (code review round 1 on this bead: a document head dropped entirely must
    // not be a loophole for the candidate to raise it past what EITHER base or head ever claimed).
    const ceilingEntry = headByDokId.get(e.dok_id) ?? baseByDokId.get(e.dok_id);
    if (ceilingEntry) {
      assertInvariant(
        RELEVANCE_RANK[e.relevance] <= RELEVANCE_RANK[ceilingEntry.relevance],
        `${e.dok_id} relevance ${e.relevance} exceeds the ceiling ${ceilingEntry.relevance}`,
      );
    }
    if (e.kind === 'sfs') {
      assertInvariant(baseSfsIds.has(e.dok_id), `${e.dok_id} is an sfs entry not already on base`);
    }
  }
  assertInvariant(
    RANKED_VERDICT_VALUES.has(candidateVerdictValue),
    `candidate verdict ${candidateVerdictValue} is not one of the values applyLinks ever produces`,
  );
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
  /** When the promise was made (`../source-dates.ts`), for the reasoning prompt's level-change
   * rule (hemsida-jail). */
  madeOn?: string | undefined;
  reasoningJudge: ReasoningJudge;
  /** Hard findings from the first pass and any earlier retry attempt's blind review, shown to the
   * reasoning writer as hypotheses only for the reasoning-text categories (design R-2ii). */
  objections: readonly RelabelObjection[];
  term: string;
  /** Caps `runReasoningJobs`'s own real spend on this one reasoning call (design R-5): the writer
   * retries up to 4 times when `reasoningProblems` rejects its text, with no cap of its own unless
   * given one — a caller tracking a shared budget (hemsida-rbfg.5's `runRetries`) MUST pass its own
   * remaining budget here, or four retries at the writer's own pace can spend past what the caller
   * had left and throw on `Budget.record` once the real cost is charged afterward (code review on
   * hemsida-rbfg.5: a writer rejected 3 times against a small cap crashed the whole run instead of
   * reverting the one file). Omitted means unlimited, same as `runReasoningJobs`'s own default —
   * every EXISTING caller of `buildCandidate` keeps today's behaviour unchanged. */
  maxCostUsd?: number;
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
  madeOn: string | undefined,
): ReasoningJob {
  // Same flag computation `tools/write-reasoning.ts`'s own CLI job loop uses for every OTHER
  // promise, so a re-grounded candidate's text is checked against exactly the same validator rules
  // a fresh judgement's text would be (code review round 1 on this bead: a narrower, separately
  // re-derived `coverage` here missed the manifesto-in_progress and unconfirmed-full-law cases).
  const { inquiry, nonLegislative, noAbsenceClaims, coverage } = reasoningJobFlags(
    promise,
    value,
    items,
  );
  const instructions = reasoningInstructions(items, value, today, promise.type, noAbsenceClaims);
  const basePrompt = buildReasoningPrompt({ ...promise, madeOn }, items, today, inquiry);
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

/** Why a head-added document that the relabel did not drop is still missing from the candidate's
 * evidence, naming the `apply-links.ts` rule where it can be told apart. */
function exclusionReason(
  e: RiksdagEvidence,
  rejected: ReadonlySet<string>,
  textByDokId: Readonly<Record<string, string>>,
  decidedBets: ReadonlySet<string>,
): string {
  const prefix = "not present in the candidate's evidence";
  if (rejected.has(e.dok_id)) return `${prefix} (blocked by the verdict history)`;
  if (e.kind === 'sfs') return `${prefix} (re-grounding does not re-judge SFS entries)`;
  if (e.kind === 'bet' && textByDokId[e.dok_id] !== undefined && !decidedBets.has(e.dok_id)) {
    return `${prefix} (the betänkande is not decided yet)`;
  }
  return `${prefix} (an apply-links rule excluded it)`;
}

/** Builds the `ReasoningItem[]` for the candidate's own evidence, the same shape
 * `tools/write-reasoning.ts`'s CLI job loop builds: a bet's note falls back to the standard "Riksdagens
 * beslut" sentence only when the relabel never judged it directly (it decided a linked proposition and
 * was carried over from `base`/`head` rather than being one of the retry's own candidates). */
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

/**
 * Turns an already-run, already-verified `RelabelResult` into a candidate promise file (design R-1
 * steps b/c). Pure except for the single reasoning-judge call(s) it makes through `reasoningJudge`;
 * never touches git or any review step (hemsida-rbfg.5 owns both).
 */
export async function buildCandidate(input: BuildCandidateInput): Promise<CandidateOutcome> {
  const {
    base,
    head,
    relabel,
    textByDokId,
    history,
    today,
    madeOn,
    reasoningJudge,
    objections,
    term,
    maxCostUsd,
  } = input;
  if (base.term !== term || head.term !== term) {
    return { kind: 'failed', reason: `term mismatch: expected ${term}`, cost_usd: 0 };
  }
  let costUsd = 0;
  try {
    const docs = buildDocsMap(base, head, textByDokId);
    const { decidedBy, decidedBets } = buildDecidedByAndBets(docs, textByDokId);
    const headAdded = diffEvidence(base.evidence, head.evidence).added.filter(isRiksdagEvidence);

    const pairs: JudgedPair[] = relabel.kept.map((k) => ({
      promise_id: base.id,
      document_id: k.dok_id,
      label: k.relevance === 'full' ? ('match' as const) : ('partial' as const),
      stage: k.stage ?? 'definitive',
      // The relabel's own re-judged confidence (already confirmed >= its minConfidence by
      // verifyAndClamp): carried through rather than a caller-chosen placeholder, since
      // `applyInquiry` only counts a `match` at `high` confidence — hardcoding a lower value here
      // would systematically block a legitimate inquiry promise from reaching `fulfilled`/
      // `partially_fulfilled` through a re-grounded directive (code review round 1 on this bead).
      confidence: k.confidence,
      proposed: true,
      reason: k.note_en,
    }));

    // A document head added at relevance `contradicts` is never one of the relabel's own candidates
    // (`RelabelCandidate.headRelevance` only ever claims `full`/`partial` — design R-2i: "Motverkar"
    // is its own outcome, not something a retry re-grounds), so it never shows up in any of
    // `relabel`'s own lists at all. Left alone, it would silently vanish from the candidate entirely
    // — a real regression (R-6 "never hidden", R-3's own warning against quietly dropping
    // counter-evidence) — so it is fed back in here as its own `contradicts` pair, unaffected by the
    // relabel either way since a `contradicts` entry never counts toward a verdict (code review
    // round 1 on this bead).
    const headAddedContradicts = headAdded.filter((e) => e.relevance === 'contradicts');
    const contradictsPairs: JudgedPair[] = headAddedContradicts.map((e) => ({
      promise_id: base.id,
      document_id: e.dok_id,
      label: 'contradicts' as const,
      stage: 'preparatory' as const,
      confidence: 'high' as const,
      proposed: true,
      reason: e.note ?? undefined,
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
      [...pairs, ...contradictsPairs],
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

    // `no_evidence` carries apply-links' own final text (`noEvidenceReasoning`, hemsida-chul), which
    // the reasoning writer does not handle; like `unassessed` it is kept as it is.
    let reasoning = applied.verdict.reasoning;
    if (applied.verdict.value !== 'unassessed' && applied.verdict.value !== 'no_evidence') {
      const items = reasoningItemsFor(applied.evidence, noteByDokId, textByDokId);
      const job = reasoningJobFor(
        base,
        applied.verdict.value,
        items,
        designations,
        objections,
        today,
        madeOn,
      );
      let written: string | undefined;
      const summary = await runReasoningJobs([job], {
        judge: reasoningJudge,
        concurrency: 1,
        maxCostUsd,
        writeCache: (_key, text) => {
          written = text;
        },
      });
      costUsd = summary.cost_usd;
      if (written === undefined) {
        // Distinguishes the two distinct reasons `written` can stay unset (code review on
        // hemsida-rbfg.5, once a caller started passing `maxCostUsd`): the writer's own text kept
        // failing `reasoningProblems`, vs the shared budget ran out mid-retry before it ever had a
        // chance to pass. Reporting the latter as "validator exhausted" would be misleading.
        const reason =
          summary.status === 'budget_exceeded'
            ? `reasoning budget exhausted: ${summary.error ?? 'no detail'}`
            : 'reasoning validator exhausted';
        return { kind: 'failed', reason, cost_usd: costUsd };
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

    // `relabel.contradicts` is kept separate from `relabel.dropped` ("dropped because unverifiable"
    // vs "the model now labels this contradicts", design R-2ii's own "never hidden" distinction);
    // the prefix below keeps that distinction visible in the merged list rather than reporting both
    // kinds with an identical-looking reason string.
    const taggedDropped = [
      ...relabel.dropped,
      ...relabel.contradicts.map((d) => ({
        ...d,
        reason: `now labelled contradicts: ${d.reason}`,
      })),
    ];
    const dropped: DroppedCandidateDocument[] = taggedDropped.map((d) => {
      const headEntry = head.evidence.filter(isRiksdagEvidence).find((e) => e.dok_id === d.dok_id);
      return {
        dok_id: d.dok_id,
        designation: headEntry?.designation ?? d.dok_id,
        reason: d.reason,
      };
    });

    // Catch-all (code review round 2 on this bead, minor finding a): a head-added document can
    // still vanish from the candidate's evidence without ever reaching `relabel.dropped`/
    // `relabel.contradicts` — `applyLinksIncremental`'s own rules exclude it for a reason that has
    // nothing to do with the relabel (an undecided bet via `decidedBets`, a betänkande that only
    // rejects motions, a document kind `apply-links.ts` never pairs at all such as `mot`). Design
    // R-6 is "never hidden", so every head-added document missing from the final evidence that
    // `dropped` does not already explain gets a generic entry here rather than disappearing
    // silently.
    //
    // An empty `dropped` list can look surprising when head removed a supporting base document and
    // the verdict did not change: the candidate keeps that document (it starts from base) and only
    // HEAD-ADDED documents that are missing are reported here.
    const candidateRiksdagIds = new Set(
      applied.evidence.filter(isRiksdagEvidence).map((e) => e.dok_id),
    );
    const alreadyReported = new Set(dropped.map((d) => d.dok_id));
    for (const e of headAdded) {
      if (candidateRiksdagIds.has(e.dok_id) || alreadyReported.has(e.dok_id)) continue;
      dropped.push({
        dok_id: e.dok_id,
        designation: e.designation,
        reason: exclusionReason(e, rejected, textByDokId, decidedBets),
      });
    }

    const sameEvidence = riksdagSignature(record.evidence) === riksdagSignature(head.evidence);
    const sameVerdict = record.verdict.value === head.verdict.value;
    const sameReasoning = record.verdict.reasoning === head.verdict.reasoning;
    if (sameEvidence && sameVerdict && sameReasoning) return { kind: 'same_as_head' };

    return { kind: 'candidate', record, dropped, cost_usd: costUsd };
  } catch (err) {
    // Code review round 2 on hemsida-rbfg.6 (PR #350, minor b): tagged distinctly from the
    // function's other `{ kind: 'failed' }` returns above (`'term mismatch: ...'`, `'reasoning
    // validator exhausted'`) — those are EXPECTED, bounded rejections; this catch-all is a genuinely
    // unexpected failure (an invariant violation via `assertInvariant`, or any other thrown error).
    // `./apply.ts`'s `sanitizeRetryStatus` keys off this exact marker to decide what is safe to
    // write verbatim into `verdict-history.json` and what must be collapsed to a generic phrase.
    return {
      kind: 'failed',
      reason: `unexpected error: ${err instanceof Error ? err.message : String(err)}`,
      cost_usd: costUsd,
    };
  }
}
