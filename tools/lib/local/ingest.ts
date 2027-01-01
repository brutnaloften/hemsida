/**
 * The local ingest of one place: meeting list, meeting pages, minutes, one file per meeting
 * (docs/local-ingest.md, "Ingest"). No model. It writes and never deletes, stores only URLs as the
 * pages link them (never the URL after a redirect) and no person's name.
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
import { meetingplus } from './adapters/meetingplus.ts';
import type { Adapter, DocumentRef, MeetingRef } from './adapters/types.ts';
import { FetchFailed, PlaceStopped, PolicyError, type createFetchSession } from './fetch.ts';
import { mergeMinutes, type DocumentParse, type MergedWarning } from './merge.ts';
import { minutesProfile, type MinutesProfile } from './protocol/profile.ts';
import type { ParseResult } from './protocol/types.ts';
import { placeKey, type SourceConfig } from './source-config.ts';

export const ADAPTERS: Readonly<Record<string, Adapter>> = { meetingplus };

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
  dryRun?: boolean;
}

export interface MeetingWarning extends Omit<MergedWarning, 'document' | 'code'> {
  meeting: string;
  document?: string;
  code: MergedWarning['code'] | 'documents_gone' | 'unknown_party';
}

export interface PlaceResult {
  place: string;
  skipped?: string;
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
  const { root, term, today, session, parsePdf, offline, recheck, dryRun } = options;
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

  const get = async (url: string) => {
    const doc = await fetcher.get(url);
    if (!doc.fromCache) result.downloadedBytes += doc.bytes.length;
    return doc;
  };

  /** One URL that could not be had; anything else ends the place. */
  const failed = (url: string, err: unknown) => {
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
    const known = stored.find((m) => m.url === ref.url);
    const old = daysBetween(ref.date, today) > RECHECK_DAYS;
    if (known && known.documents.length > 0 && old && !recheck && !offline) {
      result.notRechecked++;
      return;
    }

    let refs: DocumentRef[];
    try {
      refs = adapter!.minutes((await get(ref.url)).text(), ref.url);
    } catch (err) {
      return failed(ref.url, err);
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
    for (const document of refs) {
      try {
        const doc = await get(document.url);
        if (doc.kind !== 'pdf') {
          const detail = `expected a PDF, got ${doc.kind}`;
          result.failures.push({ url: document.url, detail, kind: 'fetch' });
          return;
        }
        documents.push({ url: document.url, id: document.id, sha256: doc.sha256 });
        files.push(doc.bytes);
      } catch (err) {
        return failed(document.url, err);
      }
    }

    // A renamed meeting page links the same files from new URLs, and keeps its stored file.
    const before =
      known ??
      stored.find(
        (m) =>
          m.date === ref.date &&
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
    if (unknownMeetingParties(data, record).length > 0) {
      result.warnings.push({ meeting: ref.url, code: 'unknown_party' });
    }

    result.counts.meetings++;
    result.counts.items += data.items.length;
    result.counts.votes += data.items.reduce((n, i) => n + i.votes.length, 0);
    result.counts.decisionsNotRead += data.items.filter(
      (i) => i.kind === 'decision' && (i.outcome === 'not_stated' || i.outcome === 'other'),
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
    if (!dryRun) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileAtomic(path, out.code);
    }
  }

  try {
    const meetings = new Map<string, MeetingRef>();
    for (const start of config.start) {
      let listed: MeetingRef[];
      try {
        listed = adapter.listMeetings((await get(start)).text(), start);
      } catch (err) {
        failed(start, err);
        continue;
      }
      // A list with no meetings at all means the page is not the one the adapter knows.
      if (listed.length === 0) {
        result.failures.push({ url: start, detail: 'no meetings in the list', kind: 'invalid' });
      }
      for (const m of listed) meetings.set(m.url, m);
    }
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

  const report = fetcher.report();
  result.requests = report.requests;
  if (report.stopped) result.stopped = report.stopped;
  return result;
}
