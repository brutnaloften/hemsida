/**
 * Year-over-year budget comparison for a promise's own linked bet/prop budget evidence
 * (hemsida-4np.15). For a linked budget document (utgiftsområde bet/prop), find the prior-year
 * counterpart (same organ+title, previous riksmöte, inside the term) and compare it against the
 * promise's own evidence.
 *
 * Ingestion is chronological, so the prior year's document is normally already linked on the
 * promise by the time this runs: that is the PRIMARY source for the comparison (the promise's
 * own earlier evidence figures, latest earlier year, same anslag). When the prior-year
 * counterpart exists in the store but is not yet linked (the candidate search can miss a budget
 * bet, e.g. HC01SoU1 for tido-nationell-forlossningsplan), this proposes it as a new evidence
 * entry with its own figures, for a human/model to add in the same PR -- never written here.
 * The first in-term budget document (no earlier in-term year) falls back to the existing ESV
 * baseline (`kind: "budget"` evidence, see docs/data-model.md "Evidence figures and the three
 * tiers").
 *
 * This module is pure logic over already-fetched paragraphs; `tools/budget-comparison-sheet.ts`
 * wires it to the riksdag store and the full-text fetcher/cache.
 */
import { PARTIES } from './schema.ts';
import type { Evidence, EvidenceFigure, PromiseRecord, RiksdagEvidence } from './schema.ts';
import { designationOf } from './apply-links.ts';

type Party = (typeof PARTIES)[number];
import { findPriorYear, isBudgetDocument, type Passage, type StoreDoc } from './eval-brief.ts';

/** True for evidence of a kind that can carry budget `figures` (bet or prop). */
export function isFigureBearingEvidence(
  e: Evidence,
): e is RiksdagEvidence & { kind: 'bet' | 'prop' } {
  return e.kind === 'bet' || e.kind === 'prop';
}

/** Speaker roles `EvidenceFigure` accepts. */
const FIGURE_ROLES = ['government', 'committee', 'reservation', 'statement'] as const;
type FigureRole = (typeof FIGURE_ROLES)[number];

/**
 * Maps a `Passage.speaker` label (see `annotateParagraphs` in riksdag-text.ts) to the figure
 * speaker shape, or null when the speaker is not an authoritative source for a stated intention
 * (an inquiry reference, an unknown sender, an appendix): those passages are never turned into a
 * proposed figure, only shown as supporting context.
 */
export function speakerFromLabel(label: string): { role: FigureRole; party?: Party } | null {
  if (label === 'Regeringen' || label === 'Regeringen (refererad)') return { role: 'government' };
  if (label === 'Utskottet (majoriteten)') return { role: 'committee' };
  const reservation = /^Reservation(?:\s*\(([^)]+)\))?$/.exec(label);
  if (reservation) return { role: 'reservation', ...firstParty(reservation[1]) };
  const statement = /^Särskilt yttrande(?:\s*\(([^)]+)\))?$/.exec(label);
  if (statement) return { role: 'statement', ...firstParty(statement[1]) };
  const motion = /^Motion(?:\s*\(([^)]+)\))?$/.exec(label);
  if (motion) return { role: 'statement', ...firstParty(motion[1]) };
  return null;
}

const PARTY_SET: ReadonlySet<string> = new Set(PARTIES);

function firstParty(parties: string | undefined): { party?: Party } {
  const party = parties?.split(',')[0]?.trim();
  return party && PARTY_SET.has(party) ? { party: party as Party } : {};
}

/**
 * Candidate `figures` extracted from amount-bearing passages: one per (passage, amount) pair
 * that has a year and an authoritative speaker. `scope` is the passage's own wording (shortened
 * around the amount by `findPassages`/`sentenceExcerpt`), matching the existing convention for
 * manually-written figures (docs/data-model.md "Evidence figures and the three tiers").
 */
