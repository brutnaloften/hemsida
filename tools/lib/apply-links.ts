/**
 * Step 8 of docs/riksdag-linking.md: turn judged promise/document pairs into `evidence[]` and a
 * verdict on a promise. Pure; tools/apply-links.ts does the file I/O.
 *
 * Rules (deliberately conservative, a model sets the verdict and no human reviews it, so the verdict is tagged `assessedBy: 'ai'`):
 *  - evidence = the pairs the judge proposed (match or partial at the configured confidence)
 *    whose stage is not `background`, skrivelser excluded, one entry per document; `match` becomes relevance `full`, `partial` becomes `partial`;
 *  - the verdict is `in_progress` when the evidence includes a dir, sou, ds or prop, otherwise
 *    the promise gets `no_evidence` (below; a betänkande alone may only reject motions); a lone annual
 *    budget-bill chapter (`Prop. <rm>:1`) never counts by itself (hemsida-1ds7: most such chapters
 *    just continue funding that was already there), only next to another dir/sou/ds/prop, or once it
 *    delivers a law through the SFS step below; and an `outcome` promise never reaches `in_progress`
 *    from Riksdag documents at all (a measured result decides it, see docs/data-model.md);
 *  - `no_evidence` ("documents read, none moves the promise forward", hemsida-chul) instead of
 *    `unassessed` when, in a running term, the promise ends up with Riksdag documents but none of
 *    them qualifies a verdict (a betänkande alone, a lone budget-bill chapter, an outcome promise's
 *    documents, a document that works against it), with a reasoning from `noEvidenceReasoning`; a
 *    promise without Riksdag documents stays `unassessed`. An existing `no_evidence` verdict is kept
 *    until a new supporting planning document or a delivering law arrives (see the guard in
 *    `applyLinks`). Never `broken` (a `contradicts` label is written as `contradicts` evidence,
 *    "Motverkar", but never counts toward a verdict);
 *  - SFS (only when `sfs` is passed, and only for `legislative` promises): the laws reached through the
 *    propositions in the evidence (`sfs.byProp`) become `sfs` evidence when the judge (or an override)
 *    gave them coverage full, partial or weaker (relevance `full` for full, otherwise `partial`, with
 *    the gap in `note`); a law with no judgement is not added, and neither is one without an in-force
 *    date (the schema needs a date), except on an ended term, where a law decided and issued in the
 *    term counts from its issue date with `in_force_unset` (`countsUndated`, hemsida-29jr). A law counts once it is issued (utfärdad): a law whose in-force
 *    date is still in the future counts as fulfilling the promise, with the in-force date in the
 *    reasoning (future tense); the date does not gate the verdict. No law at all: `in_progress`.
 *    Pending work keeps `in_progress` too: another linked proposition (budget excluded) with no dated
 *    law yet, or a linked dir/sou/ds dated after the newest proposition that has a law; once the
 *    promise's term has ended (`termHasEnded`) nothing is pending any more and neither blocks. With nothing
 *    pending: `fulfilled` only when a law judged `full` at `high` confidence is linked, no linked law
 *    is judged `weaker`, and no judged law is undated (an undated law on the same proposition blocks
 *    `fulfilled`, so the promise gets `partially_fulfilled` instead); `partially_fulfilled` when a
 *    law is high-confidence full or partial/weaker. A `full` below `high` confidence
 *    alone is unconfirmed: `in_progress` with the sfs entry attached (relevance full). Follow-up:
 *    medium fulls need confirmation before they can count. Never `broken`. Overrides (tools/sfs-overrides.json)
 *    replace the judge's label for a promise/law pair before any of this, because a lone `full` is not
 *    fully reliable;
 *  - a law the Riksdag decided after the promise's term ended (`decidedAfterTerm`, from the law's
 *    `rskr`, else its `bets`) is ignored: no sfs entry, no part in the verdict, and as an outside law
 *    it links nothing; a betänkande from a riksmöte after the term is not evidence either;
 *  - INQUIRY promises (`type: inquiry`, "utreda X") are met once the inquiry exists, so no law is
 *    looked for: `fulfilled` when a linked kommittédirektiv (dir) is judged `match` at `high`
 *    confidence (the directive sets up the whole inquiry the promise asks for), `partially_fulfilled`
 *    when a directive is judged `partial` at `high` confidence, otherwise `in_progress`. A later SOU,
 *    Ds or proposition is shown as evidence and never blocks `fulfilled` (unlike for a legislative
 *    promise, where a newer dir/sou/ds means the work is still going on). A directive read by hand
 *    gets an entry in tools/dir-overrides.json, which counts as a `high` judgement with the recorded
 *    relevance (see lib/dir-overrides.ts);
 *  - a `contradicts` pair (proposed, stage not `background`) becomes evidence with relevance
 *    `contradicts` ("Motverkar") on any eligible promise; it never counts toward the verdict, never
 *    pulls in a deciding betänkande, and a promise whose only evidence works against it gets
 *    `no_evidence` (above);
 *  - the betänkande that decided a linked proposition (from `decidedBy`, derived from the
 *    betänkande's own references, see decided-by.ts) is added as evidence with stage definitive --
 *    but ONLY once `decidedBets` confirms it actually is one (from `isBetDecided`, decided-by.ts: a
 *    real `rdbeslut` dokuppgift field on the betänkande's own XML, not its `dokumentstatus` status
 *    string, which is not reliable for this -- hemsida-itie). The same gate applies to any `bet`
 *    pair, whatever its label or STAGE -- not just ones added via `decidedBy`, and not just ones
 *    staged `definitive`: a `bet` pair staged `preparatory` is the judge's label for a planned bet
 *    with no vote outcome yet, so it is exactly as capable of being an undecided bet as a
 *    `definitive` one, and there is no "pending" evidence kind in the data model to tell an
 *    undecided `bet` apart from a decided one once it is in `evidence[]` (any `bet` reads as "the
 *    Riksdag decided this"). A betänkande not yet confirmed decided is left out of evidence
 *    entirely (not merely kept with the "fattat beslut" sentence withheld) -- review round 2 found
 *    a bet-only, stage-blind exclusion still let write-reasoning.ts default an unjudged `bet`
 *    evidence item to stage `definitive` and label it "(beslut)"; round 3 found that gating only
 *    `stage === 'definitive'` left a `preparatory`-staged undecided bet through the same hole. Only
 *    excluding the whole document, regardless of stage, actually closes it. `decidedBets` is
 *    optional so existing callers and tests that only pass a pair's `stage` keep working: when
 *    omitted, every `bet` pair is still assumed decided;
 *  - eligible promises are `unassessed` ones (existing Riksdag evidence stays, new documents are merged
 *    in by dok_id; one that already has a dir/sou/ds/prop is treated as curated and skipped) and ones
 *    whose verdict is tagged `assessedBy: 'ai'`, which are recomputed (their Riksdag evidence is
 *    replaced and the earlier verdict goes to history when its value changes), so a later backfill
 *    reaches them; any other verdict is left alone, which keeps hand edits safe;
 *  - a committed `sfs` entry whose law no proposition in the evidence reaches was added by hand
 *    and is kept too, and the verdict is not lowered while one is there (`handAddedSfs`);
 *  - hand-added `skr`/`mot`/`vote` entries (`HAND_ADDED_KINDS`) are always kept as committed, even when
 *    this run judged their document (hemsida-p28f).
 */
import { z } from 'zod/v4';
import type { EvalFile } from '../../src/schema/eval.ts';
import { findDirOverride, type DirOverride } from './dir-overrides.ts';
import { withRelevanceOverride, type RelevanceOverrides } from './link-overrides.ts';
import { isBudgetBill, isCancelledAct, type PropDoc } from './sfs-law-text.ts';
import {
  promiseSchema,
  isAnnualBudgetBillDesignation,
  isRiksdagEvidence,
  type Evidence,
  type PromiseRecord,
  type RiksdagEvidence,
} from './schema.ts';

export interface StoreDocument {
  dok_id: string;
  doktyp: string;
  rm: string;
  beteckning: string;
  titel: string;
  datum: string;
  url: string;
  /** Start of the document text; only used to tell skrivelser from propositions. */
  text?: string;
}

export interface JudgedPair {
  promise_id: string;
  document_id: string;
  label: 'match' | 'partial' | 'contradicts' | 'no_match';
  stage: 'definitive' | 'preparatory' | 'background';
  confidence: 'high' | 'medium' | 'low';
  proposed: boolean;
  /** The judge's one or two sentences; only used to tell a betänkande that merely rejects motions. */
  reason?: string;
  /** Hand-checked: a `contradicts` label that is off topic (tools/contradicts-overrides.json). */
  notContradiction?: boolean;
  /**
   * Set from tools/relevance-overrides.json: the label was chosen by hand (the off-topic and
   * rejected-motions filters do not apply) and `note` goes on the evidence entry.
   */
  handSet?: { note: string | null };
}

const REJECTS_MOTIONS = /\b(rejects|avslag|avstyr\w*)\b[^.]*\bmotion/i;
const ADOPTS_MEASURE =
  /\b(bifall\w*|approves|adopts|endorses|raises|lowers|cuts|extends|pauses|removes)\b/i;
