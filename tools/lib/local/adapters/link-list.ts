/**
 * Plain HTML pages that link minutes as PDFs (docs/local-ingest.md, "Link lists"). Which links are
 * meetings and which are the council's minutes differs between sites: one entry per host in `SITES`.
 * File names vary, so the links are always read, never built.
 */
import { decodeEntities } from './entities.ts';
import type { Adapter, DocumentRef, MeetingRef } from './types.ts';

/** A site with a page per meeting. */
interface Paged {
  /** A meeting's page below the list page, with the year and the slug of its day as groups. */
  meeting: RegExp;
  /** The file name of the council's own minutes. */
  minutes: RegExp;
}

/** A site with no page per meeting: its list pages link the PDFs themselves. */
interface Listed {
  /** The folder of the council's files. */
  folder: RegExp;
  /** The file name of the council's own minutes. */
  minutes: RegExp;
  /** A further list page, with its year as the group; without it, the start page. */
  year?: RegExp;
}

type Site = Paged | Listed;

const SITES: Record<string, Site> = {
  // One list page for all years. Other bodies have folders of their own.
  'regionkalmar.se': {
    folder:
      /^\/globalassets\/dokument\/politik-och-paverkan\/demokrati-och-insyn\/protokoll\/regionfullmaktige\//,
    // Both word orders. Paragraphs adjusted at once have a file of their own.
    minutes:
      /^20\d\d-\d\d-\d\d(?:-\d\d)?-+(?:protokoll-regionfullmaktige|regionfullmaktige-protokoll)[a-z0-9-]*\.pdf$/,
  },
  'www.rjl.se': {
    folder: /^\/globalassets\/rjl\/demokrati\/regionfullmaktige\/20\d\d\//,
    // "protokoll-rf-…" in some years. Not "beslut-rf-…", a single decision printed on its own.
    minutes: /^protokoll-(?:regionfullmaktige|rf)[a-z0-9_-]*\.pdf$/,
    year: /regionfullmaktige-?(20\d\d)\/$/,
  },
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
function links(html: string, base: string): { url: URL; site: Site; text: string }[] {
  const { host } = new URL(base);
  const site = SITES[host];
  if (!site) return [];
  const anchors = html.matchAll(
    /<a\b[^>]*?\shref\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)(?=<\/a>|<a\b|$)/gi,
  );
  return [...anchors].flatMap(([, href, inner]) => {
    const target = decodeEntities(href!);
    if (target.startsWith('#') || !URL.canParse(target, base)) return [];
    const url = new URL(target, base);
    const text = decodeEntities(inner!.replace(/<[^>]+>/g, ' ')).trim();
    return url.host === host && !url.search ? [{ url, site, text }] : [];
  });
}

const fileName = (url: URL) => url.pathname.split('/').at(-1)!;

/** The day in a file's folder or name; the first day of a two-day meeting. */
const dayInPath = (url: URL) => /20\d\d-\d\d-\d\d/.exec(url.pathname)?.[0];

/**
 * The files of a list page that are minutes, and those that say "protokoll" and are not understood,
 * each with its date.
 */
function listedFiles(html: string, listUrl: string) {
  const minutes: { url: URL; date: string }[] = [];
  const unread: string[] = [];
  for (const { url, site, text } of links(html, listUrl)) {
    if (!('folder' in site) || !site.folder.test(url.pathname) || !url.pathname.endsWith('.pdf')) {
      continue;
    }
    const date = dayInPath(url);
    if (!date) continue;
    if (site.minutes.test(fileName(url))) minutes.push({ url, date });
    else if (/protokoll/i.test(`${fileName(url)} ${text}`)) unread.push(date);
  }
  return { minutes, unread };
}

function listMeetings(html: string, listUrl: string): MeetingRef[] {
  const meetings = new Map<string, MeetingRef>();
  // A meeting is named by the start page and its date, also once its year has a page of its own.
  const own = SITES[new URL(listUrl).host];
  const root = own && 'year' in own && own.year ? listUrl.replace(own.year, '') : listUrl;
  for (const { url, date } of listedFiles(html, listUrl).minutes) {
    const id = fileName(url);
    const ref = meetings.get(date) ?? { url: `${root}#${date}`, date, documents: [] };
    if (!ref.documents!.some((d) => d.url === url.href)) {
      ref.documents!.push({ url: url.href, id, label: id });
    }
    meetings.set(date, ref);
  }
  for (const { url, site } of links(html, listUrl)) {
    if (!('meeting' in site)) continue;
    const match = site.meeting.exec(url.pathname);
    const date = match && dayOf(match[1]!, match[2]!);
    if (date) meetings.set(url.href, { url: url.href, date });
  }
  return [...meetings.values()];
}

function minutes(html: string, meetingUrl: string): DocumentRef[] {
  const documents = new Map<string, DocumentRef>();
  for (const { url, site } of links(html, meetingUrl)) {
    if (!('meeting' in site)) continue;
    const id = fileName(url);
    if (site.minutes.test(id)) documents.set(url.href, { url: url.href, id, label: id });
  }
  return [...documents.values()];
}

/** The year pages of the term that a list page links. */
function moreLists(html: string, listUrl: string, term: string): string[] {
  const from = Number(term.slice(0, 4));
  const found = links(html, listUrl).flatMap(({ url, site }) => {
    const year = 'year' in site && site.year ? Number(site.year.exec(url.pathname)?.[1]) : NaN;
    return year >= from && year <= from + 4 ? [url.href] : [];
  });
  return [...new Set(found)];
}

export const linklist: Adapter = {
  listMeetings,
  minutes,
  moreLists,
  unread: (html, listUrl) => listedFiles(html, listUrl).unread,
};
