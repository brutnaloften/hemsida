/**
 * Sitevision file lists (docs/local-ingest.md, "Sitevision"). The council's page holds each list of
 * files as JSON in `AppRegistry.registerInitialState`. There is no page per meeting: a meeting is
 * the files that begin with its date, and minutes split over several files are merged.
 */
import type { Adapter, DocumentRef, MeetingRef } from './types.ts';

const STATE = /AppRegistry\.registerInitialState\(\s*'[^']*'\s*,\s*(?=\{)/g;

/** The object that starts at `start`, or undefined where its braces do not close. */
function objectAt(text: string, start: number): string | undefined {
  let depth = 0;
  let quoted = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return text.slice(start, i + 1);
  }
  return undefined;
}

/** The files of every file list on the page. */
function files(html: string): { name: string; url: string }[] {
  return [...html.matchAll(STATE)].flatMap((match) => {
    const json = objectAt(html, match.index + match[0].length);
    if (!json) return [];
    let state: unknown;
    try {
      state = JSON.parse(json);
    } catch {
      return [];
    }
    const list = (state as { files?: unknown }).files;
    if (!Array.isArray(list)) return [];
    return list.flatMap((file: unknown) => {
      const { name, url } = (file ?? {}) as { name?: unknown; url?: unknown };
      return typeof name === 'string' && typeof url === 'string' ? [{ name, url }] : [];
    });
  });
}

/**
 * The council's own minutes: "2026-10-21 Kommunfullmäktige.pdf", "… § 296, 332.pdf" or "… omedelbart
 * justerat § 124.pdf" for paragraphs adjusted apart, and "2026-12-08 och 2026-12-09 …" or
 * "2024-06-10 - 2024-06-11 …" for a meeting of two days, dated by the first.
 */
const MINUTES =
  /^(20\d\d-\d\d-\d\d)(?: (?:och|-|–) 20\d\d-\d\d-\d\d)? Kommunfullmäktige(?: omedelbart justerat)?(?: §§? ?\d[\d ,och§\-–]*)?\.pdf$/u;

/** A dated PDF of the council itself, understood or not. */
const OF_THE_COUNCIL = /^(20\d\d-\d\d-\d\d)(?!\d).*(?<!\p{L})Kommunfullmäktige(?!\p{L}).*\.pdf$/iu;

const plain = (name: string) => name.normalize('NFC').replace(/\s+/g, ' ').trim();

/** Dates only: a file's name may name a person. */
const unread = (html: string): string[] => [
  ...new Set(
    files(html).flatMap((file) => {
      const name = plain(file.name);
      const date = OF_THE_COUNCIL.exec(name)?.[1];
      return date && !MINUTES.test(name) ? [date] : [];
    }),
  ),
];

function listMeetings(html: string, listUrl: string): MeetingRef[] {
  const meetings = new Map<string, Map<string, DocumentRef>>();
  for (const file of files(html)) {
    const name = plain(file.name);
    const date = MINUTES.exec(name)?.[1];
    if (!date || !URL.canParse(file.url, listUrl)) continue;
    const url = new URL(file.url, listUrl);
    if (url.host !== new URL(listUrl).host) continue;
    const documents = meetings.get(date) ?? new Map<string, DocumentRef>();
    documents.set(url.href, { url: url.href, id: name, label: name });
    meetings.set(date, documents);
  }
  return [...meetings].map(([date, documents]) => ({
    url: `${listUrl}#${date}`,
    date,
    // The order of the list is not fixed; the merge and the stored file need one.
    documents: [...documents.values()].sort((a, b) => a.id.localeCompare(b.id, 'sv')),
  }));
}

/** Never asked: every meeting of the list comes with its documents. */
const minutes = (): DocumentRef[] => [];

export const sitevision: Adapter = { listMeetings, minutes, unread };