/** The judge itself says the document is beside the point or does not act on the promise. */
const OFF_TOPIC =
  /\b(does nothing|does not advance|doesn'?t advance|does not act on|no connection|different subject|unrelated)\b/i;

/**
 * A betänkande whose content is that the committee rejects motions about the topic (and adopts no
 * measure of its own) says the Riksdag did not act; that is not a document working against the promise.
 * The structural signal is the document's own summary ("Riksdagen sa nej till ..." / "Nej till motioner
 * om ..." against "Riksdagen sa ja till ..."); without a text the judge's reason is used.
 */
export function onlyRejectsMotions(pair: JudgedPair, doc: StoreDocument): boolean {
  if (doc.doktyp !== 'bet') return false;
  const head = (doc.text ?? '').slice(0, 600);
  // A skrivelse "lagd till handlingarna" / "har behandlats" is no decision against anything.
  if (/^Skrivelse /.test(head)) return true;
  if (head) {
    const yes =
      /Riksdagen sa ja till|Riksdagen biföll|Riksdagen godkände|\b(?:säger|sade|sa|röstade)\s+ja\b/.test(
        head,
      );
    // Saying no to the government's own bill is a decision against it, not a rejection of motions.
    if (/\bsa nej till (?:förslag från regeringen|regeringens (?:förslag|proposition))/.test(head))
      return false;
    const no = /Nej till motioner|\bsa nej till\b/.test(head);
    // Both in one summary (a bill plus rejected motions on other things): the judge's reason decides.
    if (yes && !no) return false;
    if (no && !yes) return true;
  }
  if (!pair.reason) return false;
  return REJECTS_MOTIONS.test(pair.reason) && !ADOPTS_MEASURE.test(pair.reason);
}

/** A `contradicts` judgement that is not one: a motion-rejecting betänkande, or off-topic by the judge's own words. */
export function falseContradiction(pair: JudgedPair, doc: StoreDocument): boolean {
  return onlyRejectsMotions(pair, doc) || (!!pair.reason && OFF_TOPIC.test(pair.reason));
}

/**
 * Combine the judged pairs of several link runs given in order. A promise judged in more than one run
 * (a split part that the main run also judged) takes the pairs of the LATER run only, so applying the
 * runs together gives the same result however often they are applied.
 */
export function mergeRunPairs(runs: readonly (readonly JudgedPair[])[]): Map<string, JudgedPair[]> {
  const merged = new Map<string, JudgedPair[]>();
  for (const pairs of runs) {
    const fromRun = new Map<string, JudgedPair[]>();
    for (const p of pairs) fromRun.set(p.promise_id, [...(fromRun.get(p.promise_id) ?? []), p]);
    for (const [id, list] of fromRun) merged.set(id, list);
  }
  return merged;
}

const PLANNING = new Set(['dir', 'sou', 'ds', 'prop']);

/**
 * Evidence kinds this tool never produces: a `skr` (regeringsskrivelse, filed under doktyp `prop`
 * in the store but excluded by `isSkrivelse`), a `mot` or a `vote` entry is only ever added by hand,
 * after reading the document (docs/other-action-promises.md, docs/data-model.md). `applyLinks` keeps such an entry verbatim
 * whatever this run judged its document as (hemsida-p28f): an AI verdict's rerun used to drop a
 * `skr` entry whose skrivelse the judge had a pair for, since `isSkrivelse` keeps it out of the
 * rebuilt evidence. Hand-set relevance on the promise's other entries is protected separately, by
 * tools/relevance-overrides.json.
 */
export const HAND_ADDED_KINDS: ReadonlySet<string> = new Set(['skr', 'mot', 'vote']);

/**
 * The committed `sfs` entries this tool cannot rebuild, so they were added by hand (hemsida-qlbn):
 * no proposition in `evidence` reaches the law (a committee initiative, a proposition the promise
 * does not cite, such as a bill of the previous term, or a law the SFS register does not index).
 * Like a `skr`/`mot` entry they are kept as committed. They go only when the law is rejected, judged
 * `none` for this promise (`tools/sfs-overrides.json`) or decided after the term. A law a linked
 * proposition reaches is the tool's own and follows the judgements.
 */
function handAddedSfs(
  promise: PromiseRecord,
  evidence: readonly Evidence[],
  sfs: SfsInput,
  rejected: ReadonlySet<string>,
): RiksdagEvidence[] {
  const committed = promise.evidence.filter(isRiksdagEvidence);
  const reached = new Set(
    [...committed, ...evidence.filter(isRiksdagEvidence)]
      .filter((e) => e.kind === 'prop')
      .flatMap((e) => sfs.byProp[e.dok_id] ?? []),
  );
  return committed.filter((e) => {
    if (e.kind !== 'sfs' || reached.has(e.dok_id) || rejected.has(e.dok_id)) return false;
    if (sfs.judgements.get(`${promise.id}::${e.dok_id}`)?.label === 'none') return false;
    const law = sfs.laws[e.dok_id];
    return !(law && decidedAfterTerm(law, promise.term));
  });
}

/** Evidence that counts toward a verdict: everything except a document working against the promise. */
const isSupporting = (e: RiksdagEvidence): boolean => e.relevance !== 'contradicts';

/**
 * The store files a regeringens skrivelse under doktyp `prop`, but it proposes nothing, so
 * `apply-links` never uses it as evidence (a `skr` entry is added by hand, for an `other_action`
 * promise whose act is the skrivelse; docs/other-action-promises.md).
 */
export function isSkrivelse(d: StoreDocument): boolean {
  return d.doktyp === 'prop' && /Regeringens skrivelse/.test((d.text ?? '').slice(0, 600));
}

/** Display designation, e.g. `Prop. 2025/26:207`, `Bet. 2025/26:SoU18`, `SOU 2023:12`. */
export function designationOf(d: StoreDocument): string {
  switch (d.doktyp) {
    case 'prop':
      return `Prop. ${d.rm}:${d.beteckning}`;
    case 'bet':
      return `Bet. ${d.rm}:${d.beteckning}`;
    case 'dir':
      return `Dir. ${d.rm}:${d.beteckning}`;
    case 'sou':
      return `SOU ${d.rm}:${d.beteckning}`;
    case 'ds':
      return `Ds ${d.rm}:${d.beteckning}`;
    default:
      throw new Error(`unsupported document type ${d.doktyp}`);
  }
}

/** Budget propositions are handled by one betänkande per utgiftsområde, none of them "the" decision. */
export function isBudgetProp(d: StoreDocument): boolean {
  return d.doktyp === 'prop' && (d.beteckning === '1' || /^Budgetpropositionen/.test(d.titel));
}

/**
 * Same test as `isBudgetProp`, applied to an already-committed `RiksdagEvidence` entry instead of a
 * freshly-judged `StoreDocument` (hemsida-1ds7): a `prop` with designation `Prop. <rm>:1` is that
 * year's annual budget bill (the shared `isAnnualBudgetBillDesignation`, from `src/schema/promise.ts`
 * via `./schema.ts`, so this and `checkVerdictEvidence`'s copy of the rule never drift apart). Used
 * to keep a lone budget-chapter entry from counting as `in_progress` evidence on its own (see
 * `hasPlanning` in `applyLinks`): most appropriation chapters just continue funding that was already
 * there, not new government action, and the judge's topical `match`/`partial` label does not say
 * which.
 */
function isBudgetPropEvidence(e: { kind: string; designation: string }): boolean {
  return e.kind === 'prop' && isAnnualBudgetBillDesignation(e.designation);
}

const MAX_DECIDING_BETS = 4;

export function evidenceFor(
  pair: JudgedPair,
  doc: StoreDocument,
): RiksdagEvidence & { kind: RiksdagEvidence['kind'] } {
  return {
    kind: doc.doktyp as RiksdagEvidence['kind'],
    dok_id: doc.dok_id,
    designation: designationOf(doc),
    title: doc.titel.trim(),
    date: doc.datum,
    url: doc.url,
    relevance:
      pair.label === 'match' ? 'full' : pair.label === 'contradicts' ? 'contradicts' : 'partial',
    note: pair.handSet?.note ?? null,
  };
}

export type SfsLabel = 'full' | 'partial' | 'weaker' | 'none';

export interface SfsJudgement {
  label: SfsLabel;
  confidence: 'high' | 'medium' | 'low';
  missing_sv: string;
  /** In-force date for this promise only, from an override (`SfsOverride.ikraft`). */
  ikraft?: string;
}

export interface SfsOverride {
  label: SfsLabel;
  reason: string;
  /** Replaces the judge's note about what the law leaves out (default: the judge's own note). */
  missing_sv?: string;
  /**
   * YYYY-MM-DD: the in-force date of the provisions this promise rests on, when the law enters into
   * force in stages ("träder i kraft den 1 januari 2023 och i övrigt den 1 juli 2023 i fråga om ...")
   * and the SFS register's single `ikraft` is the wrong one for this promise (hemsida-g0xf). It
   * becomes the sfs entry's `date`, and so the date the reasoning gives.
   */
  ikraft?: string;
}

/** The slice of an SFS law the verdict rules need (a subset of `SfsLaw`). */
export interface SfsLawInfo {
  sfs: string;
  title: string;
  ikraft: string | null;
  /** Riksdagsskrivelser (`2022/23:36`): the riksmöte in which the Riksdag decided the law. */
  rskr?: readonly string[];
  /** Betänkanden (`2022/23:CU2`), read only when there is no rskr. */
  bets?: readonly string[];
  /** The register's Omfattning; "utgår genom ..." marks an act cancelled before it took effect. */
  omfattning?: string | null;
  /**
   * Issue date (utfärdad, YYYY-MM-DD) from the law's own text, for a law with no in-force date
   * (`issuedDatesOfUndated`): on an ended term such a law counts from it (`countsUndated`).
   */
  issued?: string;
  /** Ikraftträdandeförordningar that set its start (`startOrdinances`): its date is not unset. */
  start_set_by?: readonly string[];
}

/**
 * Whether the Riksdag decided the law after `term` (`2018-2022`) ended, i.e. in the riksmöte that
 * opened after the election (`2022/23`) or later. The last decision counts: a constitutional
 * amendment adopted as vilande before the election is decided by the next Riksdag. A law with no
 * rskr and no betänkande is not treated as late.
 */
export function decidedAfterTerm(
  law: Pick<SfsLawInfo, 'rskr' | 'bets'>,
  term: PromiseRecord['term'],
): boolean {
  const end = Number(term.split('-')[1]);
  const refs = law.rskr?.length ? law.rskr : (law.bets ?? []);
  return refs.some((ref) => Number(ref.slice(0, 4)) >= end);
}

/**
 * Whether `term` (`2018-2022`) has ended on `today` (hemsida-7lus): from 1 October of its election
 * year, when the riksmöte the next Riksdag decides in has opened (the same boundary as
 * `decidedAfterTerm`). On an ended term nothing is pending any more: a later dir/sou/ds or another
 * proposition with no law no longer holds a law-backed promise at `in_progress`
 * (docs/data-model.md, "Term-end finalisation").
 */
export function termHasEnded(term: PromiseRecord['term'], today: string): boolean {
  return today >= termEndDate(term);
}

/** The first day after `term` (`2018-2022` -> `2022-10-01`), the boundary of `termHasEnded`. */
export function termEndDate(term: PromiseRecord['term']): string {
  return `${term.split('-')[1]}-10-01`;
}

/**
 * Whether a law with no in-force date counts for a promise of an ended `term` (decision by Andreas
 * 2026-12-27, hemsida-29jr): once the term is over, a law the Riksdag decided and the government
 * issued within it counts even when the government has not set its in-force date, since nothing
 * more is pending in that term. It needs a known issue date (`issued`) before the term's end, a
 * decision within the term, no cancellation in the register ("utgår genom", `isCancelledAct`) and no
 * ikraftträdandeförordning setting its start (`start_set_by`), as of the register cache's date.
 * A running term keeps the rule that an undated law does not count.
 */
export function countsUndated(
  law: Pick<SfsLawInfo, 'rskr' | 'bets' | 'omfattning' | 'issued' | 'start_set_by'> & {
    ikraft?: string | null;
  },
  term: PromiseRecord['term'],
): boolean {
  return (
    !law.ikraft &&
    !law.start_set_by?.length &&
    law.issued !== undefined &&
    law.issued < termEndDate(term) &&
    !decidedAfterTerm(law, term) &&
    !isCancelledAct(law.omfattning)
  );
}

/** Inputs for the SFS rules; `judgements` is keyed `<promise_id>::<law key>` (see `sfsJudgements`). */
export interface SfsInput {
  laws: Readonly<Record<string, SfsLawInfo>>;
  /** Proposition dok_id -> law keys (`sfs-YYYY-N`). */
  byProp: Readonly<Record<string, readonly string[]>>;
  judgements: ReadonlyMap<string, SfsJudgement>;
}

const SFS_LABEL_RANK: Record<SfsLabel, number> = { none: 0, weaker: 1, partial: 2, full: 3 };
const CONFIDENCE_RANK: Record<SfsJudgement['confidence'], number> = { low: 0, medium: 1, high: 2 };

/**
 * Whether judgement `a` is at least as good as `b`, compared as a WHOLE unit: the label ranks first
 * (`full` > `partial`/`weaker` > `none`), and only a tied label falls back to confidence (`high` >
 * `medium` > `low`). Confidence from one judgement is never paired with the label of the other — a
 * committed `full`/`medium` is better than an incoming `none`/`high` or `partial`/`high` (the label is
 * what was actually judged; a run that judges the SAME law less favourably never gets to keep its own,
 * unrelated confidence).
 */
function sfsJudgementAtLeastAsGood(a: SfsJudgement, b: SfsJudgement): boolean {
  const al = SFS_LABEL_RANK[a.label];
  const bl = SFS_LABEL_RANK[b.label];
  if (al !== bl) return al > bl;
  return CONFIDENCE_RANK[a.confidence] >= CONFIDENCE_RANK[b.confidence];
}

/**
 * Combine a synthesized baseline of SFS judgements (see `synthesizeBaselineSfs`) with the judgements
 * of an incremental run: for a law judged in both, the better JUDGEMENT wins as a whole (never a label
 * from one mixed with the confidence of the other, see `sfsJudgementAtLeastAsGood`); a law judged in
 * only one of the two is kept as is. Used by `--incremental` so a partial run's SFS judgements can
 * only add to, never replace or drop, what the committed evidence already reflects.
 */
export function mergeSfsJudgementsNeverLower(
  baseline: ReadonlyMap<string, SfsJudgement>,
  incoming: ReadonlyMap<string, SfsJudgement>,
): Map<string, SfsJudgement> {
  const out = new Map(baseline);
  for (const [key, inc] of incoming) {
    const prev = out.get(key);
    out.set(key, !prev || !sfsJudgementAtLeastAsGood(prev, inc) ? inc : prev);
  }
  return out;
}

/**
 * Judge results with overrides applied: an override replaces the label of its `promise::law` pair
 * (confidence becomes `high`, so a deliberate `full` counts) and also covers a pair the judge never saw.
 */
export function sfsJudgements(
  results: readonly {
    id: string;
    label: SfsLabel;
    confidence: SfsJudgement['confidence'];
    missing_sv: string;
  }[],
  overrides: Readonly<Record<string, SfsOverride>> = {},
): Map<string, SfsJudgement> {
  const out = new Map<string, SfsJudgement>();
  for (const r of results) {
    out.set(r.id, { label: r.label, confidence: r.confidence, missing_sv: r.missing_sv });
  }
  for (const [id, o] of Object.entries(overrides)) {
    const old = out.get(id);
    if (o.ikraft !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(o.ikraft))
      throw new Error(`sfs override ${id}: ikraft must be YYYY-MM-DD, got ${o.ikraft}`);
    out.set(id, {
      label: o.label,
      confidence: 'high',
      missing_sv: o.label === 'full' ? '' : (o.missing_sv ?? old?.missing_sv ?? ''),
      ...(o.ikraft ? { ikraft: o.ikraft } : {}),
    });
  }
  return out;
}

/**
 * A ceiling on the SFS label of every law a proposition enacts, for one promise
 * (`tools/sfs-prop-caps.json`, keyed `<promise>::<prop dok_id>`, hemsida-7mch). It is set from a
 * hand read of the proposition before its law is issued, when the bill cannot deliver more than part
 * of the promise whatever its law text looks like on its own (Prop. 2026/27:34 only restores the 2026
 * electricity tax rate, so its law must not make "Sänk elskatten" fulfilled). The law's SFS number is
 * not known yet, so a pair entry in `tools/sfs-overrides.json` cannot be written in advance.
 */
export const sfsPropCapsSchema = z.record(
  z.string().regex(/^[^:]+::[^:]+$/),
  z.object({
    /** The highest label a law of the proposition may have for the promise. */
    max: z.enum(['partial', 'weaker', 'none']),
    /** English: why, from the proposition text. */
    reason: z.string().min(1),
    /** Swedish: the note on the law's sfs entry when the cap lowers a judgement. */
    missing_sv: z.string().min(1),
  }),
);
export type SfsPropCaps = z.infer<typeof sfsPropCapsSchema>;
export type SfsPropCap = SfsPropCaps[string];

/**
 * Judgements with the proposition caps applied: a judgement of a law that `byProp` reaches from a
 * capped proposition is lowered to the cap's `max` (keeping its confidence) and takes the cap's
 * `missing_sv`. A judgement at or below the cap is kept as is, and so is a pair with its own entry in
 * `tools/sfs-overrides.json` (`overridden`), which is a hand read of that very law and wins.
 */
export function applySfsPropCaps(
  judgements: ReadonlyMap<string, SfsJudgement>,
  byProp: Readonly<Record<string, readonly string[]>>,
  caps: Readonly<Record<string, SfsPropCap>>,
  overridden: ReadonlySet<string> = new Set(),
): Map<string, SfsJudgement> {
  const out = new Map(judgements);
  for (const [key, cap] of Object.entries(caps)) {
    const [promiseId, propId] = key.split('::');
    if (!promiseId || !propId) throw new Error(`sfs prop cap ${key}: expected <promise>::<dok_id>`);
    for (const law of byProp[propId] ?? []) {
      const id = `${promiseId}::${law}`;
      const j = out.get(id);
      if (!j || overridden.has(id) || SFS_LABEL_RANK[j.label] <= SFS_LABEL_RANK[cap.max]) continue;
      out.set(id, { ...j, label: cap.max, missing_sv: cap.max === 'none' ? '' : cap.missing_sv });
    }
  }
  return out;
}

/** A proposition of a multi-proposition outside law with no judged pair yet (`withOutsideLawPairs`). */
export interface OutsideUnjudgedProp {
  promise_id: string;
  document_id: string;
  /** The `<promise>::<law key>` judgement that reached the proposition. */
  sfs_id: string;
}

/**
 * Propositions reached from the law side (hemsida-nha5): an `outside` SFS judgement (`judge-sfs
 * --outside-laws`, a budget-bill law or a law of a proposition no promise links) that, after the
 * overrides, says the law delivers (`full`, `partial` or `weaker`, confidence above low) links the
 * law's own propositions to the promise as if the link judge had said so (`match` for a full law,
 * `partial` otherwise; stage `preparatory`), so the ordinary rules then add the law and its deciding
 * betänkande. A proposition that already has a proposed pair for the promise is left alone; a
 * `no_match` pair (common for a budget bill, whose store text has no law text) is replaced.
 *
 * A law that cites SEVERAL propositions (hemsida-iliq) says nothing about which of them carries the
 * part that delivers: SFS 2026:1243 amends skollagen for Props 2025/26:194, 196, 197 and 198, and
 * only the first three are about teachers' documentation. There a proposition is linked from the law
 * side only when it is a budget bill (`isBudgetBill`: its store text has no law text for the link
 * judge to read, so the law's own text is the only evidence there is); any other proposition of such
 * a law needs its own judged pair. A proposed `match`/`partial` pair already counts as usual, a
 * judged `no_match` keeps it out, and so does a judged pair the run did not propose (e.g. a
 * low-confidence `partial`: the judge read it and did not back it, so it is neither linked nor
 * reported). A proposition with no pair at all is left out and reported in
 * `opts.unjudged`, so the link judge can read it (`apply-links --outside-props-out`). Without
 * `opts.docs` no proposition is known to be a budget bill. A law with one proposition links it as
 * before: that proposition is necessarily the one that carries the law.
 */
export function withOutsideLawPairs(
  pairsBy: ReadonlyMap<string, readonly JudgedPair[]>,
  outside: readonly { id: string; promise_id: string; sfs: string; prop_ids?: string[] }[],
  judgements: ReadonlyMap<string, SfsJudgement>,
  opts: {
    docs?: ReadonlyMap<string, PropDoc>;
    /** Filled with the propositions of multi-proposition laws that no pair judges yet. */
    unjudged?: OutsideUnjudgedProp[];
  } = {},
): Map<string, JudgedPair[]> {
  const out = new Map([...pairsBy].map(([k, v]) => [k, [...v]]));
  for (const r of outside) {
    const j = judgements.get(r.id);
    if (!j || j.label === 'none' || j.confidence === 'low') continue;
    const propIds = [...new Set(r.prop_ids ?? [])];
    for (const propId of propIds) {
      const list = out.get(r.promise_id) ?? [];
      if (list.some((p) => p.document_id === propId && p.proposed && p.label !== 'no_match')) {
        continue;
      }
      const doc = opts.docs?.get(propId);
      if (propIds.length > 1 && !(doc && isBudgetBill(doc))) {
        const judged = list.some((p) => p.document_id === propId);
        if (
          !judged &&
          !opts.unjudged?.some((u) => u.promise_id === r.promise_id && u.document_id === propId)
        ) {
          opts.unjudged?.push({ promise_id: r.promise_id, document_id: propId, sfs_id: r.id });
        }
        continue;
      }
      out.set(r.promise_id, [
        ...list.filter((p) => p.document_id !== propId),
        {
          promise_id: r.promise_id,
          document_id: propId,
          label: j.label === 'full' ? 'match' : 'partial',
          stage: 'preparatory',
          confidence: j.confidence,
          proposed: true,
          reason: `Reached from the law side: SFS ${r.sfs} judged ${j.label} on its own text.`,
        },
      ]);
    }
  }
  return out;
}

/**
 * The unjudged propositions of multi-proposition outside laws (`withOutsideLawPairs`) as an
 * unlabelled eval-pairs file, for a `link-pairs` run (`inputs.pairs.kind: "eval-pairs"`). Its
 * results then go in `apply-links --run`, so each proposition is linked on its own judgement. A row
 * whose promise or document is not given is left out (the CLI warns about it).
 */
export function outsidePropsForJudging(
  term: string,
  unjudged: readonly OutsideUnjudgedProp[],
  promises: ReadonlyMap<string, Pick<PromiseRecord, 'title' | 'description' | 'source'>>,
  docs: ReadonlyMap<string, StoreDocument>,
): EvalFile {
  const pairs = [...unjudged]
    .sort((a, b) =>
      `${a.promise_id}::${a.document_id}`.localeCompare(`${b.promise_id}::${b.document_id}`),
    )
    .flatMap((u) => {
      const p = promises.get(u.promise_id);
      const d = docs.get(u.document_id);
      if (!p || !d) return [];
      return [
        {
          id: `${u.promise_id}::${u.document_id}`,
          promise_id: u.promise_id,
          promise_title: p.title,
          promise_text: p.description,
          promise_quote: p.source.quote ?? '',
          document_id: u.document_id,
          document_title: d.titel.trim(),
          document_type: d.doktyp,
          snippet: `${designationOf(d)}; one of several propositions behind ${u.sfs_id.split('::')[1]}`,
          url: d.url,
          search_score: 1,
          label: null,
        },
      ];
    });
  return { term, seed: 0, pairs };
}

/**
 * Merge the results of several SFS judge runs (earlier first): a judgement for the same
 * `<promise>::<sfs-key>` id in a later run replaces the earlier one, the rest are kept. One
 * documented command can then reproduce judgements spread over a main run and later re-judgements.
 */
export function mergeSfsResults<T extends { id: string }>(runs: readonly (readonly T[])[]): T[] {
  const byId = new Map<string, T>();
  for (const results of runs) for (const r of results) byId.set(r.id, r);
  return [...byId.values()];
}

interface SfsLinked {
  key: string;
  /** `ikraft` is the in-force date, or the issue date when `inForceUnset`. */
  law: SfsLawInfo & { ikraft: string };
  judgement: SfsJudgement;
  /** Counted on an ended term with no in-force date set (`countsUndated`); `ikraft` is the issue date. */
  inForceUnset?: true;
}

interface SfsOutcome {
  /** Laws to show as evidence: judged full/partial/weaker, with an in-force date. */
  laws: SfsLinked[];
  /** Linked propositions with no law in force yet (a budget bill only counts when a law of it delivers). */
  pending: RiksdagEvidence[];
  /** Linked dir/sou/ds dated after the newest proposition that has a law in force. */
  later: RiksdagEvidence[];
  /** Number of judged laws with no in-force date; any such law blocks `fulfilled`. */
  undated: number;
  value: 'fulfilled' | 'partially_fulfilled' | 'in_progress';
}

// An issued law counts whether or not it is in force yet: the in-force date does not gate the verdict.
function sfsOutcome(
  promiseId: string,
  props: readonly RiksdagEvidence[],
  planning: readonly RiksdagEvidence[],
  sfs: SfsInput,
  rejected: ReadonlySet<string>,
  term: PromiseRecord['term'],
  ended = false,
): SfsOutcome {
  const seen = new Map<string, SfsLinked>();
  const pending: RiksdagEvidence[] = [];
  let newestDecided = '';
  // Judged full/partial/weaker laws that cannot count yet (no in-force date): they block `fulfilled`.
  let undated = 0;
  for (const prop of props) {
    const keys = sfs.byProp[prop.dok_id] ?? [];
    // An issued law with a known in-force date (past or future) counts for the proposition
    // whatever the judge made of it. That includes a law rejected for this promise: the rejection
    // says it is not evidence here, not that the bill is still waiting for a decision.
    if (keys.some((k) => sfs.laws[k]?.ikraft)) {
      if (prop.date > newestDecided) newestDecided = prop.date;
    } else pending.push(prop);
    for (const key of keys) {
      // A law on the committed rejection list (`sfs-YYYY-N`) never becomes evidence.
      if (rejected.has(key)) continue;
      const law = sfs.laws[key];
      const judgement = sfs.judgements.get(`${promiseId}::${key}`);
      if (!law || !judgement || judgement.label === 'none') continue;
      // Decided by the next term's Riksdag: not a delivery of this term.
      if (decidedAfterTerm(law, term)) continue;
      // A per-promise date from an override wins over the register's (hemsida-g0xf).
      const ikraft = judgement.ikraft ?? law.ikraft;
      if (!ikraft) {
        // On an ended term an issued law counts without an in-force date (hemsida-29jr).
        if (ended && countsUndated(law, term)) {
          if (!seen.has(key)) {
            seen.set(key, {
              key,
              law: { ...law, ikraft: law.issued! },
              judgement,
              inForceUnset: true,
            });
          }
          continue;
        }
        undated++;
        continue;
      }
      if (!seen.has(key)) seen.set(key, { key, law: { ...law, ikraft }, judgement });
    }
  }
  const laws = [...seen.values()].sort(
    (a, b) => a.law.ikraft.localeCompare(b.law.ikraft) || a.key.localeCompare(b.key),
  );
  // An inquiry or directive newer than the newest enacted proposition is work still going on.
  const later = newestDecided ? planning.filter((e) => e.date > newestDecided) : [];
  // Once the term has ended nothing is pending: the laws issued in it decide (hemsida-7lus).
  const held = !ended && (pending.length > 0 || later.length > 0);
  let value: SfsOutcome['value'] = 'in_progress';
  if (laws.length > 0 && !held) {
    const fullHigh = laws.some(
      (l) => l.judgement.label === 'full' && l.judgement.confidence === 'high',
    );
    const blocked = undated > 0 || laws.some((l) => l.judgement.label === 'weaker');
    const partial = laws.some((l) => l.judgement.label !== 'full');
    if (fullHigh && !blocked) value = 'fulfilled';
    // A full below high confidence alone is unconfirmed: it neither fulfils nor partly fulfils.
    else if (fullHigh || partial) value = 'partially_fulfilled';
  }
  // On an ended term they are not reported either: they no longer explain an `in_progress`.
  return ended
    ? { laws, pending: [], later: [], undated, value }
    : { laws, pending, later, undated, value };
}

function sfsEvidence(l: SfsLinked): RiksdagEvidence {
  const [yyyy, n] = l.law.sfs.split(':');
  return {
    kind: 'sfs',
    dok_id: `sfs-${yyyy}-${n}`,
    designation: `SFS ${yyyy}:${n}`,
    title: l.law.title,
    date: l.law.ikraft,
    url: `https://svenskforfattningssamling.se/doc/${yyyy}${n}.html`,
    relevance: l.judgement.label === 'full' ? 'full' : 'partial',
    note: l.judgement.label === 'full' ? null : l.judgement.missing_sv || null,
    ...(l.inForceUnset ? { in_force_unset: true as const } : {}),
  };
}

const sfsList = (laws: readonly SfsLinked[]) =>
  laws.map((l) => `SFS ${l.law.sfs} (${l.law.title})`).join('; ');

/** Gap texts of several laws, each said once: the same text with other case or end punctuation repeats. */
function distinctGaps(texts: readonly string[]): string[] {
  const byKey = new Map<string, string>();
  for (const text of texts) {
    const key = text
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .replace(/[\s.]+$/, '');
    if (!byKey.has(key)) byKey.set(key, text);
  }
  return [...byKey.values()];
}

/**
 * Placeholder sentence listing every document in the written evidence that works against the
 * promise, including a `contradicts` entry kept from an earlier run that this run did not judge
 * (hemsida-z5d); empty when there is none.
 */
function opposedSentence(riksdag: readonly RiksdagEvidence[]): string {
  const opposed = riksdag.filter((e) => e.relevance === 'contradicts');
  if (opposed.length === 0) return '';
  const list = opposed.map((e) => `${e.designation} (${e.title})`).join('; ');
  return `${opposed.length === 1 ? 'Ett dokument' : 'Dokument'} motverkar löftet: ${list}.`;
}

/**
 * What a document is, as the opening words of a `no_evidence` reasoning sentence, or '' when the
 * designation already says it ("Bet.", "Prop.", "Dir.", "Mot.", "Skr.", "SFS"), so the kind is not
 * named twice ("Riksdagens betänkande Bet. ..."). A budget-bill chapter needs none either: its
 * title already names the budget bill.
 */
function documentLabel(e: RiksdagEvidence): string {
  switch (e.kind) {
    case 'sou':
      return 'Utredningens betänkande';
    case 'ds':
      return 'Departementspromemorian';
    default:
      return '';
  }
}

/**
 * The reasoning of a `no_evidence` verdict this tool sets ("documents read, none moves the promise
 * forward", hemsida-chul): the promise has Riksdag documents, but none of them qualifies a verdict
 * under the rules (docs/data-model.md). The first sentence names the documents and says they are
 * not enough, so it stands alone on the page; the next ones give the rule's reason for each kind
 * of document present. It claims nothing about the documents' content beyond what the judge's
 * label says. Not rewritten by write-reasoning (which only writes in_progress/fulfilled/
 * partially_fulfilled), so it is final text; deterministic, so a rerun recognises its own text
 * (`isMechanicalNoEvidence`) and rewrites it when the evidence changes.
 */
export function noEvidenceReasoning(
  type: PromiseRecord['type'],
  riksdag: readonly RiksdagEvidence[],
): string {
  // With only laws there is nothing else to name.
  const other = riksdag.filter((e) => e.kind !== 'sfs');
  const docs = other.length > 0 ? other : riksdag;
  const named = (e: RiksdagEvidence) => `${e.designation} (${e.title})`;
  const listed = (items: string[]) => items.join(', ').replace(/, ([^,]*)$/, ' och $1');
  const outcome = type === 'outcome';
  const not = outcome
    ? 'räcker inte för att visa att löftet uppfylls'
    : 'räcker inte för att visa att arbetet med löftet har kommit i gång';
  const first =
    docs.length === 1
      ? `${[documentLabel(docs[0]!), named(docs[0]!)].filter(Boolean).join(' ')} ${not}.`
      : `Dokumenten ${listed(docs.map(named))} ${not}.`;
  const out = [first];
  if (outcome) {
    out.push(
      'Löftet gäller ett resultat. Om det uppfylls avgör statistiken, inte riksdagens dokument ensamma.',
    );
    return out.join(' ');
  }
  const against = docs.filter((e) => e.relevance === 'contradicts');
  const supporting = docs.filter((e) => e.relevance !== 'contradicts');
  if (against.length > 0) {
    out.push(
      docs.length === 1
        ? 'Dokumentet går emot löftet och räknas därför inte som framsteg.'
        : `${listed(against.map((e) => e.designation))} går emot löftet och räknas därför inte som framsteg.`,
    );
  }
  if (supporting.some((e) => e.kind === 'bet')) {
    out.push(
      'Ett betänkande visar vad riksdagen beslutade i ett ärende, men räknas inte ensamt som ett steg mot löftet.',
    );
  }
  if (supporting.some(isBudgetPropEvidence)) {
    out.push(
      'Ett kapitel i budgetpropositionen räknas inte ensamt, eftersom det oftast fortsätter anslag som redan fanns.',
    );
  }
  out.push(
    type === 'inquiry'
      ? 'För ett löfte om en utredning behövs ett kommittédirektiv.'
      : 'För att löftet ska räknas som påbörjat behövs ett kommittédirektiv, en utredning, en departementspromemoria eller en proposition om det som löftet gäller.',
  );
  return out.join(' ');
}

/** Whether a `no_evidence` verdict carries this tool's own text for `riksdag` (not a hand-written one). */
function isMechanicalNoEvidence(promise: PromiseRecord, riksdag: readonly RiksdagEvidence[]) {
  return (
    promise.verdict.value === 'no_evidence' &&
    promise.verdict.reasoning === noEvidenceReasoning(promise.type, riksdag)
  );
}

/** Placeholder sentences about the laws; write-reasoning replaces them with prose later. */
function sfsReasoning(o: SfsOutcome, today: string): string {
  const dated = o.laws.filter((l) => !l.inForceUnset);
  const unset = o.laws.filter((l) => l.inForceUnset);
  const inForce = dated.filter((l) => l.law.ikraft <= today);
  const future = dated.filter((l) => l.law.ikraft > today);
  const out: string[] = [];
  if (unset.length > 0) {
    out.push(
      `${unset.length === 1 ? 'Lagen' : 'Lagarna'} ${sfsList(unset)} utfärdades ${[...new Set(unset.map((l) => l.law.ikraft))].join(', ')}, men regeringen har inte bestämt när ${unset.length === 1 ? 'den' : 'de'} ska träda i kraft.`,
    );
  }
  if (inForce.length > 0) {
    out.push(
      `${inForce.length === 1 ? 'Lagen' : 'Lagarna'} ${sfsList(inForce)} trädde i kraft ${[...new Set(inForce.map((l) => l.law.ikraft))].join(', ')}.`,
    );
  }
  if (future.length > 0) {
    out.push(
      `${future.length === 1 ? 'Lagen' : 'Lagarna'} ${sfsList(future)} träder i kraft ${[...new Set(future.map((l) => l.law.ikraft))].join(', ')}.`,
    );
  }
  const missing = distinctGaps(
    o.laws.flatMap((l) =>
      l.judgement.label !== 'full' && l.judgement.missing_sv ? [l.judgement.missing_sv] : [],
    ),
  );
  // Every judged law delivers in full, and only a law without an in-force date holds it back.
  const onlyUndated = o.undated > 0 && o.laws.every((l) => l.judgement.label === 'full');
  const plural = o.laws.length > 1;
  if (o.value === 'fulfilled') {
    out.push(
      `${plural ? 'Lagarna genomför' : 'Lagen genomför'} hela löftet, så det bedöms som uppfyllt.`,
    );
  } else if (o.value === 'partially_fulfilled' && onlyUndated) {
    out.push(
      'En annan lag som rör löftet saknar uppgift om när den träder i kraft, så löftet bedöms bara som delvis uppfyllt.',
    );
  } else if (o.value === 'partially_fulfilled') {
    out.push(
      `${plural ? 'Lagarna genomför' : 'Lagen genomför'} bara en del av löftet${missing.length > 0 ? `: ${missing.join(' ')}` : '.'} Det bedöms därför som delvis uppfyllt.`,
    );
  } else if (o.laws.length > 0) {
    const why = [
      o.pending.length > 0
        ? `${o.pending.length === 1 ? 'En' : 'Flera'} av propositionerna (${o.pending.map((p) => p.designation).join('; ')}) har ännu ingen beslutad lag`
        : '',
      o.later.length > 0
        ? `${o.later.length === 1 ? 'Ett nyare dokument' : 'Nyare dokument'} (${o.later.map((p) => p.designation).join('; ')}) visar att arbetet pågår`
        : '',
    ].filter((t) => t !== '');
    out.push(
      why.length > 0
        ? `${why.join(' och ')}, så löftet bedöms inte som uppfyllt.`
        : `${plural ? 'Lagarna är' : 'Lagen är'} beslutad${plural ? 'e' : ''}, men dokumenten visar inte att ${plural ? 'de täcker' : 'den täcker'} hela löftet, så löftet bedöms inte som uppfyllt.`,
    );
  } else {
    out.push('Ingen lag är kopplad till löftet ännu, så det bedöms inte som uppfyllt.');
  }
  return out.join(' ');
}

export interface Applied {
  evidence: Evidence[];
  verdict: PromiseRecord['verdict'];
  /**
   * Set when a dir/sou/ds dated after the newest enacted proposition holds a law-backed verdict at
   * `in_progress`: those documents. Not part of the promise file.
   */
  later?: RiksdagEvidence[];
}

type VerdictEntry = PromiseRecord['verdict']['history'][number];

const asHistory = (v: PromiseRecord['verdict']): VerdictEntry => ({
  value: v.value,
  ...(v.assessedBy ? { assessedBy: v.assessedBy } : {}),
  reasoning: v.reasoning,
  date: v.date,
});

/**
 * Re-anchor a computed verdict to the base branch's verdict (what is actually published). History
 * and date are derived from `base`, not from the working tree, so a rerun after an intermediate
 * state never records verdicts that were never on the base: the same value as on base leaves the
 * whole block exactly as on base; a changed value appends the base verdict to the base history.
 * `base` is null for a promise that does not exist on the base: the verdict is kept as computed.
 */
export function rebaseVerdict(
  next: PromiseRecord['verdict'],
  base: PromiseRecord['verdict'] | null,
  today: string,
): PromiseRecord['verdict'] {
  if (!base) return next;
  if (next.value === base.value) return base;
  return { ...next, date: today, history: [...base.history, asHistory(base)] };
}

const PROGRESS_RANK: Record<string, number> = {
  unassessed: 0,
  in_progress: 1,
  partially_fulfilled: 2,
  fulfilled: 3,
};

/**
 * Whether recomputing `prev` into `next` would lower a delivered verdict (fulfilled or
 * partially_fulfilled). Link runs are given per invocation and cover only part of a term, so a run
 * that lacks the judgements behind an earlier verdict would otherwise silently demote it; the CLI
 * keeps such a verdict unless `--allow-downgrade` is passed.
 */
export function isDowngrade(prev: string, next: string): boolean {
  if (prev !== 'fulfilled' && prev !== 'partially_fulfilled') return false;
  return (PROGRESS_RANK[next] ?? 0) < PROGRESS_RANK[prev]!;
}

/**
 * The same ordering `isDowngrade` uses (`unassessed` < `in_progress` < `partially_fulfilled` <
 * `fulfilled`), exposed for a caller that needs a general rank comparison rather than "is this
 * specific transition a downgrade" (hemsida-rbfg.4's candidate builder: a re-grounded candidate's
 * verdict must never outrank the pipeline head's). A value outside the four ranked ones (e.g.
 * `broken`, `no_evidence`) ranks as `unassessed` (0), same as `isDowngrade`'s own fallback.
 */
export function verdictProgressRank(value: string): number {
  return PROGRESS_RANK[value] ?? 0;
}

/**
 * The verdict an `expired` promise had before the term-end sweep (the last history entry; an
 * empty history means `unassessed`), for `apply-links --reopen-expired` (hemsida-nha5): a law
 * found only after the sweep (a budget-bill law the link step never reached) is judged against
 * the verdict the sweep replaced. Any other verdict is returned as it is.
 */
export function preExpiryVerdict(verdict: PromiseRecord['verdict']): PromiseRecord['verdict'] {
  if (verdict.value !== 'expired') return verdict;
  const last = verdict.history.at(-1);
  if (!last) return { value: 'unassessed', reasoning: '', date: verdict.date, history: [] };
  return { ...last, history: verdict.history.slice(0, -1) } as PromiseRecord['verdict'];
}

/** Verdicts `--reopen-expired` may replace `expired` with: only a delivered law reopens one. */
export const REOPENS_EXPIRED: ReadonlySet<string> = new Set(['fulfilled', 'partially_fulfilled']);

/** Whether `id` is selected by the `--ids` / `--exclude` options (empty `only` selects all). */
export function selectedId(
  id: string,
  only: ReadonlySet<string>,
  exclude: ReadonlySet<string>,
): boolean {
  return (only.size === 0 || only.has(id)) && !exclude.has(id);
}

/** Promise types `applyLinks` never touches: their verdicts are set elsewhere. */
export const UNMANAGED_TYPES: ReadonlySet<string> = new Set(['budget']);

/**
 * Inquiry promises only: a hand-confirmed directive (tools/dir-overrides.json) replaces the judge's
 * label with the recorded relevance at `high` confidence and counts as proposed. Pairs for other
 * documents are untouched; an override for a pair the judge never saw changes nothing.
 */
export function withDirOverrides(
  promise: PromiseRecord,
  pairs: readonly JudgedPair[],
  docs: ReadonlyMap<string, StoreDocument>,
  overrides: readonly DirOverride[],
): readonly JudgedPair[] {
  if (promise.type !== 'inquiry' || overrides.length === 0) return pairs;
  return pairs.map((pair) => {
    const doc = docs.get(pair.document_id);
    if (!doc || doc.doktyp !== 'dir') return pair;
    const o = findDirOverride(overrides, promise.id, designationOf(doc), promise.term);
    return o ? { ...pair, label: o.relevance, confidence: 'high', proposed: true } : pair;
  });
}

/**
 * Promises a link run must not touch while an owner decision on them is open: `apply-links` would
 * otherwise set a verdict the decision has not made (for example `no_evidence` from the template).
 * Each entry names the bead holding the decision; remove it when the verdict is set by hand.
 */
export const HELD_PROMISES: ReadonlyMap<string, string> = new Map([
  // Bet. 2026/27:FiU12 (an utskottsinitiativ, no bill) moves the AI part; owner wants in_progress,
  // which needs a planning document that does not exist yet.
  ['val2026-l-stark-europas-egen-kapacitet-inom-halvledare-molntjanster', 'hemsida-4eyf'],
]);

/** Verdicts set only by an individual assessment, never recomputed by a link run. */
const INDIVIDUAL_VERDICTS: ReadonlySet<string> = new Set(['unfulfilled', 'abandoned', 'broken']);

/**
 * `broken` set by a model run (the contrary-decision check, hemsida-fu6g) is not final: if the party
 * later delivers within the term, the law-backed verdict replaces it and `broken` goes to history,
 * where the reasoning step reads it to tell the whole story. Nothing else moves it: a rerun that
 * would only land on `in_progress` or `unassessed` keeps the break.
 */
const isAiBroken = (p: PromiseRecord) =>
  p.verdict.value === 'broken' && p.verdict.assessedBy === 'ai';
const DELIVERED_AFTER_BREAK: ReadonlySet<string> = new Set(['partially_fulfilled', 'fulfilled']);

/**
 * Returns null when the promise must not be touched or nothing would change.
 *
 * Eligible: `unassessed` promises (Riksdag evidence already there is kept and new documents are
 * merged in by dok_id) and promises whose verdict this tool set earlier (`assessedBy: "ai"`), which
 * are recomputed from the newest judgements: their Riksdag evidence is replaced, and the earlier
 * verdict goes to `history` when its value changes. Any other verdict is left alone.
 *
 * `rejected` holds the dok_ids (Riksdag documents, or `sfs-YYYY-N` laws) on the committed rejection
 * list for this promise (`rejected-candidates.json`): they never become evidence, existing entries
 * for them are dropped, and a promise left with no supporting planning evidence stays unassessed.
 */
export function applyLinks(promise: PromiseRecord, ...rest: ApplyLinksRest): Applied | null {
  const applied = applyLinksComputed(promise, ...rest);
  if (isAiBroken(promise) && !(applied && DELIVERED_AFTER_BREAK.has(applied.verdict.value))) {
    return null;
  }
  // A verdict resting on a hand-added law cannot be recomputed from the linked propositions, so a
  // run never lowers it (hemsida-qlbn); it still takes the run's other evidence changes. If those
  // removed something else the old verdict needs (its only planning document), the computed one
  // stands, and the CLI's downgrade guard sees it.
  const [, , , , sfs, rejected = new Set<string>()] = rest;
  if (
    applied &&
    sfs &&
    promise.type === 'legislative' &&
    verdictProgressRank(applied.verdict.value) < verdictProgressRank(promise.verdict.value) &&
    handAddedSfs(promise, applied.evidence, sfs, rejected).length > 0 &&
    promiseSchema.safeParse({ ...promise, evidence: applied.evidence }).success
  ) {
    return sameEvidenceSet(applied.evidence, promise.evidence)
      ? null
      : { evidence: applied.evidence, verdict: promise.verdict };
  }
  return applied;
}

type ApplyLinksRest =
  Parameters<typeof applyLinksComputed> extends [unknown, ...infer R] ? R : never;

function applyLinksComputed(
  promise: PromiseRecord,
  rawPairs: readonly JudgedPair[],
  docs: ReadonlyMap<string, StoreDocument>,
  today: string,
  decidedBy: ReadonlyMap<string, readonly string[]> = new Map(),
  sfs?: SfsInput,
  rejected: ReadonlySet<string> = new Set(),
  dirOverrides: readonly DirOverride[] = [],
  /** Bet dok_ids with a real recorded decision (`isBetDecided`). Omitted = assume all are decided. */
  decidedBets?: ReadonlySet<string>,
  /** Hand-set relevance and notes (tools/relevance-overrides.json); they win over every judgement. */
  relevanceOverrides: RelevanceOverrides = {},
): Applied | null {
  const pairs = withDirOverrides(promise, rawPairs, docs, dirOverrides).map((p) =>
    withRelevanceOverride(p, relevanceOverrides),
  );
  if (applyLinksIneligibility(promise, sfs, rejected) !== null) return null;
  const rerunAi = promise.verdict.assessedBy === 'ai';
  // With SFS input the sfs entries are recomputed from the judgements; otherwise they stay as they are.
  const useSfs = !!sfs && promise.type === 'legislative';
  const allRiksdag = promise.evidence.filter(isRiksdagEvidence);
  const existingSfs = useSfs ? allRiksdag.filter((e) => e.kind === 'sfs') : [];
  const existingRiksdag = useSfs ? allRiksdag.filter((e) => e.kind !== 'sfs') : allRiksdag;
  const otherEvidence = promise.evidence.filter((e) => !isRiksdagEvidence(e));

  // A `bet` evidence entry inherently means a decision (docs/data-model.md): there is no "pending"
  // evidence kind, so any betänkande kept as evidence reads as "the Riksdag decided this". When
  // `decidedBets` is known, a bet not in it is left out of evidence entirely -- whatever stage the
  // judge gave the pair. `preparatory` is NOT exempt: it is the judge's label for a planned bet with
  // no vote outcome yet, so a `preparatory` pair is exactly as capable of being an undecided bet as a
  // `definitive` one (hemsida-itie review round 3 -- round 2 wrongly gated on `stage === 'definitive'`
  // only, which left a `preparatory`-staged undecided bet in evidence, and from there
  // `write-reasoning.ts` defaults any unjudged `bet` evidence item to "(beslut)" regardless of the
  // committed pair's own stage). `decidedBets` omitted keeps the old behaviour (every bet assumed
  // decided), so unrelated tests are unaffected.
  const notYetDecidedBet = (doc: StoreDocument): boolean =>
    doc.doktyp === 'bet' && decidedBets !== undefined && !decidedBets.has(doc.dok_id);
  // Nor is a decision of the next term's Riksdag evidence on this term's promise.
  const lateBet = (doc: StoreDocument): boolean =>
    doc.doktyp === 'bet' && decidedAfterTerm({ bets: [doc.rm] }, promise.term);

  const byDoc = new Map<string, { pair: JudgedPair; doc: StoreDocument }>();
  const against = new Map<string, { pair: JudgedPair; doc: StoreDocument }>();
  const rejectedMotions = new Set<string>();
  for (const pair of pairs) {
    if (!pair.proposed || pair.label === 'no_match') continue;
    if (rejected.has(pair.document_id)) continue;
    // `background` = only mentions the topic or rejects motions about it: not evidence of action.
    if (pair.stage === 'background') continue;
    const doc = docs.get(pair.document_id);
    if (!doc || !['dir', 'sou', 'ds', 'prop', 'bet'].includes(doc.doktyp) || isSkrivelse(doc))
      continue;
    if (notYetDecidedBet(doc) || lateBet(doc)) continue;
    if (pair.label === 'contradicts') {
      if (!pair.handSet && (pair.notContradiction || falseContradiction(pair, doc))) {
        rejectedMotions.add(doc.dok_id);
        continue;
      }
      against.set(doc.dok_id, { pair, doc });
      continue;
    }
    const seen = byDoc.get(doc.dok_id);
    if (!seen || (seen.pair.label === 'partial' && pair.label === 'match')) {
      byDoc.set(doc.dok_id, { pair, doc });
    }
  }

  // A proposition's deciding betänkande is evidence next to it, with the proposition's relevance.
  for (const { pair, doc } of [...byDoc.values()]) {
    if (doc.doktyp !== 'prop' || isBudgetProp(doc)) continue;
    const deciding = decidedBy.get(doc.dok_id) ?? [];
    // Many deciding bets means a budget-like bill whose every utskott handles a slice of it.
    if (deciding.length > MAX_DECIDING_BETS) continue;
    for (const betId of deciding) {
      const bet = docs.get(betId);
      if (!bet || bet.doktyp !== 'bet' || byDoc.has(bet.dok_id) || rejected.has(betId)) continue;
      // A deciding betänkande judged to work against the promise (the Riksdag rejected the bill, or
      // the part of it the promise is about) stays `contradicts`; it is not support by inheritance.
      if (against.has(betId)) continue;
      if (notYetDecidedBet(bet) || lateBet(bet)) continue;
      // The proposition's hand-set note is about the proposition; the betänkande has its own.
      const inherited = withRelevanceOverride(
        { ...pair, document_id: betId, stage: 'definitive', handSet: undefined },
        relevanceOverrides,
      );
      (inherited.label === 'contradicts' ? against : byDoc).set(bet.dok_id, {
        pair: inherited,
        doc: bet,
      });
    }
  }

  const entries = [...byDoc.values()].sort(
    (a, b) => a.doc.datum.localeCompare(b.doc.datum) || a.doc.dok_id.localeCompare(b.doc.dok_id),
  );
  const planning = entries.filter((e) => PLANNING.has(e.doc.doktyp));
  // A budget bill's chapter counts toward `hasPlanning` only when it actually delivers a law for
  // this promise (the same test `useSfs` uses below) or sits next to another supporting planning
  // document: on its own it usually just continues funding that was already there, not new
  // government action (hemsida-1ds7). Evidence is still attached either way.
  const deliversLaw = (propId: string): boolean =>
    useSfs &&
    (sfs!.byProp[propId] ?? []).some((k) => {
      const j = sfs!.judgements.get(`${promise.id}::${k}`);
      const law = sfs!.laws[k];
      return (
        !rejected.has(k) &&
        !!j &&
        j.label !== 'none' &&
        !(law && decidedAfterTerm(law, promise.term))
      );
    });
  const actionPlanning = planning.filter((e) => !isBudgetProp(e.doc) || deliversLaw(e.doc.dok_id));
  // A document working against the promise is evidence on any eligible promise, but a full/partial
  // judgement of the same document wins. It never counts toward the verdict (see hasPlanning).
  const judged = new Set(pairs.map((p) => p.document_id));
  const contradicting = [...against.values()]
    .filter((e) => !byDoc.has(e.doc.dok_id))
    .sort(
      (a, b) => a.doc.datum.localeCompare(b.doc.datum) || a.doc.dok_id.localeCompare(b.doc.dok_id),
    );
  // A committed betänkande keeps its date: some store the decision date, which the store document
  // (publication date) cannot give back (hemsida-x5vz).
  const committedBetDates = new Map(
    promise.evidence
      .filter(isRiksdagEvidence)
      .filter((e) => e.kind === 'bet')
      .map((e) => [e.dok_id, e.date]),
  );
  const fresh = [...entries, ...contradicting].map((e) => {
    const built = evidenceFor(e.pair, e.doc);
    const committed = committedBetDates.get(built.dok_id);
    return committed ? { ...built, date: committed } : built;
  });
  // An AI verdict's evidence is exactly what the judgements support now; for an unassessed promise
  // the evidence already there stays and new documents are added.
  // Evidence no judgement in this run mentions came from elsewhere (an earlier run, a hand edit):
  // only what the judge now rejects is dropped.
  // A `contradicts` entry written by an earlier run for a betänkande that only rejects motions goes too.
  const existingKept = existingRiksdag.filter(
    (e) =>
      !rejected.has(e.dok_id) && !(e.relevance === 'contradicts' && rejectedMotions.has(e.dok_id)),
  );
  // A hand-added skr/mot entry is never rebuilt from a pair (`isSkrivelse`, and `mot` is not a pair
  // kind), so it counts as unjudged even when this run judged its document.
  const unjudged = existingKept.filter(
    (e) => !judged.has(e.dok_id) || HAND_ADDED_KINDS.has(e.kind),
  );
  const riksdag: RiksdagEvidence[] = rerunAi
    ? [...unjudged, ...fresh.filter((f) => !unjudged.some((x) => x.dok_id === f.dok_id))].sort(
        (a, b) => a.date.localeCompare(b.date) || a.dok_id.localeCompare(b.dok_id),
      )
    : [
        ...existingKept,
        ...fresh.filter((f) => !existingKept.some((x) => x.dok_id === f.dok_id)),
      ].sort((a, b) => a.date.localeCompare(b.date) || a.dok_id.localeCompare(b.dok_id));
  const byDate = (a: RiksdagEvidence, b: RiksdagEvidence) =>
    a.date.localeCompare(b.date) || a.dok_id.localeCompare(b.dok_id);
  const handSfs = useSfs ? handAddedSfs(promise, riksdag, sfs!, rejected) : [];
  const handSfsIds = new Set(handSfs.map((e) => e.dok_id));
  let evidence: Evidence[] = [...otherEvidence, ...[...riksdag, ...handSfs].sort(byDate)];

  // An `outcome` promise is judged on a measured result, never on Riksdag documents alone
  // (docs/data-model.md, "Outcome promises"): a prop or dir on the same topic proves action, not the
  // outcome, so `applyLinks` never promotes one to `in_progress` and leaves it unassessed instead.
  const hasPlanning =
    promise.type === 'outcome'
      ? false
      : rerunAi
        ? actionPlanning.length > 0 ||
          unjudged.some(
            (e) =>
              isSupporting(e) &&
              PLANNING.has(e.kind) &&
              (!isBudgetPropEvidence(e) || deliversLaw(e.dok_id)),
          )
        : actionPlanning.length > 0 ||
          riksdag.some(
            (e) =>
              isSupporting(e) &&
              PLANNING.has(e.kind) &&
              (!isBudgetPropEvidence(e) || deliversLaw(e.dok_id)),
          );
  const sameEvidence =
    JSON.stringify(riksdag.map((e) => [e.dok_id, e.relevance])) ===
    JSON.stringify(existingRiksdag.map((e) => [e.dok_id, e.relevance]));

  // A `no_evidence` verdict says the documents already attached do not move the promise forward
  // (docs/data-model.md), either set below for documents that do not qualify, or by an individual
  // reading, e.g. a proposal that only restores the level in force when the promise was made
  // (hemsida-z90k). A rerun must not turn the same documents back into `in_progress`, nor fall back
  // to `unassessed`: the verdict is kept, and only evidence that changes nothing about it (a
  // deciding betänkande, a new note) is merged. It is recomputed as usual once a supporting
  // dir/sou/ds/prop that is not in its evidence yet arrives, or a law of a linked proposition is
  // judged to deliver something.
  if (
    promise.verdict.value === 'no_evidence' &&
    !actionPlanning.some(
      (e) => !existingRiksdag.some((x) => x.dok_id === e.doc.dok_id) || deliversLaw(e.doc.dok_id),
    )
  ) {
    if (sameEvidence) return null;
    // This tool's own text lists the documents, so it follows the evidence; a hand-written one
    // stays as it is. With no Riksdag document left the promise falls back below.
    // A hand-written text is kept only while a document it cites is still there: one whose cited
    // documents were all rejected would no longer back the verdict (checkVerdictEvidence).
    const mechanical = isMechanicalNoEvidence(promise, existingRiksdag);
    const keep = mechanical
      ? riksdag.length > 0
      : riksdag.some((e) => promise.verdict.reasoning.includes(e.designation)) ||
        !existingRiksdag.some((e) => promise.verdict.reasoning.includes(e.designation));
    if (keep) {
      return {
        evidence,
        verdict: mechanical
          ? {
              ...promise.verdict,
              reasoning: noEvidenceReasoning(promise.type, riksdag),
              date: today,
            }
          : promise.verdict,
      };
    }
  }

  if (!hasPlanning) {
    // Nothing that shows action. In a running term, a promise that now has Riksdag documents gets
    // `no_evidence` ("documents read, none moves the promise forward", hemsida-chul) with a reasoning
    // that names them and says why they do not count; the earlier verdict goes to history. A promise
    // with no Riksdag document, or one of an ended term (the term-end sweep decides those), keeps
    // the old behaviour: an AI verdict falls back to unassessed (and keeps its old text in history),
    // an unassessed promise only gains evidence.
    if (riksdag.length > 0 && !termHasEnded(promise.term, today)) {
      const reasoning = noEvidenceReasoning(promise.type, riksdag);
      if (
        sameEvidence &&
        promise.verdict.value === 'no_evidence' &&
        promise.verdict.reasoning === reasoning
      )
        return null;
      return {
        evidence,
        verdict: {
          value: 'no_evidence',
          assessedBy: 'ai',
          reasoning,
          date: today,
          // Only this tool's own text is replaced without a trace; a hand-written no_evidence text
          // (an individual reading) goes to history like any other earlier verdict.
          history: isMechanicalNoEvidence(promise, existingRiksdag)
            ? promise.verdict.history
            : [...promise.verdict.history, asHistory(promise.verdict)],
        },
      };
    }
    if (rerunAi) {
      return {
        evidence,
        verdict: {
          value: 'unassessed',
          reasoning: '',
          date: today,
          history: [...promise.verdict.history, asHistory(promise.verdict)],
        },
      };
    }
    return sameEvidence ? null : { evidence, verdict: promise.verdict };
  }

  if (promise.type === 'inquiry') {
    return applyInquiry(promise, evidence, riksdag, entries, rerunAi, sameEvidence, today);
  }

  // SFS: laws reached through the linked propositions. A budget bill counts only when one of its
  // laws delivers something of this promise (see `deliversLaw` above); skrivelser never count.
  let outcome: SfsOutcome | null = null;
  if (useSfs) {
    // A budget proposition counts, as decided and as pending, only if one of its laws has a
    // non-none, non-rejected judgement for this promise; otherwise it is ignored.
    const props = riksdag.filter(
      (e) =>
        e.kind === 'prop' &&
        isSupporting(e) &&
        !(docs.has(e.dok_id) && isBudgetProp(docs.get(e.dok_id)!) && !deliversLaw(e.dok_id)),
    );
    const planning = riksdag.filter(
      (e) => ['dir', 'sou', 'ds'].includes(e.kind) && isSupporting(e),
    );
    const o = sfsOutcome(
      promise.id,
      props,
      planning,
      sfs!,
      rejected,
      promise.term,
      termHasEnded(promise.term, today),
    );
    if (o.laws.length > 0) outcome = o;
  }
  const sfsEntries = outcome ? outcome.laws.map(sfsEvidence) : [];
  // The law that broke the promise (a `contradicts` entry the contrary-decision check wrote) is not
  // one of this tool's judgements: when a later law delivers the promise it stays, so the timeline
  // still shows the break.
  const keptContrarySfs = isAiBroken(promise)
    ? existingSfs.filter(
        (e) =>
          e.relevance === 'contradicts' &&
          !handSfsIds.has(e.dok_id) &&
          !sfsEntries.some((x) => x.dok_id === e.dok_id),
      )
    : [];
  if (useSfs) {
    evidence = [
      ...otherEvidence,
      ...[...riksdag, ...sfsEntries, ...keptContrarySfs, ...handSfs].sort(byDate),
    ];
  }
  const sig = (xs: readonly RiksdagEvidence[]) =>
    JSON.stringify(xs.map((e) => [e.dok_id, e.relevance, e.date, e.note]));
  const sameSfs = sig(sfsEntries) === sig(existingSfs.filter((e) => !handSfsIds.has(e.dok_id)));
  const rawValue = outcome ? outcome.value : 'in_progress';
  // `hasPlanning` above can be satisfied only by a budget-bill chapter that delivers a law
  // (`deliversLaw`), and the law step can still land on `in_progress` (a full law below high
  // confidence, or one with no in-force date yet, see `sfsOutcome`): that bare in_progress, with no
  // OTHER dir/sou/ds/prop backing it, is exactly what the schema's budget-bill rule rejects
  // (hemsida-1ds7, round 3 review) — so fall back to unassessed here too, the same way the
  // `!hasPlanning` branch above does, keeping the evidence (including the sfs entry, shown for
  // context) instead of writing a verdict `promiseSchema.parse` would throw on.
  if (
    rawValue === 'in_progress' &&
    !riksdag.some((e) => isSupporting(e) && PLANNING.has(e.kind) && !isBudgetPropEvidence(e))
  ) {
    if (rerunAi) {
      if (sameEvidence && sameSfs && promise.verdict.value === 'unassessed') return null;
      return {
        evidence,
        verdict: {
          value: 'unassessed',
          reasoning: '',
          date: today,
          history: [...promise.verdict.history, asHistory(promise.verdict)],
        },
      };
    }
    return sameEvidence && sameSfs ? null : { evidence, verdict: promise.verdict };
  }
  const value = rawValue;
  if (rerunAi && sameEvidence && sameSfs && promise.verdict.value === value) return null;

  // `entries` never contains an undecided bet at all (notYetDecidedBet already excluded it above,
  // whatever its stage), so this is just the subset of it staged "definitive".
  const decided = entries.filter((e) => e.doc.doktyp === 'bet' && e.pair.stage === 'definitive');
  const full = planning.some((e) => e.pair.label === 'match');
  const list = (xs: typeof entries) =>
    xs.map((e) => `${designationOf(e.doc)} (${e.doc.titel})`).join('; ');
  const reasoning = [
    `${planning.length === 1 ? 'Ett dokument' : 'Dokument'} i riksdagens register visar att åtgärden pågår: ${list(planning)}.`,
    full
      ? planning.length === 1
        ? 'Dokumentet behandlar hela löftet.'
        : 'Minst ett av dokumenten behandlar hela löftet.'
      : planning.length === 1
        ? 'Dokumentet behandlar bara en del av löftet.'
        : 'Dokumenten behandlar bara delar av löftet.',
    opposedSentence(riksdag),
    ...(outcome
      ? [
          decided.length > 0 ? `Riksdagen har även fattat beslut i ${list(decided)}.` : '',
          sfsReasoning(outcome, today),
        ]
      : promise.type === 'legislative'
        ? [
            decided.length > 0
              ? `Riksdagen har även fattat beslut i ${list(decided)}, men ingen SFS-författning är kopplad till löftet, så det bedöms inte som uppfyllt.`
              : 'Ingen SFS-författning är kopplad till löftet, så det bedöms inte som uppfyllt.',
          ]
        : [decided.length > 0 ? `Riksdagen har även fattat beslut i ${list(decided)}.` : '']),
  ]
    .filter((t) => t !== '')
    .join(' ');

  // Same value as before: update in place. A changed value moves the earlier verdict to history.
  const sameValue = rerunAi && promise.verdict.value === value;
  return {
    ...(outcome && outcome.later.length > 0 ? { later: outcome.later } : {}),
    evidence,
    verdict: {
      value,
      assessedBy: 'ai',
      reasoning,
      date: today,
      history: sameValue
        ? promise.verdict.history
        : [...promise.verdict.history, asHistory(promise.verdict)],
    },
  };
}

/**
 * Verdict for an inquiry promise: the directive that appoints the inquiry is the deliverable. See the
 * header comment; the evidence list is already built by the caller.
 */
function applyInquiry(
  promise: PromiseRecord,
  evidence: Evidence[],
  riksdag: readonly RiksdagEvidence[],
  entries: readonly { pair: JudgedPair; doc: StoreDocument }[],
  rerunAi: boolean,
  sameEvidence: boolean,
  today: string,
): Applied | null {
  const dirs = entries.filter((e) => e.doc.doktyp === 'dir');
  const high = (label: JudgedPair['label']) =>
    dirs.filter((e) => e.pair.label === label && e.pair.confidence === 'high');
  const value: 'fulfilled' | 'partially_fulfilled' | 'in_progress' =
    high('match').length > 0
      ? 'fulfilled'
      : high('partial').length > 0
        ? 'partially_fulfilled'
        : 'in_progress';
  if (rerunAi && sameEvidence && promise.verdict.value === value) return null;

  const list = (xs: readonly { doc: StoreDocument }[]) =>
    xs.map((e) => `${designationOf(e.doc)} (${e.doc.titel})`).join('; ');
  const dirDocs =
    value === 'fulfilled'
      ? high('match')
      : value === 'partially_fulfilled'
        ? high('partial')
        : dirs;
  const later = entries.filter(
    (e) => ['sou', 'ds'].includes(e.doc.doktyp) && dirDocs.some((d) => e.doc.datum > d.doc.datum),
  );
  const plural = dirDocs.length > 1;
  // A supplementary directive changes an inquiry that already exists; it does not appoint one.
  const supplementary =
    dirDocs.length > 0 && dirDocs.every((d) => /^Tilläggsdirektiv/i.test(d.doc.titel.trim()));
  const reasoning = [
    value === 'in_progress'
      ? `${entries.length === 1 ? 'Ett dokument' : 'Dokument'} i riksdagens register hör till löftet: ${list(entries)}.`
      : supplementary
        ? `Regeringen gav en redan tillsatt utredning ett ändrat uppdrag genom ${plural ? 'tilläggsdirektiven' : 'tilläggsdirektivet'} ${list(dirDocs)}, daterat ${[...new Set(dirDocs.map((d) => d.doc.datum))].join(', ')}.`
        : `Regeringen har tillsatt utredningen genom ${plural ? 'kommittédirektiven' : 'kommittédirektivet'} ${list(dirDocs)}, daterat ${[...new Set(dirDocs.map((d) => d.doc.datum))].join(', ')}.`,
    value === 'fulfilled'
      ? 'Direktivet behandlar hela löftet, så löftet om en utredning bedöms som uppfyllt.'
      : value === 'partially_fulfilled'
        ? 'Direktivet behandlar bara en del av löftet, så det bedöms som delvis uppfyllt.'
        : 'Dokumenten visar inte ett direktiv som tillsätter den utredning löftet gäller, så löftet bedöms inte som uppfyllt.',
    later.length > 0
      ? `${later.length === 1 ? 'Utredningens betänkande' : 'Betänkanden'} ${list(later)} visas som underlag och påverkar inte bedömningen.`
      : '',
    opposedSentence(riksdag),
  ]
    .filter((t) => t !== '')
    .join(' ');

  const sameValue = rerunAi && promise.verdict.value === value;
  return {
    evidence,
    verdict: {
      value,
      assessedBy: 'ai',
      reasoning,
      date: today,
      history: sameValue
        ? promise.verdict.history
        : [...promise.verdict.history, asHistory(promise.verdict)],
    },
  };
}

/**
 * The `decidedBets` to apply to `promise`: the confirmed ones plus its committed betänkanden whose
 * status is unknown (`known` is false: no fetched XML, e.g. a partial local cache). A committed
 * `bet` entry already records a decision, so a cache gap must not remove it. One whose XML is read
 * and shows no decision is not added (hemsida-itie), and neither is an uncommitted unknown one.
 */
export function decidedBetsFor(
  promise: PromiseRecord,
  decidedBets: ReadonlySet<string>,
  known: (dokId: string) => boolean,
): ReadonlySet<string> {
  const unknown = promise.evidence
    .filter(isRiksdagEvidence)
    .filter((e) => e.kind === 'bet' && !known(e.dok_id))
    .map((e) => e.dok_id);
  return unknown.length ? new Set([...decidedBets, ...unknown]) : decidedBets;
}

/**
 * Committed deciding betänkanden that may have been left behind by a dropped proposition
 * (hemsida-jd6). Report only: nothing is removed, because the evidence does not record whether a
 * betänkande was inherited through `decidedBy` or judged on its own. Listed are supporting `bet`
 * entries that survive the run (`after`), that no run passed accepts, and that decide a proposition
 * which is rejected for the promise or was evidence before the run and no longer is, while none of
 * the propositions they decide stays. Budget bills and bills with more than `MAX_DECIDING_BETS`
 * deciding betänkanden never have a betänkande inherited, and a hand-set relevance override marks
 * the entry as curated; none of these is listed.
 */
export function orphanedBetCandidates(
  before: PromiseRecord,
  after: readonly Evidence[],
  opts: {
    docs: ReadonlyMap<string, StoreDocument>;
    decidedBy: ReadonlyMap<string, readonly string[]>;
    /** The pairs of EVERY run passed, not only those `mergeRunPairs` keeps for the promise. */
    runs: readonly (readonly JudgedPair[])[];
    rejected?: ReadonlySet<string>;
    relevanceOverrides?: RelevanceOverrides;
  },
): { bet: string; prop: string }[] {
  const rejected = opts.rejected ?? new Set<string>();
  const supporting = (xs: readonly Evidence[]) =>
    new Set(
      xs
        .filter(isRiksdagEvidence)
        .filter((e) => isSupporting(e) && !rejected.has(e.dok_id))
        .map((e) => e.dok_id),
    );
  const accepted = new Set(
    opts.runs
      .flat()
      .filter((p) => p.promise_id === before.id && p.proposed && p.label !== 'no_match')
      .map((p) => p.document_id),
  );
  const committed = supporting(before.evidence);
  const stays = supporting(after);
  const out: { bet: string; prop: string }[] = [];
  for (const e of after.filter(isRiksdagEvidence)) {
    if (e.kind !== 'bet' || !stays.has(e.dok_id) || accepted.has(e.dok_id)) continue;
    if (opts.relevanceOverrides?.[`${before.id}::${e.dok_id}`]) continue;
    const props = [...opts.decidedBy].filter(([, bets]) => bets.includes(e.dok_id));
    if (props.some(([prop]) => stays.has(prop))) continue;
    const lost = props.find(([prop, bets]) => {
      const doc = opts.docs.get(prop);
      return (
        bets.length <= MAX_DECIDING_BETS &&
        !(doc && isBudgetProp(doc)) &&
        (rejected.has(prop) || committed.has(prop))
      );
    });
    if (lost) out.push({ bet: e.dok_id, prop: lost[0] });
  }
  return out;
}

/**
 * `--incremental`: turn the Riksdag evidence already committed on `promise` into judged pairs, as if
 * an earlier run had proposed them, so `applyLinks` treats them as already decided rather than
 * recomputing from only this run's (partial) judgements. `minConfidence` (the run's `min_confidence`
 * threshold) is the synthesized confidence for every pair EXCEPT the directive(s) that specifically
 * drive an inquiry promise's already-recorded `fulfilled` (relevance `full`) or `partially_fulfilled`
 * (relevance `partial`) verdict: `applyInquiry` only counts a directive match at `high` confidence, so
 * without this a partial run with a lower threshold would read that specific directive as not
 * confident enough and demote an already-delivered promise, exactly the downgrade `--incremental`
 * must not cause. The exception is scoped this narrowly (inquiry only, `dir` only, relevance matching
 * the verdict) so it never hands an unrelated document or promise type a confidence it never earned.
 *
 * Only `dir`/`sou`/`ds`/`prop`/`bet` evidence is turned into a pair — the kinds `applyLinks`'s own
 * pair-to-evidence pipeline (`byDoc`) can produce. `skr` and `mot` entries are hand-curated (a `skr`
 * is a regeringsskrivelse added by hand for an `other_action` promise, filed under doktyp `prop` in
 * the store but never a pair there: `isSkrivelse` excludes it from `byDoc`) and left out of synthesis
 * entirely; synthesizing one would mark its document "judged this run" and then have it filtered out
 * by that same exclusion, permanently dropping committed evidence `applyLinks` was never going to
 * revise anyway. They are unaffected either way: `applyLinks` already keeps anything not judged this
 * run via its "unjudged" passthrough, same as a document no longer in `docs`, left out here for the
 * same reason — nothing committed is ever dropped.
 */
const PAIRABLE_KINDS: ReadonlySet<string> = new Set(['dir', 'sou', 'ds', 'prop', 'bet']);

export function synthesizeBaselinePairs(
  promise: PromiseRecord,
  docs: ReadonlyMap<string, StoreDocument>,
  minConfidence: JudgedPair['confidence'],
): JudgedPair[] {
  const riksdag = promise.evidence
    .filter(isRiksdagEvidence)
    .filter((e) => PAIRABLE_KINDS.has(e.kind));
  const pairs: JudgedPair[] = [];
  for (const e of riksdag) {
    const doc = docs.get(e.dok_id);
    if (!doc) continue;
    const label: JudgedPair['label'] =
      e.relevance === 'full' ? 'match' : e.relevance === 'partial' ? 'partial' : 'contradicts';
    const inquiryVerdictDriver =
      promise.type === 'inquiry' &&
      doc.doktyp === 'dir' &&
      ((promise.verdict.value === 'fulfilled' && e.relevance === 'full') ||
        (promise.verdict.value === 'partially_fulfilled' && e.relevance === 'partial'));
    pairs.push({
      promise_id: promise.id,
      document_id: e.dok_id,
      label,
      stage: doc.doktyp === 'bet' ? 'definitive' : 'preparatory',
      confidence: inquiryVerdictDriver ? 'high' : minConfidence,
      proposed: true,
    });
  }
  return pairs;
}

/**
 * `--incremental`: turn the `sfs` evidence already committed on `promise` into SFS judgements, as if
 * an earlier judge run had produced them. A `full` law counts as `high` confidence only when the
 * promise's current verdict is `fulfilled` (which, per `sfsOutcome`, requires some full law to already
 * be high confidence and unblocked; re-reading every full-relevance law as high then cannot raise the
 * verdict any further than it already is, so it is safe even when more than one full law is present).
 * `partially_fulfilled` does NOT get this: it can be reached by a law other than this one (a sibling
 * `weaker`/undated law, or a different non-full law), so a full-relevance law on a partially_fulfilled
 * promise stays `medium` ("medium fulls need confirmation") rather than assuming it was the one that
 * earned the verdict.
 *
 * A non-full law is synthesized as `partial` when the promise is already `fulfilled`, `weaker`
 * otherwise. The evidence schema does not keep the original `partial`/`weaker` distinction, and
 * `weaker` blocks `fulfilled` (`sfsOutcome`'s `blocked`) while `partial` does not — so guessing
 * `weaker` on an already-`fulfilled` promise is self-contradictory (a `weaker` law could never have
 * coexisted with `fulfilled` in the first place) and would wrongly recompute it down to
 * `partially_fulfilled`, which then trips the downgrade guard and makes the CLI skip the whole
 * promise, silently dropping this run's new evidence for it too. Guessing `partial` there is safe:
 * `fulfilled` only needed a law to be full and high confidence, not this non-full one. Away from
 * `fulfilled`, `weaker` is the conservative guess (it only ever adds blocking, never removes it); a
 * law actually judged `partial`/`full` this run still overrides either guess via
 * `mergeSfsJudgementsNeverLower` (comparing whole judgements, `full` > `partial` > `weaker`).
 */
export function synthesizeBaselineSfs(promise: PromiseRecord): Map<string, SfsJudgement> {
  const fulfilled = promise.verdict.value === 'fulfilled';
  const out = new Map<string, SfsJudgement>();
  for (const e of promise.evidence.filter(isRiksdagEvidence).filter((e) => e.kind === 'sfs')) {
    out.set(`${promise.id}::${e.dok_id}`, {
      label: e.relevance === 'full' ? 'full' : fulfilled ? 'partial' : 'weaker',
      confidence: e.relevance === 'full' && fulfilled ? 'high' : 'medium',
      missing_sv: e.note ?? '',
    });
  }
  return out;
}

const RELEVANCE_RANK: Record<RiksdagEvidence['relevance'], number> = {
  contradicts: 0,
  partial: 1,
  full: 2,
};

/**
 * Reconcile `applyLinks`'s recomputed Riksdag evidence (including `sfs`, also a `RiksdagEvidence`
 * kind) against what is actually committed on `promise`, for `--incremental`: `applyLinks` always
 * rebuilds an entry it touches from scratch (`evidenceFor` / `sfsEvidence`), which sets `note: null`
 * and drops `votes`/`vote_point` regardless of whether anything about that entry actually changed —
 * harmless for a normal run (it only ever touches documents this run's own judge actually saw), but
 * `--incremental` synthesizes a pair for EVERY committed entry, so every one of them would lose its
 * note and votes on every single run. For a document present in both, the committed entry is kept
 * verbatim (note, votes, vote_point, everything) UNLESS the result's relevance for it is a genuine
 * raise (`full` > `partial` > `contradicts`): a committed note describes the OLD relevance (e.g. "only
 * covers part of it"), so it would read wrong next to a raised one (and a full SFS law's note from an
 * earlier, lower-relevance judgement could even read wrong next to a now-`fulfilled` verdict, a
 * combination the non-incremental path can never produce since `sfsEvidence` always nulls a full law's
 * note). A raise therefore takes the result's `note` along with its `relevance`. Only with
 * `refreshSfsNotes` (opt-in, never in CI) does an `sfs` entry whose relevance stays the same take the
 * result's note when it is a new, non-empty gap text (hemsida-iliq); everything else
 * `applyLinks` never recomputes at all either way (`votes`, `vote_point`, `figures`) stays as
 * committed, raise or not. A committed entry missing from the result entirely (the SFS store no
 * longer links its law to a proposition, `isSkrivelse` filtered a hand-curated `skr`/`mot` entry
 * out, or any other mismatch
 * between what `applyLinks`'s pipeline can reconstruct and what is committed) is carried through
 * unchanged, UNLESS it is on the rejection list, is an `sfs` entry whose law was decided after the
 * promise's term or a `bet` from a riksmöte after it (`decidedAfterTerm`), or is a `contradicts` entry whose document this run's
 * own `onlyRejectsMotions` check would also drop (a legitimate removal, not a side effect of
 * `--incremental`). A document only in the result (a genuinely new one this run found) is kept as
 * computed.
 */
function reconcileCommittedRiksdagEvidence(
  promise: PromiseRecord,
  resultEvidence: readonly Evidence[],
  docs: ReadonlyMap<string, StoreDocument>,
  rejected: ReadonlySet<string>,
  laws: SfsInput['laws'] = {},
  refreshSfsNotes = false,
): Evidence[] {
  const committedRiksdag = promise.evidence.filter(isRiksdagEvidence);
  const resultRiksdag = resultEvidence.filter(isRiksdagEvidence);
  const resultByDocId = new Map(resultRiksdag.map((e) => [e.dok_id, e]));
  const handled = new Set<string>();
  const reconciled: RiksdagEvidence[] = [];
  for (const committed of committedRiksdag) {
    handled.add(committed.dok_id);
    if (rejected.has(committed.dok_id)) continue;
    const law = committed.kind === 'sfs' ? laws[committed.dok_id] : undefined;
    if (law && decidedAfterTerm(law, promise.term)) continue;
    // `Bet. 2026/27:SoU3`: the riksmöte is in the designation, so no store document is needed.
    const betRm = committed.kind === 'bet' ? committed.designation.replace(/^Bet\. /, '') : null;
    if (betRm && decidedAfterTerm({ bets: [betRm] }, promise.term)) continue;
    const fresh = resultByDocId.get(committed.dok_id);
    if (!fresh) {
      const doc = docs.get(committed.dok_id);
      const droppedOnPurpose =
        committed.relevance === 'contradicts' &&
        !!doc &&
        onlyRejectsMotions({ ...PLACEHOLDER_PAIR, document_id: committed.dok_id }, doc);
      if (!droppedOnPurpose) reconciled.push(committed);
      continue;
    }
    if (RELEVANCE_RANK[fresh.relevance] <= RELEVANCE_RANK[committed.relevance]) {
      // Opt-in only (`refreshSfsNotes`, `apply-links --refresh-sfs-notes --ids`, hemsida-iliq): an
      // `sfs` note with the relevance unchanged takes the new gap text of the judgement that won.
      // Off by default because a committed note is often a later hand rewrite that neither the
      // judge's nor the override's text knows about (PR #505 review); CI never passes it. An empty
      // new note never wipes a committed one (an override without `missing_sv`).
      const refreshNote =
        refreshSfsNotes &&
        committed.kind === 'sfs' &&
        fresh.relevance === committed.relevance &&
        !!fresh.note &&
        fresh.note !== committed.note;
      reconciled.push(refreshNote ? { ...committed, note: fresh.note } : committed);
      continue;
    }
    // Only relevance and note come from the result; everything else `applyLinks` never
    // recomputes (votes, vote_point, figures) stays as committed, raise or not.
    reconciled.push({ ...committed, relevance: fresh.relevance, note: fresh.note });
  }
  for (const fresh of resultRiksdag) {
    if (!handled.has(fresh.dok_id)) reconciled.push(fresh);
  }
  const other = resultEvidence.filter((e) => !isRiksdagEvidence(e));
  const sorted = reconciled.sort(
    (a, b) => a.date.localeCompare(b.date) || a.dok_id.localeCompare(b.dok_id),
  );
  return [...other, ...sorted];
}

/** A pair with no `reason`, so `onlyRejectsMotions` falls back to the doc text alone (no judge note is kept on evidence to check against). */
const PLACEHOLDER_PAIR: JudgedPair = {
  promise_id: '',
  document_id: '',
  label: 'contradicts',
  stage: 'preparatory',
  confidence: 'low',
  proposed: true,
};

/** Whether two Riksdag/SFS evidence arrays are the same set of entries, in any order. */
function sameEvidenceSet(a: readonly Evidence[], b: readonly Evidence[]): boolean {
  const key = (xs: readonly Evidence[]) =>
    JSON.stringify([...xs].sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y))));
  return key(a) === key(b);
}

