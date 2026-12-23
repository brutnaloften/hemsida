/**
 * Pure data shaping for the agreement page (`/<term>/overenskommelse/<slug>`): the agreement's
 * points grouped by area, the manifesto promises each point matched, and the manifesto promises
 * the agreement did not address. Nothing here names a specific agreement.
 */
import { AREAS } from '@/schema/areas';
import { AGREEMENT_OUTCOMES, type AgreementOutcome, type Evidence } from '@/schema/promise';
import { isAgreement } from '@/lib/timeline';

export interface PageablePromise {
  id: string;
  title: string;
  area: string;
  parties: readonly string[];
  source: { id: string };
  evidence: readonly Evidence[];
}

export interface PromiseLink {
  id: string;
  title: string;
  parties: string[];
}

export interface MatchedLink extends PromiseLink {
  outcome: AgreementOutcome;
}

export interface AgreementPoint extends PromiseLink {
  /** Manifesto promises whose agreement entry for this agreement points at this point. */
  matched: MatchedLink[];
}

export interface AreaGroup<T> {
  area: string;
  items: T[];
}

export interface AgreementPageData {
  points: AreaGroup<AgreementPoint>[];
  pointCount: number;
  /** Points no manifesto promise matched. */
  unmatchedCount: number;
  /** Manifesto promises this agreement left out, by area. */
  notAddressed: AreaGroup<PromiseLink>[];
  notAddressedCount: number;
  /** Promises with an entry for this agreement, per outcome. */
  outcomeCounts: Record<AgreementOutcome, number>;
}

const byTitle = (a: { title: string }, b: { title: string }) =>
  a.title.localeCompare(b.title, 'sv');

function groupByArea<T>(items: readonly { area: string; value: T }[]): AreaGroup<T>[] {
  const order = new Map<string, number>(AREAS.map((a, i) => [a, i]));
  const groups = new Map<string, T[]>();
  for (const { area, value } of items) {
    const list = groups.get(area) ?? [];
    list.push(value);
    groups.set(area, list);
  }
  return [...groups.entries()]
    .sort(
      ([a], [b]) =>
        (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity) || a.localeCompare(b, 'sv'),
    )
    .map(([area, list]) => ({ area, items: list }));
}

const toLink = (p: PageablePromise): PromiseLink => ({
  id: p.id,
  title: p.title,
  parties: [...p.parties],
});

/** True when the agreement has at least one point among the term's promises. */
export function hasAgreementPoints(
  agreementId: string,
  promises: readonly Pick<PageablePromise, 'source'>[],
): boolean {
  return promises.some((p) => p.source.id === agreementId);
}

export function buildAgreementPage(
  agreementId: string,
  promises: readonly PageablePromise[],
): AgreementPageData {
  const points = promises.filter((p) => p.source.id === agreementId).sort(byTitle);
  const others = promises.filter((p) => p.source.id !== agreementId).sort(byTitle);

  const matchedBy = new Map<string, MatchedLink[]>();
  const notAddressed: PageablePromise[] = [];
  const outcomeCounts = Object.fromEntries(AGREEMENT_OUTCOMES.map((o) => [o, 0])) as Record<
    AgreementOutcome,
    number
  >;
  for (const p of others) {
    const entry = p.evidence.filter(isAgreement).find((e) => e.source === agreementId);
    if (!entry) continue;
    outcomeCounts[entry.outcome]++;
    if (entry.outcome === 'not_addressed') notAddressed.push(p);
    for (const id of entry.promises) {
      const list = matchedBy.get(id) ?? [];
      list.push({ ...toLink(p), outcome: entry.outcome });
      matchedBy.set(id, list);
    }
  }

  const rows = points.map((p) => ({
    area: p.area,
    value: { ...toLink(p), matched: matchedBy.get(p.id) ?? [] },
  }));
  return {
    points: groupByArea(rows),
    pointCount: points.length,
    unmatchedCount: rows.filter((r) => r.value.matched.length === 0).length,
    notAddressed: groupByArea(notAddressed.map((p) => ({ area: p.area, value: toLink(p) }))),
    notAddressedCount: notAddressed.length,
    outcomeCounts,
  };
}

const num = (n: number) => n.toLocaleString('sv-SE');

/**
 * The count sentences under the agreement's sources, e.g. "Avtalet har 106 punkter. Av dem
 * motsvarar 76 minst ett vallöfte. För de övriga 30 finns inget motsvarande vallöfte." A point
 * counts as unmatched when no manifesto promise points at it, so the text says only that.
 */
export function pointSummaryText(pointCount: number, unmatchedCount: number): string {
  const matched = pointCount - unmatchedCount;
  const lead = `Avtalet har ${num(pointCount)} ${pointCount === 1 ? 'punkt' : 'punkter'}.`;
  if (pointCount === 0) return lead;
  if (pointCount === 1)
    return matched === 1
      ? `${lead} Den motsvarar minst ett vallöfte.`
      : `${lead} Det finns inget vallöfte som motsvarar den.`;
  if (unmatchedCount === 0) return `${lead} Alla motsvarar minst ett vallöfte.`;
  if (matched === 0) return `${lead} Det finns inget vallöfte som motsvarar någon av dem.`;
  const rest =
    unmatchedCount === 1
      ? 'För den återstående punkten finns inget motsvarande vallöfte.'
      : `För de övriga ${num(unmatchedCount)} finns inget motsvarande vallöfte.`;
  return `${lead} Av dem motsvarar ${num(matched)} minst ett vallöfte. ${rest}`;
}

/**
 * One clause per outcome, with the count, in singular or plural. `inverted` puts the verb first,
 * as Swedish word order needs after "Av dem": "Av dem finns 57 med".
 */
function outcomeClause(o: AgreementOutcome, n: string, one: boolean, inverted = false): string {
  const [verb, rest] = {
    included: ['finns', ' med'],
    strengthened: ['är', one ? ' skärpt' : ' skärpta'],
    weakened: ['är', one ? ' urvattnat' : ' urvattnade'],
    contradicted: ['motsägs', ''],
    not_addressed: ['saknas', ''],
  }[o];
  return inverted ? `${verb} ${n}${rest}` : `${n} ${verb}${rest}`;
}

const OUTCOME_ORDER: AgreementOutcome[] = [
  'included',
  'strengthened',
  'weakened',
  'contradicted',
  'not_addressed',
];

/**
 * The manifesto promises compared with the agreement, in prose: "Vi har jämfört 157 vallöften med
 * Tidöavtalet. Av dem finns 57 med, 12 är skärpta, 67 är urvattnade, 3 motsägs och 18 saknas."
 * Zero counts are left out; empty when nothing was compared.
 */
export function outcomeSummaryText(counts: Record<AgreementOutcome, number>, name: string): string {
  const present = OUTCOME_ORDER.filter((o) => counts[o] > 0);
  const total = present.reduce((sum, o) => sum + counts[o], 0);
  if (total === 0) return '';
  const lead = `Vi har jämfört ${num(total)} ${total === 1 ? 'vallöfte' : 'vallöften'} med ${name}.`;
  if (present.length === 1) {
    const subject = total === 1 ? 'Det' : 'Alla';
    return `${lead} ${outcomeClause(present[0], subject, total === 1)}.`;
  }
  const clauses = present.map((o, i) => outcomeClause(o, num(counts[o]), counts[o] === 1, i === 0));
  return `${lead} Av dem ${clauses.slice(0, -1).join(', ')} och ${clauses.at(-1)}.`;
}
