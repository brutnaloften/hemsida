import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { buildTermFacit, facitCsv } from '@/lib/facit';
import { getTerms } from '@/lib/term-data';
import { termPaths } from '@/lib/term-paths';
import { termOfFilePath } from '@/lib/terms';

export const getStaticPaths = termPaths;

/** The Facit overview numbers as CSV (docs/design/term-report-card.md, priority 8). */
export const GET: APIRoute = async ({ params }) => {
  const term = params.term!;
  const terms = await getTerms();
  const termRecord = terms.find((t) => t.id === term);
  if (!termRecord) throw new Error(`No term record for ${term}`);
  const sources = (await getCollection('sources')).map((e) => e.data);
  const promises = (await getCollection('promises'))
    .filter((e) => termOfFilePath(e.filePath ?? '') === term)
    .map((e) => e.data);
  return new Response(facitCsv(buildTermFacit(termRecord, terms, sources, promises)), {
    headers: { 'Content-Type': 'text/csv; charset=utf-8' },
  });
};
