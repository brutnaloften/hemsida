/**
 * Server-side data of the decision list: the page renders the first rows and the counts, and the
 * island fetches the full list from `<term>/beslut.json` (kept out of the HTML for size).
 */
import { getCollection } from 'astro:content';
import { newestFirst, type DecisionRowData } from '@/lib/decision-filter';
import { decisionRow } from '@/lib/decision-list';
import { buildPromiseIndex, countHandlers, orderedParties } from '@/lib/decision-page';
import { baseActIndex, decisionState, laterDecisions, lawIndex } from '@/lib/decision-state';
import { decisionHeadline } from '@/lib/decision-text';
import { getTerms } from '@/lib/term-data';
import { partyRole, type Role } from '@/lib/terms';
import { PARTIES } from '@/schema/promise';

let headlines: Promise<Map<string, string>> | undefined;

/** Decision id to the headline shown for it, for those that have a current one. */
export function getDecisionHeadlines(): Promise<Map<string, string>> {
  return (headlines ??= (async () => {
    const decisions = (await getCollection('decisions')).map((e) => e.data);
    const texts = new Map(
      (await getCollection('decisionTexts')).map((e) => [e.data.id, e.data] as const),
    );
    const acts = baseActIndex(decisions);
    const byLaw = lawIndex(decisions);
    // The build date, as on the decision page.
    const today = new Date().toISOString().slice(0, 10);
    return new Map(
      decisions.flatMap((d) => {
        const record = texts.get(d.id);
        if (!record) return [];
        const state = decisionState(d, laterDecisions(d, acts), today, byLaw).state;
        const headline = decisionHeadline(d, record, state);
        return headline ? [[d.id, headline] as const] : [];
      }),
    );
  })());
}

/** Once per build: documents are looked up across all terms, as on the decision page. */
let shared: Promise<Awaited<ReturnType<typeof load>>> | undefined;

async function load() {
  const decisions = (await getCollection('decisions')).map((e) => e.data);
  return {
    decisions,
    headlines: await getDecisionHeadlines(),
    handlers: countHandlers(decisions),
    index: buildPromiseIndex((await getCollection('promises')).map((e) => e.data)),
  };
}

export async function getDecisionData(term: string) {
  const { decisions, headlines, handlers, index } = await (shared ??= load());
  const record = (await getTerms()).find((t) => t.id === term);
  const parties = orderedParties(record);
  const rows: DecisionRowData[] = decisions
    .filter((d) => d.term === term)
    .map((d) => decisionRow(d, parties, index, handlers, headlines.get(d.id)))
    .sort(newestFirst);

  const roles: Record<string, Role> = {};
  for (const party of PARTIES) {
    const role = record ? partyRole(record, party) : undefined;
    if (role) roles[party] = role;
  }
  return { rows, roles };
}

/** The terms that have decisions, oldest first. */
/** The terms with decisions on a betänkande; a term can have only chamber votes. */
export async function termsWithReports(): Promise<string[]> {
  const { decisions } = await (shared ??= load());
  return [...new Set(decisions.filter((d) => !d.chamber_vote).map((d) => d.term))].sort();
}

export async function termsWithDecisions(): Promise<string[]> {
  const { decisions } = await (shared ??= load());
  return [...new Set(decisions.map((d) => d.term))].sort();
}
