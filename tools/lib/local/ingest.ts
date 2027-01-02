/**
 * The local ingest of one place: meeting list, meeting pages, minutes, one file per meeting
 * (docs/local-ingest.md, "Ingest"). A model only with `model` (`model-pass.ts`). It writes and never deletes, stores only URLs as the
 * pages link them (never the URL after a redirect) and no person's name: a link whose words are
 * not all known (`slugs.ts`) is neither stored nor logged. Stored items are not lost to a worse
 * parse.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { format } from 'oxfmt';
import { writeFileAtomic } from '../json.ts';
import {
  localMeetingSchema,
  meetingFileName,
  placeFileName,
  placeSchema,
  unknownMeetingParties,
  type LocalMeeting,
  type Place,
} from '../schema.ts';
import { goteborg } from './adapters/goteborg.ts';
import { linklist } from './adapters/link-list.ts';
import { meetingplus } from './adapters/meetingplus.ts';
import { netpublicator } from './adapters/netpublicator.ts';
import { regionStockholm } from './adapters/region-stockholm.ts';
import { sitevision } from './adapters/sitevision.ts';
import type { Adapter, DocumentRef, MeetingRef } from './adapters/types.ts';
import { FetchFailed, PlaceStopped, PolicyError, type createFetchSession } from './fetch.ts';
import type { ModelCounts, ModelPass } from './model-pass.ts';
import { mergeMinutes, readsLess, type DocumentParse, type MergedWarning } from './merge.ts';
import { minutesProfile, type MinutesProfile } from './protocol/profile.ts';
import type { ParseResult } from './protocol/types.ts';
import { isClearUrl } from './slugs.ts';
import { placeKey, type SourceConfig } from './source-config.ts';

export const ADAPTERS: Readonly<Record<string, Adapter>> = {
  goteborg,
  linklist,
  meetingplus,
  netpublicator,
  'region-stockholm': regionStockholm,
  sitevision,
};

/**
 * A meeting older than this whose minutes are stored is not asked for again, unless `recheck`: a
 * corrected document is looked for while it is likely, and an empty cache costs few requests.
 */
export const RECHECK_DAYS = 60;

/** The term a date falls in: councils take office on 15 October of an election year. */
export function termOfDate(date: string): string {
  let year = Number(date.slice(0, 4));
  while ((year - 2022) % 4 !== 0 || date < `${year}-10-15`) year--;
  return `${year}-${year + 4}`;
}

export interface IngestOptions {
  root: string;
  term: string;
  /** `YYYY-MM-DD`; later meetings have not been held. */
  today: string;
  session: ReturnType<typeof createFetchSession>;
  parsePdf: (bytes: Uint8Array, profile: MinutesProfile) => ParseResult;
  offline?: boolean;
  recheck?: boolean;
  /** Write a meeting although the new reading lacks something stored. */
  allowRemoval?: boolean;
  dryRun?: boolean;
  /** Reads the outcomes the code could not; without it they stay `not_stated`. */
  model?: ModelPass;
}

export interface MeetingWarning extends Omit<MergedWarning, 'document' | 'code'> {
  meeting: string;
  document?: string;
  /** Given when the meeting's own URL may not be named. */
  date?: string;
  code:
    | MergedWarning['code']
    | 'documents_gone'
    | 'unknown_party'
    /** A stored paragraph was not read again: the file is kept as it was. */
    | 'paragraph_lost_kept'
    /** The same, written because `allowRemoval`. */
    | 'paragraph_removed'
    /** A stored paragraph was read with less (outcome, votes, reservations): the file is kept. */
    | 'paragraph_weaker_kept'
    /** The same, written because `allowRemoval`. */
    | 'paragraph_weakened'
    /** A stored document is no longer listed under its id. */
    | 'document_replaced'
    /** Stored under a neutral id and the meeting's URL: its link may name a person. */
    | 'name_withheld'
    /** Nothing written: the meeting page's own link may name a person. */
    | 'meeting_withheld'
    /** A dated file on the list looks like minutes and is not understood: it is not read. */
    | 'file_not_understood';
}

