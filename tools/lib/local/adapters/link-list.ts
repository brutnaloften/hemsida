/**
 * Plain HTML pages that link minutes as PDFs (docs/local-ingest.md, "Link lists"). Which links are
 * meetings and which are the council's minutes differs between sites: one entry per host in `SITES`.
 * File names vary, so the links are always read, never built.
 */
import { decodeEntities } from './entities.ts';
import type { Adapter, DocumentRef, MeetingRef } from './types.ts';

interface Site {
  /** A meeting's page below the list page, with the year and the slug of its day as groups. */
  meeting: RegExp;
  /** The file name of the council's own minutes. */
  minutes: RegExp;
}

const SITES: Record<string, Site> = {
  'www.uppsala.se': {
    meeting: /\/moten\/(20\d\d)\/(\d{1,2}[a-z0-9-]*)\/$/,
    // Not another body's, such as "protokoll-kommunfullmaktiges-valberedning-…".
    minutes: /^protokoll-kommunfullmaktige-\d[a-z0-9-]*\.pdf$/,
  },
};

const MONTHS =
  'januari februari mars april maj juni juli augusti september oktober november december'.split(
    ' ',
  );

/** The first day of "19-oktober" or "14---15-december-2026". */
function dayOf(year: string, slug: string): string | undefined {
  const words = slug.split(/-+/);
  const month = words.map((w) => MONTHS.indexOf(w)).find((i) => i >= 0);
  const day = Number(words[0]);
  if (month === undefined || !(day >= 1 && day <= 31)) return undefined;
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** The links of a page to the same host, absolute. */
function links(html: string, base: string): { url: URL; site: Site }[] {
  const { host } = new URL(base);
  const site = SITES[host];
  if (!site) return [];
  return [...html.matchAll(/<a\b[^>]*?\shref\s*=\s*"([^"]*)"/gi)].flatMap(([, href]) => {
    const target = decodeEntities(href!);
    if (target.startsWith('#') || !URL.canParse(target, base)) return [];
    const url = new URL(target, base);
    return url.host === host && !url.search ? [{ url, site }] : [];
  });
}

function listMeetings(html: string, listUrl: string): MeetingRef[] {
  const meetings = new Map<string, MeetingRef>();
  for (const { url, site } of links(html, listUrl)) {
    const match = site.meeting.exec(url.pathname);
    const date = match && dayOf(match[1]!, match[2]!);
    if (date) meetings.set(url.href, { url: url.href, date });
  }
  return [...meetings.values()];
}

function minutes(html: string, meetingUrl: string): DocumentRef[] {
  const documents = new Map<string, DocumentRef>();
  for (const { url, site } of links(html, meetingUrl)) {
    const id = url.pathname.split('/').at(-1)!;
    if (site.minutes.test(id)) documents.set(url.href, { url: url.href, id, label: id });
  }
  return [...documents.values()];
}

export const linklist: Adapter = { listMeetings, minutes };
