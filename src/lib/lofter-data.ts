/**
 * Server-side data of the Löften page: the page renders the first rows and the filter counts, and
 * the island fetches the full list from `<term>/lofter.json` (kept out of the HTML for size).
 */
import { getCollection } from 'astro:content';
import type { LofterRow } from '@/lib/lofter-filter';
import { TYPE_LABELS, aiTagKind } from '@/lib/promise-labels';
import { getTerms } from '@/lib/term-data';
import { isTermEnded, partyRole, termOfFilePath } from '@/lib/terms';
import { isAgreement } from '@/lib/timeline';
import { AREAS } from '@/schema/areas';
import { PARTIES, type ROLES } from '@/schema/promise';

export async function getLofterData(term: string) {
  const terms = await getTerms();
  const termRecord = terms.find((t) => t.id === term);
  const promises = (await getCollection('promises'))
    .filter((e) => termOfFilePath(e.filePath ?? '') === term)
    .map((e) => e.data);

  const agreementIds = new Set<string>();
  const rows: LofterRow[] = promises
    .map((p) => {
      const entries = p.evidence
        .filter(isAgreement)
        .filter((e) => termRecord?.agreements.includes(e.source) ?? true);
      const latest =
        entries.length > 0 ? entries.reduce((a, b) => (b.date > a.date ? b : a)) : undefined;
      if (latest) agreementIds.add(latest.source);
      return {
        id: p.id,
        title: p.title,
        area: p.area,
        parties: p.parties,
        verdict: p.verdict.value,
        ...(aiTagKind(p.verdict) === 'verdict' && { aiTag: true as const }),
        ...(latest?.outcome && { outcome: latest.outcome }),
        text: [p.description, p.keywords.join(' '), p.committee ?? '', TYPE_LABELS[p.type]]
          .filter(Boolean)
          .join(' '),
      };
    })
    .sort((a, b) => a.title.localeCompare(b.title, 'sv'));

  const roles: Record<string, (typeof ROLES)[number]> = {};
  for (const party of PARTIES) {
    const role = termRecord ? partyRole(termRecord, party) : undefined;
    if (role) roles[party] = role;
  }

  // One agreement per term in practice; the filter and badges name it.
  const source =
    agreementIds.size === 1
      ? (await getCollection('sources')).find((e) => e.data.id === [...agreementIds][0])?.data
      : undefined;

  return {
    rows,
    ended: isTermEnded({ id: term }, terms),
    roles,
    areas: AREAS.filter((a) => promises.some((p) => p.area === a)),
    agreement: source && { shortTitle: source.shortTitle, title: source.title },
  };
}