/** The distinct reasons `applyLinksIncremental` can return null for (code review #367, blocking
 * finding #2): a caller that reports WHY nothing changed must not collapse these into one generic
 * sentence, since they are not the same situation for a submitter. */
export const APPLY_LINKS_NO_CHANGE_REASONS = [
  'unmanaged_type',
  'held_for_decision',
  'expired',
  'not_ai_assessed',
  'unreproducible_verdict',
  'curated_planning_evidence',
  'no_actual_change',
] as const;
export type ApplyLinksNoChangeReason = (typeof APPLY_LINKS_NO_CHANGE_REASONS)[number];

/**
 * The downgrade guard's merge (tools/apply-links.ts): a run that would lower a fulfilled /
 * partially_fulfilled verdict keeps the committed verdict, and its evidence becomes the committed
 * Riksdag evidence plus only the documents this run adds that are not there yet (hemsida-jbi5).
 * `applied.evidence` cannot be used wholesale: it was recomputed from the same partial input that
 * caused the downgrade, so it can lack the very evidence (e.g. the sfs law) the kept verdict needs.
 * An existing entry is never changed by this path. A committed entry on the rejection list is
 * dropped, as `applyLinks` would drop it (hemsida-7fln); the caller must check the result still
 * validates, since a dropped entry may be what the kept verdict rests on. The kept verdict's
 * reasoning is not rewritten here: the promise lands in `--touched-out`, so the CI write-reasoning
 * step rewrites it from the merged evidence (a manual run is told by `keptReasoningRemovals`); a `contradicts` document merged under a fulfilled
 * verdict never counts toward the verdict (docs/data-model.md, "Motverkar"). Null when nothing
 * changes.
 */
