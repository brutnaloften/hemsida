import { getCollection } from 'astro:content';
import { absoluteUrl, buildAtomFeed } from '@/lib/atom-feed';
import { partyName } from '@/lib/promise-labels';
import { buildRecentChanges } from '@/lib/recent-changes';
import { promisePath } from '@/lib/timeline';
import { termOfFilePath, termPagePath } from '@/lib/terms';

/** Feed path (relative to the site base) for a term, or for one party of it. */
export function feedPath(term: string, party?: string): string {
  return party ? `${term}/partier/${party.toLowerCase()}.xml` : `${term}/senaste.xml`;
}

export function feedTitle(term: string, party?: string): string {
  return party
    ? `Brutna löften – ${partyName(party)}: senaste ändringar (${term})`
    : `Brutna löften – senaste ändringar (${term})`;
}

/** Renders the Atom feed of a term's verdict changes, optionally only one party's promises. */
export async function renderTermFeed(site: URL, term: string, party?: string): Promise<string> {
  const base = import.meta.env.BASE_URL;
  const origin = site.origin;
  const promises = (await getCollection('promises'))
    .filter((e) => termOfFilePath(e.filePath ?? '') === term)
    .map((e) => e.data)
    .filter((p) => !party || p.parties.includes(party as never));
  return buildAtomFeed({
    title: feedTitle(term, party),
    selfUrl: absoluteUrl(origin, base, feedPath(term, party)),
    pageUrl: absoluteUrl(
      origin,
      base,
      party ? termPagePath('party', term, party) : termPagePath('senaste', term),
    ),
    promiseUrl: (id) => absoluteUrl(origin, base, promisePath(id)),
    changes: buildRecentChanges(promises),
  });
}
