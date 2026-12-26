import type { APIRoute, GetStaticPaths } from 'astro';
import { getCollection } from 'astro:content';
import { buildPartyFacit, facitCardRows, facitImagePath } from '@/lib/facit';
import { renderFacitCard, type FacitShareCard } from '@/lib/share-card';
import { formatDate } from '@/lib/start-page';
import { getTerms } from '@/lib/term-data';
import { termOfFilePath } from '@/lib/terms';
import { PARTIES } from '@/schema/promise';
import css from '../../../../styles/globals.css?raw';

/** One share card per party report card with promises, linked from its og:image. */
export const getStaticPaths = (async () => {
  const terms = await getTerms();
  const sources = (await getCollection('sources')).map((e) => e.data);
  const all = await getCollection('promises');
  return terms.flatMap((term) => {
    const promises = all
      .filter((e) => termOfFilePath(e.filePath ?? '') === term.id)
      .map((e) => e.data);
    return PARTIES.flatMap((party) => {
      const f = buildPartyFacit(term, terms, party, sources, promises);
      if (!facitImagePath(f)) return [];
      const card: FacitShareCard = {
        party,
        role: f.role,
        term: term.id,
        ended: f.ended,
        total: f.total,
        rows: facitCardRows(f),
        dateText: formatDate(f.dataDate),
      };
      return [{ params: { term: term.id, party: party.toLowerCase() }, props: { card } }];
    });
  });
}) satisfies GetStaticPaths;

export const GET: APIRoute<{ card: FacitShareCard }> = async ({ props }) =>
  new Response(new Uint8Array(await renderFacitCard(props.card, css)), {
    headers: { 'Content-Type': 'image/png' },
  });