export function mergeUnderKeptVerdict(
  promise: PromiseRecord,
  applied: Pick<Applied, 'evidence'>,
  rejected: ReadonlySet<string>,
): { applied: Pick<Applied, 'evidence' | 'verdict'>; added: string[]; removed: string[] } | null {
  const committedRiksdag = promise.evidence.filter(isRiksdagEvidence);
  const existingRiksdag = committedRiksdag.filter((e) => !rejected.has(e.dok_id));
  const removed = committedRiksdag.filter((e) => rejected.has(e.dok_id)).map((e) => e.dok_id);
  const existingIds = new Set(committedRiksdag.map((e) => e.dok_id));
  const newRiksdag = applied.evidence
    .filter(isRiksdagEvidence)
    .filter((e) => !existingIds.has(e.dok_id) && !rejected.has(e.dok_id));
  if (newRiksdag.length === 0 && removed.length === 0) return null;
  const mergedRiksdag = [...existingRiksdag, ...newRiksdag].sort(
    (a, b) => a.date.localeCompare(b.date) || a.dok_id.localeCompare(b.dok_id),
  );
  const otherEvidence = promise.evidence.filter((e) => !isRiksdagEvidence(e));
  return {
    applied: { evidence: [...otherEvidence, ...mergedRiksdag], verdict: promise.verdict },
    added: newRiksdag.map((e) => e.dok_id),
    removed,
  };
}

