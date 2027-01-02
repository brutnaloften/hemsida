/**
 * Region Stockholm's archive (docs/local-ingest.md, "Region Stockholm"): a server-rendered folder
 * tree, `?path=<ids>`. The list holds a folder per year, a year one per meeting named by its date,
 * a meeting a folder "Protokoll", and that links the PDFs at Netpublicator.
 */
import { decodeEntities } from './entities.ts';
import type { Adapter, DocumentRef, MeetingRef } from './types.ts';

interface Link {
  url: URL;
  text: string;
}

function links(body: string, base: string): Link[] {
  return [...body.matchAll(/<a\b[^>]*?\shref\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)].flatMap(
    ([, href, inner]) => {
      const target = decodeEntities(href!);
      if (!URL.canParse(target, base)) return [];
      const text = decodeEntities(inner!.replace(/<[^>]*>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim();
      return [{ url: new URL(target, base), text }];
    },
  );
}

/** The folders of the same page: links that differ from it only in `path`. */
function folders(body: string, base: string): Link[] {
  const page = new URL(base);
  return links(body, base).filter(
    ({ url }) =>
      url.host === page.host &&
      url.pathname === page.pathname &&
      /^\?path=[0-9a-f]+(-[0-9a-f]+)*$/.test(url.search),
  );
}

function listMeetings(body: string, listUrl: string): MeetingRef[] {
  return folders(body, listUrl).flatMap(({ url, text }) =>
    /^20\d\d-\d\d-\d\d$/.test(text) ? [{ url: url.href, date: text }] : [],
  );
}

/** The folders of the term's years, and the following pages of a long list. */
function moreLists(body: string, listUrl: string, term: string): string[] {
  const [from, to] = term.split('-').map(Number) as [number, number];
  const years = folders(body, listUrl)
    .filter(({ text }) => /^20\d\d$/.test(text) && Number(text) >= from && Number(text) <= to)
    .map(({ url }) => url.href);
  const page = new URL(listUrl);
  const pages = links(body, listUrl)
    .filter(
      ({ url, text }) =>
        text === 'Nästa Sida' &&
        url.host === page.host &&
        url.pathname === page.pathname &&
        (url.searchParams.get('path') ?? '') === (page.searchParams.get('path') ?? ''),
    )
    .map(({ url }) => {
      url.hash = '';
      return url.href;
    });
  return [...new Set([...years, ...pages])];
}

/** The meeting's folder of minutes. */
const minutesPage = (body: string, meetingUrl: string): string | undefined =>
  folders(body, meetingUrl).find(({ text }) => text === 'Protokoll')?.url.href;

const DOCUMENT = /^\/api\/public\/r01124007\/document\/([0-9a-f-]+)$/;
/** The council's own minutes: not an extract, another body's minutes or an appendix. */
const MINUTES = /^(?=.*protokoll)(?=.*regionfullmäktige)/i;
const NOT_THE_MINUTES = /utdrag|beredning|utskott|kallelse|bilaga|anslag/i;

function minutes(body: string, sourceUrl: string): DocumentRef[] {
  const documents = new Map<string, DocumentRef>();
  for (const { url, text } of links(body, sourceUrl)) {
    const id = DOCUMENT.exec(url.pathname)?.[1];
    if (url.host !== 'docs.netpublicator.com' || !id) continue;
    if (!MINUTES.test(text) || NOT_THE_MINUTES.test(text)) continue;
    documents.set(id, { url: url.href, id, label: text });
  }
  // The order of the list is not fixed; the merge and the stored file need one.
  return [...documents.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export const regionStockholm: Adapter = { listMeetings, moreLists, minutesPage, minutes };
