import type { APIRoute, GetStaticPaths } from 'astro';
import { aiTagKind } from '@/lib/promise-labels';
import { getCollection } from 'astro:content';
import { renderCard, type ShareCard } from '@/lib/share-card';
import { getTerms } from '@/lib/term-data';
import { isTermEnded, termOfFilePath } from '@/lib/terms';
import css from '../../styles/globals.css?raw';

/** One share card per promise, linked from the promise page's og:image. */
export const getStaticPaths = (async () => {
  const promises = await getCollection('promises');
  const terms = await getTerms();
  return promises.map(({ data, filePath }) => ({
    params: { id: data.id },
    props: {
      card: {
        title: data.title,
        parties: data.parties,
        roles: data.roles,
        verdict: data.verdict.value,
        ai:
          data.verdict.value !== 'unassessed' &&
          (aiTagKind(data.verdict) === 'verdict' || data.verdict.value === 'not_assessable'),
        term: termOfFilePath(filePath ?? ''),
        ended: isTermEnded({ id: data.term }, terms),
      } satisfies ShareCard,
    },
  }));
}) satisfies GetStaticPaths;

export const GET: APIRoute<{ card: ShareCard }> = async ({ props }) =>
  new Response(new Uint8Array(await renderCard(props.card, css)), {
    headers: { 'Content-Type': 'image/png' },
  });