/**
 * A kept reasoning text can describe or cite a document the run took out of the evidence
 * (hemsida-7tbl): the hand-added-sfs guard, `mergeUnderKeptVerdict` and a hand-written
 * `no_evidence` text all keep the old words while the evidence changes. Returns the removed
 * documents, with `named` the ones whose designation the text spells out, or null when the text is
 * empty, was rewritten or nothing was removed. Most texts describe documents without naming them,
 * so every removal counts, named or not. Nothing is rewritten here; tools/apply-links.ts warns.
 */
export function keptReasoningRemovals(
  before: Pick<PromiseRecord, 'evidence' | 'verdict'>,
  after: Pick<PromiseRecord, 'evidence' | 'verdict'>,
): { removed: string[]; named: string[] } | null {
  const text = after.verdict.reasoning;
  if (!text || text !== before.verdict.reasoning) return null;
  const left = new Set(after.evidence.filter(isRiksdagEvidence).map((e) => e.dok_id));
  const gone = before.evidence.filter(isRiksdagEvidence).filter((e) => !left.has(e.dok_id));
  if (gone.length === 0) return null;
  // No digit may follow: "Prop. 2025/26:23" is not named by a text that cites "...:235".
  const cites = (designation: string) =>
    new RegExp(`${designation.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\d)`, 'i').test(text);
  return {
    removed: gone.map((e) => e.designation),
    named: gone.filter((e) => cites(e.designation)).map((e) => e.designation),
  };
}

