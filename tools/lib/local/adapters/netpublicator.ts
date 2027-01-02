/**
 * Netpublicator (docs/local-ingest.md, "Netpublicator"). A public reader is a tree of folders behind
 * `docs.netpublicator.com/api/public/<account>/read?hash=<path of ids>`, which answers JSON. The
 * start URL of a place is its council's folder; meetings lie in it or in a folder per year.
 *
 * A meeting's stored URL is its page in the reader. Its path changes when the place moves it between
 * folders, so the meeting's own id is its key.
 */
import { decodeEntities } from './entities.ts';
import type { Adapter, DocumentRef, MeetingRef } from './types.ts';

interface Item {
  type: string;
  id: string;
  text: string;
  meeting_time?: string | null;
}

const API = /^\/api\/public\/([a-z0-9]+)\/read$/;

function folder(listUrl: string) {
  const url = new URL(listUrl);
  const account = API.exec(url.pathname)?.[1];
  const path = url.searchParams.get('hash');
  if (!account || !path) throw new Error('not a Netpublicator folder URL');
  return { origin: url.origin, account, path };
}

/** The items of a folder. Anything that is not the reader's JSON gives none. */
function items(body: string): Item[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return [];
  }
  const list = (parsed as { items?: unknown } | null)?.items;
  if (!Array.isArray(list)) return [];
  return list.flatMap((item: Item) =>
    typeof item?.type === 'string' && /^[0-9a-f-]+$/.test(item.id) && typeof item.text === 'string'
      ? [{ ...item, text: decodeEntities(item.text).trim() }]
      : [],
  );
}

const readUrl = (origin: string, account: string, path: string) =>
  `${origin}/api/public/${account}/read?hash=${path}&isr=false`;

/** A meeting is an item of that type, or a folder whose name starts with its date. */
function listMeetings(body: string, listUrl: string): MeetingRef[] {
  const { origin, account, path } = folder(listUrl);
  return items(body).flatMap((item) => {
    const date = /^(\d{4}-\d\d-\d\d)(?!\d)/.exec(item.text)?.[1];
    if (!date || (item.type !== 'meeting' && item.type !== 'channel')) return [];
    const inner = `${path}-${item.id}`;
    const time = /^\d\d:\d\d$/.exec(item.meeting_time ?? '')?.[0];
    return [
      {
        url: `https://www.netpublicator.com/reader/${account}#--chn-${inner}`,
        source: readUrl(origin, account, inner),
        date,
        ...(time ? { time } : {}),
      },
    ];
  });
}

/** Folders named after a year of the term. Archive folders hold earlier terms and are not read. */
function moreLists(body: string, listUrl: string, term: string): string[] {
  const { origin, account, path } = folder(listUrl);
  const [from, to] = term.split('-').map(Number) as [number, number];
  return items(body)
    .filter((i) => i.type === 'channel' && /^20\d\d$/.test(i.text))
    .filter((i) => Number(i.text) >= from && Number(i.text) <= to)
    .map((i) => readUrl(origin, account, `${path}-${i.id}`));
}

/**
 * The council's own minutes, named after it ("fullmäktige" or "RF"): not an extract, another body's
 * minutes or a vote appendix.
 */
const MINUTES = /^(?=.*protokoll)(?=.*(?:fullmäktige|\bRF\b))/i;
const NOT_THE_MINUTES = /utdrag|beredning|utskott|kallelse|bilaga|anslag/i;

function minutes(body: string, sourceUrl: string): DocumentRef[] {
  const { origin, account, path } = folder(sourceUrl);
  return items(body)
    .filter((i) => i.type === 'document')
    .filter((i) => MINUTES.test(i.text) && !NOT_THE_MINUTES.test(i.text))
    .map((i) => ({
      url: `${origin}/api/public/${account}/document/${i.id}?hash=${path}`,
      id: i.id,
      label: i.text,
    }));
}

const meetingKey = (url: string) => url.slice(url.lastIndexOf('-') + 1);

export const netpublicator: Adapter = { listMeetings, moreLists, minutes, meetingKey };
