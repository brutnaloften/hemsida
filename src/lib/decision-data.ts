/**
 * Server-side data of the decision list: the page renders the first rows and the counts, and the
 * island fetches the full list from `<term>/beslut.json` (kept out of the HTML for size).
 */
import { getCollection } from 'astro:content';
import { newestFirst, type DecisionRowData } from '@/lib/decision-filter';
import { decisionRow } from '@/lib/decision-list';
import { buildPromiseIndex, countHandlers, orderedParties } from '@/lib/decision-page';
import { getTerms } from '@/lib/term-data';
import { partyRole, type Role } from '@/lib/terms';
import { PARTIES } from '@/schema/promise';

/** Once per build: documents are looked up across all terms, as on the decision page. */
let shared: Promise<Awaited<ReturnType<typeof load>>> | undefined;

async function load() {
  const decisions = (await getCollection('decisions')).map((e) => e.data);
  return {
    decisions,
    handlers: countHandlers(decisions),
    index: buildPromiseIndex((await getCollection('promises')).map((e) => e.data)),
  };
}

export async function getDecisionData(term: string) {
  const { decisions, handlers, index } = await (shared ??= load());
  const record = (await getTerms()).find((t) => t.id === term);
  const parties = orderedParties(record);
  const rows: DecisionRowData[] = decisions
    .filter((d) => d.term === term)
    .map((d) => decisionRow(d, parties, index, handlers))
    .sort(newestFirst);

  const roles: Record<string, Role> = {};
  for (const party of PARTIES) {
    const role = record ? partyRole(record, party) : undefined;
    if (role) roles[party] = role;
  }
  return { rows, roles };
}

/** The terms that have decisions, oldest first. */
export async function termsWithDecisions(): Promise<string[]> {
  const { decisions } = await (shared ??= load());
  return [...new Set(decisions.map((d) => d.term))].sort();
}