/**
 * The guards that make `applyLinks` leave a promise untouched before it looks at any pair, in order;
 * null when the promise is eligible. The one implementation both `applyLinks` and
 * `explainApplyLinksNoChange` use (hemsida-e318), so a guard added here is reported correctly too.
 */
export function applyLinksIneligibility(
  promise: PromiseRecord,
  sfs: SfsInput | undefined,
  rejected: ReadonlySet<string>,
): Exclude<ApplyLinksNoChangeReason, 'no_actual_change'> | null {
  // Budget promises are judged by the budget flow (anslag and macro data), never by link evidence.
  if (UNMANAGED_TYPES.has(promise.type)) return 'unmanaged_type';
  // An open owner decision (HELD_PROMISES): nothing is changed until it is made.
  if (HELD_PROMISES.has(promise.id)) return 'held_for_decision';
  // `expired` is set only by the term-end sweep; a link run never recomputes or overwrites it.
  if (promise.verdict.value === 'expired') return 'expired';
  // `unfulfilled`, `abandoned` and `broken` come only from an individual assessment that read the
  // documents (docs/data-model.md); this tool cannot reproduce them, so a rerun keeps them.
  if (INDIVIDUAL_VERDICTS.has(promise.verdict.value) && !isAiBroken(promise))
    return 'unreproducible_verdict';
  const rerunAi = promise.verdict.assessedBy === 'ai';
  if (!rerunAi && promise.verdict.value !== 'unassessed') return 'not_ai_assessed';
  // A fulfilled / partially_fulfilled verdict is only reproducible from what this tool reads: laws
  // for a legislative promise (so only with SFS input), a directive for an inquiry. Anywhere else
  // it was set by another flow and recomputing would downgrade it: keep it.
  if (
    ['fulfilled', 'partially_fulfilled'].includes(promise.verdict.value) &&
    !(promise.type === 'inquiry' || (promise.type === 'legislative' && sfs))
  )
    return 'unreproducible_verdict';
  // An opposition-only inquiry promise judged on the party's own motion (hemsida-89cr): this tool
  // never reads motions (they are added by hand), so recomputing would drop the verdict. Keep it.
  if (
    promise.type === 'inquiry' &&
    ['in_progress', 'partially_fulfilled', 'fulfilled'].includes(promise.verdict.value) &&
    promise.evidence.some(
      (e) => isRiksdagEvidence(e) && e.kind === 'mot' && e.relevance !== 'contradicts',
    )
  )
    return 'unreproducible_verdict';
  const useSfs = !!sfs && promise.type === 'legislative';
  const allRiksdag = promise.evidence.filter(isRiksdagEvidence);
  const existingRiksdag = useSfs ? allRiksdag.filter((e) => e.kind !== 'sfs') : allRiksdag;
  // Unassessed with a dir/sou/ds/prop already attached was curated by someone: leave it. A budget-
  // bill chapter alone does not count as that signal (hemsida-1ds7, round 4 review): this tool
  // itself can leave an `unassessed` promise with only a budget-bill chapter as evidence (the
  // lone-chapter and SFS-step fallbacks below), and that must not look hand-curated, or a later run
  // with a real dir/sou/ds/prop would never be allowed to attach it or promote the promise.
  if (
    !rerunAi &&
    existingRiksdag.some(
      (e) =>
        isSupporting(e) &&
        PLANNING.has(e.kind) &&
        !rejected.has(e.dok_id) &&
        !isBudgetPropEvidence(e),
    )
  )
    return 'curated_planning_evidence';
  return null;
}

