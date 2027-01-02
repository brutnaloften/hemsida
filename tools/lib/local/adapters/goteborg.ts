/**
 * Göteborg (docs/local-ingest.md, "Göteborg"): the Domino database `SamrumPortal` on www4. One view,
 * restricted to the council, lists every document as date, type and title; a document of the type
 * "Protokoll" is a page that links the PDF. Titles of other documents name members: nothing but the
 * dates and the links of the minutes is read from the list.
 */
import { decodeEntities } from './entities.ts';
import type { Adapter, DocumentRef, MeetingRef } from './types.ts';

const attribute = (tag: string, name: string) => {
  const value = new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`, 'i').exec(tag)?.[1];
  return value === undefined ? undefined : decodeEntities(value);
};

/** Paragraphs adjusted at once, printed on their own: part of the meeting of their date. */
const IMMEDIATE = /omedelbar/i;

function listMeetings(body: string, listUrl: string): MeetingRef[] {
  const pages = new Map<string, { full: string[]; immediate: string[] }>();
  let date = '';
  let type = '';
  for (const [, row] of body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    // A category row: the date, then under it the type of document.
    const category = /\salt="(?:Hide|Show) details for ([^"]*)"/i.exec(row!)?.[1];
    if (category !== undefined) {
      const value = decodeEntities(category);
      if (/^\d{4}-\d\d-\d\d$/.test(value)) [date, type] = [value, ''];
      else type = value;
      continue;
    }
    // "Snabbprotokoll" and "Yttrandeprotokoll" are not the minutes.
    if (!date || type !== 'Protokoll') continue;
    for (const [, tag, title] of row!.matchAll(/(<a\b[^>]*>)([\s\S]*?)<\/a>/gi)) {
      const href = attribute(tag!, 'href');
      if (!href?.endsWith('!OpenDocument')) continue;
      const held = pages.get(date) ?? { full: [], immediate: [] };
      pages.set(date, held);
      (IMMEDIATE.test(title!) ? held.immediate : held.full).push(new URL(href, listUrl).href);
    }
  }
  // Paragraphs adjusted at once come weeks before the minutes: alone they are not the meeting.
  return [...pages].flatMap(([day, { full, immediate }]) =>
    full.map((url, i) => ({
      url,
      date: day,
      ...(i === 0 && immediate.length > 0 ? { also: immediate } : {}),
    })),
  );
}

function minutes(body: string, sourceUrl: string): DocumentRef[] {
  const documents = new Map<string, DocumentRef>();
  // The same files are linked once more for browsers without scripts.
  const [page] = body.split(/<noscript>/i);
  for (const [tag] of page!.matchAll(/<a\b[^>]*>/gi)) {
    const href = attribute(tag, 'href');
    if (!href || !URL.canParse(href, sourceUrl)) continue;
    const url = new URL(href, sourceUrl);
    const name = /\/\$file\/([^/]+\.pdf)$/i.exec(url.pathname)?.[1];
    if (url.host !== new URL(sourceUrl).host || !name) continue;
    const id = decodeURIComponent(name);
    if (!/protokoll/i.test(id) || /snabb|yttrande/i.test(id)) continue;
    documents.set(id, { url: url.href, id, label: id });
  }
  return [...documents.values()];
}

export const goteborg: Adapter = { listMeetings, minutes };