export interface PlaceResult {
  place: string;
  skipped?: string;
  /** Why nothing of the place was written: its data would fail the checks of the repository. */
  leftOut?: string;
  requests: number;
  downloadedBytes: number;
  stopped?: { reason: string; url: string; status?: number };
  /** Data files, relative to the root; with `dryRun` those that would have been written. */
  written: string[];
  bytesWritten: number;
  /** Fetched and found the same. */
  unchanged: number;
  /** Older stored meetings that were not asked for. */
  notRechecked: number;
  /** Held meetings without minutes yet, by page URL. */
  noMinutes: string[];
  failures: { url: string; detail: string; kind: 'fetch' | 'parse' | 'invalid' }[];
  warnings: MeetingWarning[];
  counts: { meetings: number; items: number; decisionsNotRead: number; votes: number };
  /** Only when a model was configured. */
  model?: ModelCounts;
}

const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000;

function storedMeetings(dir: string): LocalMeeting[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => localMeetingSchema.parse(JSON.parse(readFileSync(resolve(dir, f), 'utf8'))));
}

const sameDocuments = (a: LocalMeeting['documents'], b: LocalMeeting['documents']) =>
  a.length === b.length &&
  a.every((d, i) => d.url === b[i]!.url && d.id === b[i]!.id && d.sha256 === b[i]!.sha256);