export function figuresFromPassages(passages: readonly Passage[]): EvidenceFigure[] {
  const out: EvidenceFigure[] = [];
  const seen = new Set<string>();
  for (const p of passages) {
    const speaker = speakerFromLabel(p.speaker);
    if (!speaker) continue;
    for (const a of p.amounts) {
      if (a.year === null) continue;
      // Two passages (or a passage matched by more than one term) can yield the exact same
      // (amount, year, quote): the same sentence counted twice, not two distinct intentions.
      const key = `${a.year}|${a.kronor}|${p.text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        year: a.year,
        amount: a.kronor / 1e6,
        scope: p.text,
        tier: 'intention',
        speaker,
        quote: p.text,
      });
    }
  }
  return out;
}

export type PriorYearStatus =
  /** No earlier in-term riksmöte exists for this budget document: first in-term year. */
  | { status: 'first_in_term' }
  /** The document is not a budget bet/prop (utgiftsområde), or is not in the store. */
  | { status: 'not_applicable'; reason: string }
  /** Prior-year counterpart found and already linked as evidence on the promise. */
  | { status: 'linked'; prior: StoreDoc }
  /** Prior-year counterpart found in the store but not linked on the promise: gap filler case. */
  | { status: 'gap'; prior: StoreDoc };

/**
 * Prior-year counterpart lookup for one linked budget bet/prop evidence entry: `findPriorYear`
 * (same organ+title, previous riksmöte, inside the term/store) plus whether that counterpart is
 * already linked as evidence on the SAME promise (ingestion is chronological, so it normally is).
 */
export function lookupPriorYear(
  doc: StoreDoc,
  documents: Record<string, StoreDoc> | readonly StoreDoc[],
  promiseEvidenceDokIds: ReadonlySet<string>,
): PriorYearStatus {
  if (!isBudgetDocument(doc)) {
    return { status: 'not_applicable', reason: 'not a budget bet/prop (utgiftsområde)' };
  }
  const prior = findPriorYear(doc, documents);
  if (!prior) return { status: 'first_in_term' };
  return promiseEvidenceDokIds.has(prior.dok_id)
    ? { status: 'linked', prior }
    : { status: 'gap', prior };
}

export interface EsvBaseline {
  anslag: string;
  years: { from: number; to: number };
  amounts: { before: number; after: number };
  tier: 'ceiling' | 'outcome' | undefined;
}

/** Existing `kind: "budget"` (ESV) evidence on the promise, for the first-in-term fallback. */
export function esvBaselines(promise: PromiseRecord): EsvBaseline[] {
  return promise.evidence
    .filter((e): e is Extract<Evidence, { kind: 'budget' }> => e.kind === 'budget')
    .map((e) => ({
      anslag: `${e.anslag.kod} ${e.anslag.namn}`,
      years: e.years,
      amounts: e.amounts,
      tier: e.tier,
    }));
}

export interface ComparisonMatch {
  current: EvidenceFigure;
  prior: EvidenceFigure;
  /** |current.year - prior.year|: 1 for the ordinary case, but real text can differ (see below). */
  yearGap: number;
  deltaMnKr: number;
  deltaPercent: number | null;
}

/**
 * Candidate pairs of a current-year figure with a prior-year figure, for a human/model to judge.
 * Pairing is NOT restricted to the same wording (a budget line's scope text can differ year to
 * year, e.g. "förlossningsvård och kvinnors hälsa" vs "kvinnors och flickors hälsa och
 * mödravården" for what is, in context, the same anslag line) nor to consecutive parsed years: a
 * bet's own sentence can state the prior year's amount while implying "samma/motsvarande belopp"
 * for its own year without repeating the number (real example: bet 2024/25:SoU1 says "För 2024
 * avsattes 1 600 000 000 kronor ... För 2025 avsätts motsvarande belopp", so the parsed year on
 * the 1.6bn figure is 2024 even though the document itself (rm 2024/25) is about 2025). This
 * returns every (current, prior) pair, sorted by `yearGap` ascending so the most plausible pairs
 * (closest parsed years) come first; the quotes are kept on each figure so the sheet shows the
 * full sentence, never just the numbers, for that judgement.
 */
export function matchFigures(
  current: readonly EvidenceFigure[],
  prior: readonly EvidenceFigure[],
): ComparisonMatch[] {
  const out: ComparisonMatch[] = [];
  for (const c of current) {
    for (const p of prior) {
      out.push({
        current: c,
        prior: p,
        yearGap: Math.abs(c.year - p.year),
        deltaMnKr: c.amount - p.amount,
        deltaPercent: p.amount !== 0 ? ((c.amount - p.amount) / Math.abs(p.amount)) * 100 : null,
      });
    }
  }
  return out.sort((a, b) => a.yearGap - b.yearGap);
}

export interface ProposedEvidence {
  kind: 'bet' | 'prop';
  dok_id: string;
  designation: string;
  title: string;
  date: string;
  url: string;
  relevance: 'partial';
  note: string;
  figures: EvidenceFigure[];
}

/**
 * A draft evidence entry for the gap-filler case, shaped like `riksdagEvidenceSchema`. `designation`,
 * `title` and `url` are built the same way `evidenceFor` builds them for ordinary link-applied
 * evidence (`designationOf`, `titel.trim()`, the store's own `url`), so a pasted-in entry matches
 * the real `Bet. <rm>:<beteckning>`/`Prop. <rm>:<beteckning>` shape instead of the bare `beteckning`.
 */
export function proposeEvidence(doc: StoreDoc, figures: EvidenceFigure[]): ProposedEvidence {
  return {
    kind: doc.doktyp === 'prop' ? 'prop' : 'bet',
    dok_id: doc.dok_id,
    designation: designationOf(doc),
    title: doc.titel.trim(),
    date: doc.datum,
    url: doc.url,
    relevance: 'partial',
    note:
      'Föreslagen av ett automatiskt verktyg: detta är föregångaren i tiden till en redan länkad ' +
      'budgetpost, som inte hittades av kandidatsökningen. Beloppen är utkast och behöver granskas ' +
      'innan de läggs till löftet.',
    figures,
  };
}

export { isBudgetDocument };
export type { Passage, StoreDoc };
