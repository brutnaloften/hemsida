/**
 * MeetingPlus (docs/local-ingest.md, "MeetingPlus"). `/committees/<council>` lists every meeting,
 * upcoming and past; a meeting's page links its minutes in the protocol tab. Slugs and file names
 * are irregular, so both are read from the links and never built.
 *
 * Not used: `/api/v2.0/meetings/<id>/download/Protocol`, which packs the minutes with every
 * attachment (a ZIP, or hundreds of MB).
 */
import type { Adapter, DocumentRef, MeetingRef } from './types.ts';

const ANCHOR = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
const HREF = /\bhref\s*=\s*"([^"]*)"/i;

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

const decodeEntities = (text: string) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] !== '#') return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
    const hex = body[1] === 'x' || body[1] === 'X';
    return String.fromCodePoint(parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10));
  });

const textOf = (html: string) =>
  decodeEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();

function anchors(html: string, base: string) {
  return [...html.matchAll(ANCHOR)].flatMap(([, attributes, inner]) => {
    const href = HREF.exec(attributes!)?.[1];
    if (!href) return [];
    const target = decodeEntities(href);
    if (target.startsWith('#') || !URL.canParse(target, base)) return [];
    return [{ url: new URL(target, base), attributes: attributes!, inner: inner! }];
  });
}

const lastSegment = (url: URL) => {
  const segment = url.pathname.split('/').filter(Boolean).at(-1) ?? '';
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

function listMeetings(html: string, listUrl: string): MeetingRef[] {
  const list = new URL(listUrl);
  const prefix = `${list.pathname.replace(/\/+$/, '')}/`;
  const meetings = new Map<string, MeetingRef>();
  for (const { url, attributes, inner } of anchors(html, listUrl)) {
    if (url.host !== list.host || !url.pathname.startsWith(prefix)) continue;
    // One segment below the council: not a document of a meeting.
    const rest = url.pathname.slice(prefix.length).replace(/\/+$/, '');
    if (!rest || rest.includes('/') || url.search) continue;
    // The date is in the link's text; the slug does not always give it.
    const shown = `${textOf(inner)} ${decodeEntities(attributes.replace(HREF, ''))}`;
    const date = /\b\d{4}-\d{2}-\d{2}\b/.exec(shown)?.[0];
    if (!date || meetings.has(url.href)) continue;
    const time = /\b\d{2}:\d{2}\b/.exec(shown)?.[0];
    meetings.set(url.href, { url: url.href, date, ...(time ? { time } : {}) });
  }
  return [...meetings.values()];
}

/** Where the buttons of the protocol tab end: what follows links the attachments. */
const AFTER_BUTTONS = [
  'id="downloadAllFromProtocol"',
  'class="agenda-list"',
  'class="page-content"',
  'meeting-item-row',
];

/**
 * A transcript of the debate, or an appendix on its own: left out when minutes are also listed.
 * Minutes "med bilagor" are still minutes.
 */
const NOT_THE_MINUTES = /\bmed[ _-]debatt|^bilag/i;

function minutes(html: string, meetingUrl: string): DocumentRef[] {
  const start = html.indexOf('id="protocolTabContent"');
  if (start < 0) return [];
  const ends = AFTER_BUTTONS.map((marker) => html.indexOf(marker, start)).filter((i) => i >= 0);
  // Without an end the attachments, other bodies' minutes among them, could not be told apart.
  if (ends.length === 0) return [];
  const documents = new Map<string, DocumentRef>();
  for (const { url, inner } of anchors(html.slice(start, Math.min(...ends)), meetingUrl)) {
    if (!url.pathname.includes('/protocol/')) continue;
    const id = lastSegment(url);
    if (id && !documents.has(id)) documents.set(id, { url: url.href, id, label: textOf(inner) });
  }
  const all = [...documents.values()];
  const chosen = all.filter((d) => ![d.label, d.id].some((s) => NOT_THE_MINUTES.test(s)));
  return chosen.length > 0 ? chosen : all;
}

export const meetingplus: Adapter = { listMeetings, minutes };
