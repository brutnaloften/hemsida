import { getCollection } from 'astro:content';
import type { z } from 'zod';
import type { partySchema } from '@/schema/promise';
import { absoluteUrl, buildAtomFeed } from '@/lib/atom-feed';
import { partyName } from '@/lib/promise-labels';
import { buildRecentChanges } from '@/lib/recent-changes';
import { promisePath } from '@/lib/timeline';
import { getTerms } from '@/lib/term-data';
import { isTermEnded, termOfFilePath, termPagePath } from '@/lib/terms';

type Party = z.infer<typeof partySchema>;

/** Feed path (relative to the site base) for a term, or for one party of it. */
export function feedPath(term: string, party?: string): string {
  return party ? `${term}/partier/${party.toLowerCase()}.xml` : `${term}/senaste.xml`;
}

export function feedTitle(term: string, party?: string): string {
  return party
    ? `Brutna Löften – ${partyName(party)}: senaste ändringar (${term})`
    : `Brutna Löften – senaste ändringar (${term})`;
}

/** Every verdict change of a term, newest first, optionally only one party's promises. */
export async function getTermChanges(term: string, party?: Party) {
  const promises = (await getCollection('promises'))
    .filter((e) => termOfFilePath(e.filePath ?? '') === term)
    .map((e) => e.data)
    .filter((p) => !party || p.parties.includes(party));
  return buildRecentChanges(promises);
}

/** Renders the Atom feed of a term's verdict changes, optionally only one party's promises. */
export async function renderTermFeed(site: URL, term: string, party?: Party): Promise<string> {
  const base = import.meta.env.BASE_URL;
  const origin = site.origin;
  return buildAtomFeed({
    siteUrl: origin,
    base,
    title: feedTitle(term, party),
    selfUrl: absoluteUrl(origin, base, feedPath(term, party)),
    pageUrl: absoluteUrl(
      origin,
      base,
      party ? termPagePath('party', term, party) : termPagePath('senaste', term),
    ),
    promiseUrl: (id) => absoluteUrl(origin, base, promisePath(id)),
    changes: await getTermChanges(term, party),
    ended: isTermEnded({ id: term }, await getTerms()),
  });
}