/**
 * Diagnostic twin of `applyLinksIncremental`'s null return: when that call already returned null
 * for the same `promise`/`sfs`/`rejected`, this runs `applyLinks`'s own early-return guards
 * (`applyLinksIneligibility`, the same function) to say which one actually produced it,
 * instead of a caller guessing or reporting one fixed cause. Only takes the arguments those guards
 * actually read — not `applyLinksIncremental`'s full argument list — since the remaining guards
 * (decided-by/bet-decided filtering, dir overrides, baseline synthesis) never return null
 * themselves; a null that survives all of the above is `applyLinks` running to completion and
 * `applyLinksIncremental`'s own post-reconciliation "nothing actually changed" comparison. Never
 * writes anything; cheap and pure, safe to call purely to explain an already-computed null.
 */
export function explainApplyLinksNoChange(
  promise: PromiseRecord,
  sfs?: SfsInput,
  rejected: ReadonlySet<string> = new Set(),
): ApplyLinksNoChangeReason {
  return applyLinksIneligibility(promise, sfs, rejected) ?? 'no_actual_change';
}

/**
 * `--incremental` entry point: wraps `applyLinks` so that only the pairs/judgements committed
 * evidence does not already reflect can move a promise forward. The committed evidence (Riksdag and,
 * for legislative promises, SFS) is synthesized as already-judged (see `synthesizeBaselinePairs` /
 * `synthesizeBaselineSfs`) and merged with `rawPairs` / `sfs.judgements` so that nothing already
 * committed is ever removed or downgraded: a document judged worse this run than it was before keeps
 * its better, committed label (the dedup in `applyLinks` only ever upgrades partial to match), and an
 * SFS law judged lower this run keeps its better, committed label and confidence (see
 * `mergeSfsJudgementsNeverLower`). The result's evidence is then reconciled against what is actually
 * committed (`reconcileCommittedRiksdagEvidence`), so a note, a vote or a committed entry `applyLinks`
 * cannot reconstruct is never lost.
 *
 * Because that reconciliation can undo a change `applyLinks` thought it made (it compares its own
 * recomputed evidence against committed using flags computed before reconciliation, e.g. `sameSfs`),
 * the final decision of whether anything actually changed is made here, against the ACTUAL committed
 * evidence and verdict value, not against `applyLinks`'s own (possibly stale) judgement — this is what
 * makes a rerun with the same inputs idempotent. A verdict value change still carries `applyLinks`'s
 * own recomputed reasoning/date/history; nothing changing after reconciliation returns null before any
 * of that is written.
 */