export async function ingestPlace(
  config: SourceConfig,
  options: IngestOptions,
): Promise<PlaceResult> {
  const { root, term, today, session, parsePdf, offline, recheck, allowRemoval, dryRun } = options;
  const result: PlaceResult = {
    place: placeKey(config),
    requests: 0,
    downloadedBytes: 0,
    written: [],
    bytesWritten: 0,
    unchanged: 0,
    notRechecked: 0,
    noMinutes: [],
    failures: [],
    warnings: [],
    counts: { meetings: 0, items: 0, decisionsNotRead: 0, votes: 0 },
  };

  const recordFile = resolve(root, 'src/data/places', `${placeFileName(config)}.json`);
  const record: Place = placeSchema.parse(JSON.parse(readFileSync(recordFile, 'utf8')));
  if (record.access) return { ...result, skipped: `not fetched (${record.access.status})` };
  const adapter = ADAPTERS[config.adapter];
  if (!adapter) return { ...result, skipped: `no adapter "${config.adapter}"` };

  const fetcher = session.place(config);
  const relativeDir = `src/data/${term}/local/${config.level}/${config.slug}/meetings`;
  const stored = storedMeetings(resolve(root, relativeDir));
  const profile = minutesProfile(placeKey(config));

  const isClear = (url: string) =>
    config.hosts.some((h) => h.host === new URL(url).host) && isClearUrl(url, profile.titleWords);
  /** What the log and the report may call a URL: itself, or else a page that is safe to name. */
  const shown = (url: string, instead = config.start[0]!) => (isClear(url) ? url : instead);
  const listed = new Set<string>();
  /** Written when the whole place has been read, so that a bad meeting can hold back all of it. */
  const pending: { path: string; code: string }[] = [];
  /** Party codes in the meetings that the place record lacks. */
  const unknownCodes = new Set<string>();

  const get = async (url: string) => {
    const doc = await fetcher.get(url);
    if (!doc.fromCache) result.downloadedBytes += doc.bytes.length;
    return doc;
  };

  /** One URL that could not be had; anything else ends the place. */
  const failed = (link: string, err: unknown, instead?: string) => {
    const url = shown(link, instead);
    if (err instanceof FetchFailed) {
      result.failures.push({ url, detail: err.detail, kind: 'fetch' });
    } else if (err instanceof PolicyError) {
      // The URL the rules refuse is the page's own link.
      result.failures.push({ url, detail: 'not allowed by the place config', kind: 'fetch' });
    } else {
      throw err;
    }
  };

  async function meeting(ref: MeetingRef) {
    // A meeting without a page of its own is named by the list it is on and its date.
    const onList = ref.documents && config.start.some((s) => ref.url === `${s}#${ref.date}`);
    if (!onList && !isClear(ref.url)) {
      result.warnings.push({ meeting: config.start[0]!, date: ref.date, code: 'meeting_withheld' });
      return;
    }
    const keyOf = adapter!.meetingKey ?? ((url: string) => url);
    const known = stored.find((m) => keyOf(m.url) === keyOf(ref.url));
    const old = daysBetween(ref.date, today) > RECHECK_DAYS;
    // One stored with no items is still asked for: its minutes may have been replaced.
    if (known && known.items.length > 0 && old && !recheck && !offline) {
      result.notRechecked++;
      return;
    }

    let refs: DocumentRef[];
    let source = ref.source ?? ref.url;
    try {
      if (ref.documents) refs = ref.documents;
      else if (adapter!.minutesPage) {
        const inner = adapter!.minutesPage((await get(source)).text(), source);
        if (inner) source = inner;
        refs = inner ? adapter!.minutes((await get(source)).text(), source) : [];
      } else refs = adapter!.minutes((await get(source)).text(), source);
      // Without the minutes themselves the further pages are not read.
      for (const page of refs.length > 0 ? (ref.also ?? []) : []) {
        source = page;
        refs = [...refs, ...adapter!.minutes((await get(page)).text(), page)];
      }
    } catch (err) {
      return failed(source, err, ref.url);
    }
    if (refs.length === 0) {
      if (known && known.documents.length > 0) {
        result.warnings.push({ meeting: ref.url, code: 'documents_gone' });
      } else {
        result.noMinutes.push(ref.url);
      }
      return;
    }

    const documents: LocalMeeting['documents'] = [];
    const files: Uint8Array[] = [];
    let withheld = 0;
    for (const document of refs) {
      try {
        const doc = await get(document.url);
        if (doc.kind !== 'pdf') {
          const detail = `expected a PDF, got ${doc.kind}`;
          result.failures.push({ url: shown(document.url, ref.url), detail, kind: 'fetch' });
          return;
        }
        if (isClear(document.url)) {
          documents.push({ url: document.url, id: document.id, sha256: doc.sha256 });
        } else {
          withheld++;
          const id = `dokument-${doc.sha256.slice(0, 12)}`;
          documents.push({ url: ref.url, id, sha256: doc.sha256 });
        }
        files.push(doc.bytes);
      } catch (err) {
        return failed(document.url, err, ref.url);
      }
    }

    // A renamed meeting page links the same files, and keeps its stored file. A meeting whose page
    // is still listed is another one, whatever it shares.
    const before =
      known ??
      stored.find(
        (m) =>
          m.date === ref.date &&
          !listed.has(m.url) &&
          m.documents.some((d) => documents.some((n) => n.sha256 === d.sha256)),
      );
    if (before && sameDocuments(before.documents, documents) && !recheck && !offline) {
      result.unchanged++;
      return;
    }

    const parses: DocumentParse[] = [];
    for (const [i, bytes] of files.entries()) {
      try {
        parses.push({ id: documents[i]!.id, result: parsePdf(bytes, profile) });
      } catch {
        // The error is not repeated: it could quote the document.
        const detail = 'the PDF could not be read (python3 with pypdf?)';
        result.failures.push({ url: documents[i]!.url, detail, kind: 'parse' });
        return;
      }
    }
    const merged = mergeMinutes(parses);
    const sameFiles = before && sameDocuments(before.documents, documents);
    for (const [i, item] of merged.items.entries()) {
      if (item.outcome !== 'not_stated') continue;
      // The text of the part the item was taken from.
      const source = parses
        .find((p) => p.result.items.includes(item))
        ?.result.unread?.find((u) => u.paragraph === item.paragraph);
      if (!source) continue;
      const answered = await options.model?.read(item, source, dryRun);
      if (answered) {
        merged.items[i] = answered;
        continue;
      }
      // Not asked: what a model read from the same files stays.
      const held = sameFiles && before.items.find((h) => h.paragraph === item.paragraph);
      if (held && held.outcomeSource) {
        merged.items[i] = { ...item, outcome: held.outcome, outcomeSource: held.outcomeSource };
      }
    }
    if (before && before.items.length > 0 && merged.items.length === 0) {
      const detail = 'no items read; the stored file is kept';
      result.failures.push({ url: ref.url, detail, kind: 'parse' });
      return;
    }
    const read = new Map(merged.items.map((i) => [i.paragraph, i]));
    let worse = false;
    for (const held of before?.items ?? []) {
      const next = read.get(held.paragraph);
      if (next && !readsLess(held, next)) continue;
      worse = true;
      const code = next
        ? allowRemoval
          ? 'paragraph_weakened'
          : 'paragraph_weaker_kept'
        : allowRemoval
          ? 'paragraph_removed'
          : 'paragraph_lost_kept';
      result.warnings.push({ meeting: ref.url, paragraph: held.paragraph, code });
    }
    if (worse && !allowRemoval) return;

    let sequence = before?.sequence;
    if (!before) {
      const taken = new Set(stored.filter((m) => m.date === ref.date).map((m) => m.sequence ?? 1));
      let next = 1;
      while (taken.has(next)) next++;
      sequence = next === 1 ? undefined : next;
    }
    const built = localMeetingSchema.safeParse({
      level: config.level,
      place: config.slug,
      term,
      // A stored meeting keeps its date, which is part of its file name.
      date: before?.date ?? ref.date,
      ...(sequence === undefined ? {} : { sequence }),
      url: ref.url,
      documents,
      items: merged.items,
    });
    if (!built.success) {
      const detail = built.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      result.failures.push({ url: ref.url, detail, kind: 'invalid' });
      return;
    }
    const data = built.data;
    result.warnings.push(...merged.warnings.map((w) => ({ meeting: ref.url, ...w })));
    if (withheld > 0) result.warnings.push({ meeting: ref.url, code: 'name_withheld' });
    for (const { id } of before?.documents ?? []) {
      if (!documents.some((d) => d.id === id)) {
        result.warnings.push({ meeting: ref.url, document: id, code: 'document_replaced' });
      }
    }
    const unknown = unknownMeetingParties(data, record);
    if (unknown.length > 0) {
      for (const code of unknown) unknownCodes.add(code);
      result.warnings.push({ meeting: ref.url, code: 'unknown_party' });
    }

    result.counts.meetings++;
    result.counts.items += data.items.length;
    result.counts.votes += data.items.reduce((n, i) => n + i.votes.length, 0);
    result.counts.decisionsNotRead += data.items.filter(
      (i) => i.kind === 'decision' && i.outcome === 'not_stated',
    ).length;

    if (before) stored.splice(stored.indexOf(before), 1);
    stored.push(data);

    const file = `${relativeDir}/${meetingFileName(data)}.json`;
    const out = await format(`${meetingFileName(data)}.json`, JSON.stringify(data, null, 2) + '\n');
    if (out.errors.length > 0) throw new Error(`${file}: oxfmt: ${out.errors[0]!.message}`);
    const path = resolve(root, file);
    if (existsSync(path) && readFileSync(path, 'utf8') === out.code) {
      result.unchanged++;
      return;
    }
    result.written.push(file);
    result.bytesWritten += Buffer.byteLength(out.code);
    pending.push({ path, code: out.code });
  }

  try {
    const meetings = new Map<string, MeetingRef>();
    const lists = [...config.start];
    // Grows while it is read: a list may point to further ones.
    for (const start of lists) {
      let found: MeetingRef[];
      let more: string[];
      try {
        const body = (await get(start)).text();
        found = adapter.listMeetings(body, start);
        more = adapter.moreLists?.(body, start, term) ?? [];
        for (const date of adapter.unread?.(body, start) ?? []) {
          if (date <= today && termOfDate(date) === term) {
            result.warnings.push({ meeting: start, date, code: 'file_not_understood' });
          }
        }
      } catch (err) {
        // A configured start URL may be named; one a list gave only when its words are clear.
        failed(start, err);
        continue;
      }
      lists.push(...more.filter((url) => !lists.includes(url)));
      // A list with no meetings at all means the page is not the one the adapter knows.
      if (found.length === 0 && more.length === 0) {
        result.failures.push({ url: start, detail: 'no meetings in the list', kind: 'invalid' });
      }
      for (const m of found) meetings.set(m.url, m);
    }
    for (const url of meetings.keys()) listed.add(url);
    const held = [...meetings.values()]
      .filter((m) => m.date <= today && termOfDate(m.date) === term)
      .sort((a, b) =>
        `${a.date} ${a.time ?? ''} ${a.url}`.localeCompare(`${b.date} ${b.time ?? ''} ${b.url}`),
      );
    for (const ref of held) await meeting(ref);
  } catch (err) {
    // Reported by the fetcher below.
    if (!(err instanceof PlaceStopped)) throw err;
  }

  // A party the place record lacks fails src/data/local.test.ts, and with it a whole CI run.
  if (unknownCodes.size > 0) {
    const codes = [...unknownCodes].sort().join(', ');
    result.leftOut = `a meeting names a party the place record does not have: ${codes}`;
    result.written = [];
    result.bytesWritten = 0;
  } else if (!dryRun) {
    for (const { path, code } of pending) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileAtomic(path, code);
    }
  }

  if (options.model) result.model = options.model.take();
  const report = fetcher.report();
  result.requests = report.requests;
  if (report.stopped) {
    result.stopped = { ...report.stopped, url: shown(report.stopped.url) };
  }
  return result;
}