export function applyLinksIncremental(
  promise: PromiseRecord,
  rawPairs: readonly JudgedPair[],
  docs: ReadonlyMap<string, StoreDocument>,
  today: string,
  decidedBy: ReadonlyMap<string, readonly string[]> = new Map(),
  sfs?: SfsInput,
  rejected: ReadonlySet<string> = new Set(),
  dirOverrides: readonly DirOverride[] = [],
  minConfidence: JudgedPair['confidence'] = 'low',
  decidedBets?: ReadonlySet<string>,
  /** Take a new non-empty gap note on an `sfs` entry whose relevance is unchanged (default off). */
  opts: { refreshSfsNotes?: boolean; relevanceOverrides?: RelevanceOverrides } = {},
): Applied | null {
  const baselinePairs = synthesizeBaselinePairs(promise, docs, minConfidence);
  const pairs = [...baselinePairs, ...rawPairs];
  const combinedSfs: SfsInput | undefined = sfs
    ? {
        ...sfs,
        judgements: mergeSfsJudgementsNeverLower(synthesizeBaselineSfs(promise), sfs.judgements),
      }
    : sfs;
  const result = applyLinks(
    promise,
    pairs,
    docs,
    today,
    decidedBy,
    combinedSfs,
    rejected,
    dirOverrides,
    decidedBets,
    opts.relevanceOverrides,
  );
  if (!result) return null;
  const evidence = reconcileCommittedRiksdagEvidence(
    promise,
    result.evidence,
    docs,
    rejected,
    sfs?.laws,
    opts.refreshSfsNotes ?? false,
  );
  if (
    result.verdict.value === promise.verdict.value &&
    sameEvidenceSet(evidence, promise.evidence)
  ) {
    return null;
  }
  return { ...result, evidence };
}
