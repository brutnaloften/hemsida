/**
 * Turns a parsed submission's classified source lines (`./types.ts`'s `SourceRef`) into fetched,
 * verified text from an allowlisted origin, or a specific Swedish rejection (epic hemsida-fngu,
 * design doc section 2 "fetches the cited source(s)"; epic design S-1, S-9).
 *
 * Two shapes of source line:
 *  - `{ kind: 'riksdag', dokId }` (evidence submissions): fetched as a Riksdag document via
 *    `../riksdag.ts` (metadata) and `../riksdag-text.ts` (the SAME full text the data-review
 *    reviewer's `fetchText` sees, so drafter, quote check and reviewer all agree on one text).
 *    Only `dir`/`sou`/`ds`/`prop`/`bet` documents count as evidence (decision hemsida-fngu.1 Q1
 *    addendum, mirroring `PAIRABLE_KINDS` in `../data-review/retry-candidate.ts`); `sfs` (laws
 *    reach promises automatically via the SFS register pipeline), `mot` and `skr` (special verdict
 *    roles) each get their own Swedish rejection, as does any other unexpected document type.
 *  - `{ kind: 'url', url }` (new-promise submissions): matched against `src/data/sources/*.json`
 *    (its `url`, `archive`, or a bare source id), restricted to `manifesto`/`government_agreement`
 *    sources of the CURRENT term (decision hemsida-fngu.1 Q2/Q3: a new promise is only accepted
 *    against a source of the term that is being collected right now — never hardcoded, derived
 *    from the term records' own ids via `currentTermId`). Its PDF is then downloaded and turned
 *    into per-page text the same way `tools/extract-pdf-text.ts` does (pypdf via
 *    `../pdf-extract.ts`'s `extractPdfPages`, normalised and form-feed-joined by `../pdf-text.ts`),
 *    cached at `tools/out/submission-cache/<source-id>.txt`. Locating the submitter's quote on a
 *    page is deliberately NOT done here — that is the new-promise drafter's job (hemsida-fngu.6).
 *  - An evidence submission's `url` ref, or a new-promise submission's `riksdag` ref, is rejected
 *    outright (no fetch): the two kinds only make sense for their own submission type.
 *
 * Fetch safety (design "Fetch safety"): `../riksdag.ts`/`../riksdag-text.ts` only ever request
 * `data.riksdagen.se` (their own hardcoded base URL; existing, unmodified client behaviour, 1
 * req/s by default). This module's OWN new fetching -- a matched source's PDF -- additionally
 * only ever requests that source's own `url`/`archive` hosts plus `web.archive.org`
 * (`safeFetch`): redirects are followed manually and re-checked against that allowlist on every
 * hop, with a 20 s timeout and a 25 MB response cap. No other network access happens from this
 * module, and a `url` ref that matches no source is rejected without any fetch at all.
 *
 * Everything that reaches the network or the clock is behind the injected `SourceResolutionDeps`
 * (`fetch`, `clock`, cache dirs, `root`), so tests run fully offline; `createFakeSourceDeps` builds
 * one from a small fixture for `--fake` runs (hemsida-fngu.8).
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { resolve } from 'node:path';
import { sourceSchema, type Source } from '../../../src/schema/promise.ts';
import { extractPdfPages } from '../pdf-extract.ts';
import { joinPages } from '../pdf-text.ts';
import { splitPages } from '../manifesto-extract.ts';
import { createRiksdagClient, RiksdagHttpError } from '../riksdag.ts';
import { createTextFetcher } from '../riksdag-text.ts';
import { isSkrivelse, type StoreDocument } from '../apply-links.ts';
import { BARE_DOK_ID_RE } from './types.ts';
import type { Submission, SourceRef } from './types.ts';
import type { SourceRejectReason } from './outcome-marker.ts';

/** Mirrors `PAIRABLE_KINDS` in `../data-review/retry-candidate.ts` (not exported there, and that
 * file is read-only for this bead): the only Riksdag document types a submission may cite as
 * evidence. */
const PAIRABLE_DOKTYPER: ReadonlySet<string> = new Set(['dir', 'sou', 'ds', 'prop', 'bet']);

/** A Riksdag document resolved from a `{ kind: 'riksdag' }` ref (evidence submissions). */
export interface ResolvedRiksdagItem {
  kind: 'riksdag';
  ref: Extract<SourceRef, { kind: 'riksdag' }>;
  doc: StoreDocument;
  /** The document's full text, exactly as `../riksdag-text.ts`'s `createTextFetcher` returns it. */
  text: string;
}

/** A `src/data/sources/` entry resolved from a `{ kind: 'url' }` ref (new-promise submissions). */
export interface ResolvedSourceItem {
  kind: 'source';
  ref: Extract<SourceRef, { kind: 'url' }>;
  source: Source;
  /** 1-based per-page text (index 0 = page 1), split from the cached joined text. Quote location
   * on a page is the new-promise drafter's job (hemsida-fngu.6), not this module's. */
  pages: string[];
}

export type ResolvedItem = ResolvedRiksdagItem | ResolvedSourceItem;

/**
 * `items` are every ref that resolved; `problems` are Swedish sentences for every ref that did
 * not, kept even when other refs of the same submission DID resolve, so the final comment can say
 * which line failed and why (design S-1/S-9: this bead only produces structured results, the
 * rejection-memory check itself is the orchestration bead's job). `reason` is the code all of
 * `problems` share, or `source_not_accepted` when they differ.
 */
export type ResolvedSources =
  | { ok: true; items: ResolvedItem[]; problems: string[] }
  | { ok: false; problems: string[]; reason: SourceRejectReason };

/** One source line turned away: the Swedish detail for the issue comment, and its code. */
interface Refusal {
  ok: false;
  problem: string;
  reason: SourceRejectReason;
}

export interface SourceResolutionDeps {
  /** Repo root: `src/data/sources/*.json` and `src/data/<term>/term.json` are read from here. */
  root: string;
  fetch?: typeof fetch;
  /** Defaults to `() => new Date()`. Drives `currentTermId` and `urlDeadAsOf`. */
  clock?: () => Date;
  /** `../riksdag-text.ts`'s text cache, e.g. `tools/out/riksdag-text`. */
  riksdagTextCacheDir: string;
  /** Extracted-source-PDF-text cache, e.g. `tools/out/submission-cache`. */
  submissionCacheDir: string;
  /** Passed through to `createRiksdagClient`/`createTextFetcher`. Omit to use their own default
   * (1000 ms; "existing client behaviour" in the design doc). */
  minIntervalMs?: number;
  /** Per-request timeout for this module's own PDF fetches. Default 20000. */
  fetchTimeoutMs?: number;
  /** Per-response byte cap for this module's own PDF fetches. Default 25 MB. */
  maxResponseBytes?: number;
  /** python3 binary for PDF extraction (`../pdf-extract.ts`). Default 'python3'. */
  python?: string;
  /** Overrides PDF-page extraction (e.g. for offline tests / `--fake` runs, which never shell out
   * to python). Defaults to `extractPdfPages` from `../pdf-extract.ts`. */
  extractPdfText?: (pdfPath: string) => string[];
}

// ---------------------------------------------------------------------------
// Term helpers
// ---------------------------------------------------------------------------

/** A term's approximate date range, derived from its `YYYY-YYYY` id: Swedish general elections
 * are held the second Sunday of September every four years, and the new mandate period's
 * government typically forms within weeks after. `src/data/<term>/term.json` carries no explicit
 * date range (data-model.md), so this is the one place that turns the id into one; tests can rely
 * on the exact boundary (1 September). */
export function termDateRange(termId: string): { start: Date; end: Date } {
  const m = /^(\d{4})-(\d{4})$/.exec(termId);
  if (!m) throw new Error(`not a term id: "${termId}"`);
  const [a, b] = [Number(m[1]), Number(m[2])];
  return { start: new Date(Date.UTC(a, 8, 1)), end: new Date(Date.UTC(b, 8, 1)) };
}

/** The term (from `termIds`) whose date range contains `date`, if any. */
export function termContaining(termIds: readonly string[], date: Date): string | undefined {
  return termIds.find((id) => {
    const { start, end } = termDateRange(id);
    return date >= start && date < end;
  });
}

/**
 * The current term: the one from `termIds` whose range contains `now`, falling back to the
 * latest-starting term at or before `now` (there is no "next" term.json yet) or, if `now` is
 * before every term's start, the earliest term. Never hardcodes an id.
 */
export function currentTermId(termIds: readonly string[], now: Date): string {
  const exact = termContaining(termIds, now);
  if (exact) return exact;
  if (termIds.length === 0) throw new Error('no terms defined');
  const byStart = [...termIds].sort(
    (a, b) => termDateRange(a).start.getTime() - termDateRange(b).start.getTime(),
  );
  const atOrBefore = byStart.filter((id) => termDateRange(id).start.getTime() <= now.getTime());
  return atOrBefore.at(-1) ?? byStart[0]!;
}

function listTermIds(root: string): string[] {
  const dataDir = resolve(root, 'src/data');
  return readdirSync(dataDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^\d{4}-\d{4}$/.test(e.name))
    .filter((e) => existsSync(resolve(dataDir, e.name, 'term.json')))
    .map((e) => e.name);
}

/** The parts of a `term.json` this module needs: its id and which agreement source ids it lists. */
interface TermRecord {
  id: string;
  agreements: string[];
}

function loadTermRecords(root: string): TermRecord[] {
  return listTermIds(root).map((id) => {
    const raw = JSON.parse(readFileSync(resolve(root, 'src/data', id, 'term.json'), 'utf8')) as {
      agreements?: unknown;
    };
    const agreements = Array.isArray(raw.agreements)
      ? raw.agreements.filter((a) => typeof a === 'string')
      : [];
    return { id, agreements };
  });
}

/**
 * Which term a `src/data/sources/*.json` entry belongs to, derived from the data rather than the
 * source's own `date` (a manifesto is published BEFORE the election it targets, so its `date`
 * falls in the PREVIOUS term's date range -- using `termContaining` on it rejects most real
 * manifestos, e.g. valmanifest-2026-c/-kd/-l/-mp/-v, all dated well before 2026-09-01).
 *  - `government_agreement`: the term whose `term.json` lists this source's id in `agreements`
 *    (that field already exists for exactly this purpose, see data-model.md).
 *  - `manifesto` (and anything else that reaches this function): the term starting in the
 *    election year encoded in the source's own `date` (data-model.md, "year of the source date,
 *    the election year" -- a manifesto's `date` is recorded as that year regardless of the exact
 *    publish day, so comparing the YEAR is correct where comparing the full date range is not).
 */
export function sourceTermId(source: Source, terms: readonly TermRecord[]): string | undefined {
  if (source.kind === 'government_agreement') {
    return terms.find((t) => t.agreements.includes(source.id))?.id;
  }
  const electionYear = source.date.slice(0, 4);
  return terms.find((t) => t.id.startsWith(`${electionYear}-`))?.id;
}

// ---------------------------------------------------------------------------
// Source matching
// ---------------------------------------------------------------------------

function loadSources(root: string): Source[] {
  const dir = resolve(root, 'src/data/sources');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => sourceSchema.parse(JSON.parse(readFileSync(resolve(dir, f), 'utf8'))));
}

/** Scheme, trailing slash and `www.` are ignored (design "URL refs"). */
function normalizeMatchUrl(raw: string): string {
  try {
    const u = new URL(raw.trim());
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    return `${host}${u.pathname.replace(/\/+$/, '')}${u.search}`;
  } catch {
    return raw.trim().toLowerCase();
  }
}

/** Matches a submitted line (URL, or a bare source id) against the known sources. */
export function matchSource(sources: readonly Source[], given: string): Source | undefined {
  const trimmed = given.trim();
  const byId = sources.find((s) => s.id === trimmed);
  if (byId) return byId;
  const norm = normalizeMatchUrl(trimmed);
  return sources.find(
    (s) => normalizeMatchUrl(s.url) === norm || normalizeMatchUrl(s.archive) === norm,
  );
}

// ---------------------------------------------------------------------------
// Allowlisted fetch (this module's PDF downloads only)
// ---------------------------------------------------------------------------

type SafeFetchResult = { ok: true; body: ArrayBuffer } | { ok: false; reason: string };

/** `scheme://host[:port]`, so a redirect can't slip through to the same hostname on a different
 * port or scheme (e.g. plain `http:` where only `https:` was allowlisted). */
function originOf(raw: string): string {
  const u = new URL(raw);
  return `${u.protocol}//${u.host}`;
}

/** Thrown by `readBodyCapped` when the streamed body exceeds `maxBytes` before it ends. */
class BodyTooLargeError extends Error {}

/** Best-effort: discard a response body we are not going to read (a redirect or an error
 * response), so the underlying connection can be released instead of left dangling. */
async function drainBody(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    // best effort only
  }
}

/**
 * Reads `res.body` as a stream, counting bytes as they arrive and aborting (via `controller`,
 * which also governs the whole hop's timeout) and cancelling the stream as soon as the running
 * total exceeds `maxBytes` -- never waiting for a full, unbounded body to buffer in memory first.
 * Falls back to `res.arrayBuffer()` only when the response has no readable `body` (some fetch
 * fakes used in tests).
 */
async function readBodyCapped(
  res: Response,
  maxBytes: number,
  controller: AbortController,
): Promise<ArrayBuffer> {
  if (!res.body) {
    const buf = await res.arrayBuffer();
    if (buf.byteLength > maxBytes) throw new BodyTooLargeError();
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        controller.abort();
        await reader.cancel().catch(() => {});
        throw new BodyTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // already released by cancel()
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out.buffer;
}

async function safeFetch(
  startUrl: string,
  allowedOrigins: ReadonlySet<string>,
  deps: Pick<SourceResolutionDeps, 'fetch' | 'fetchTimeoutMs' | 'maxResponseBytes'>,
  maxRedirects = 5,
): Promise<SafeFetchResult> {
  const doFetch = deps.fetch ?? fetch;
  const timeoutMs = deps.fetchTimeoutMs ?? 20_000;
  const maxBytes = deps.maxResponseBytes ?? 25 * 1024 * 1024;
  let current = startUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    let url: URL;
    try {
      url = new URL(current);
    } catch {
      return { ok: false, reason: `ogiltig url: ${current}` };
    }
    if (!allowedOrigins.has(originOf(current))) {
      return { ok: false, reason: `värden "${url.hostname}" är inte tillåten` };
    }
    // One controller/timer covers the ENTIRE hop -- the request AND reading its body -- not just
    // until the headers arrive, so a slow body drip can't run past the stated timeout.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      let res: Response;
      try {
        res = await doFetch(current, { redirect: 'manual', signal: controller.signal });
      } catch (err) {
        return { ok: false, reason: `nätverksfel mot ${current}: ${errMsg(err)}` };
      }
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        await drainBody(res);
        if (!loc) return { ok: false, reason: `omdirigering utan location från ${current}` };
        current = new URL(loc, current).toString();
        continue;
      }
      if (!res.ok) {
        await drainBody(res);
        return { ok: false, reason: `HTTP ${res.status} för ${current}` };
      }
      const contentLength = res.headers.get('content-length');
      if (contentLength && Number(contentLength) > maxBytes) {
        await drainBody(res);
        return { ok: false, reason: `svaret är för stort (${contentLength} bytes)` };
      }
      try {
        const body = await readBodyCapped(res, maxBytes, controller);
        return { ok: true, body };
      } catch (err) {
        if (err instanceof BodyTooLargeError) {
          return { ok: false, reason: `svaret är för stort (över ${maxBytes} bytes)` };
        }
        return { ok: false, reason: `nätverksfel mot ${current}: ${errMsg(err)}` };
      }
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, reason: 'för många omdirigeringar' };
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ---------------------------------------------------------------------------
// Riksdag refs (evidence submissions)
// ---------------------------------------------------------------------------

const SKRIVELSE_REFUSAL: Refusal = {
  ok: false,
  reason: 'document_type_skrivelse',
  problem: 'Skrivelser kan inte skickas in som belägg; de har en egen roll i bedömningen.',
};

function rejectedDoktyp(doktyp: string): Refusal | null {
  if (PAIRABLE_DOKTYPER.has(doktyp)) return null;
  switch (doktyp) {
    case 'sfs':
      return {
        ok: false,
        reason: 'document_type_law',
        problem:
          'Lagar (SFS) räknas inte som ett enskilt belägg; de kopplas automatiskt till löften ' +
          'via SFS-registret.',
      };
    case 'mot':
      return {
        ok: false,
        reason: 'document_type_motion',
        problem: 'Motioner kan inte skickas in som belägg; de har en egen roll i bedömningen.',
      };
    case 'skr':
      return SKRIVELSE_REFUSAL;
    default:
      return {
        ok: false,
        reason: 'document_type_other',
        problem:
          `Dokumenttypen "${doktyp}" kan inte användas som belägg; vi använder bara ` +
          'kommittédirektiv, utredningar (SOU/Ds), propositioner och betänkanden.',
      };
  }
}

async function resolveRiksdagRef(
  ref: Extract<SourceRef, { kind: 'riksdag' }>,
  deps: SourceResolutionDeps,
): Promise<{ ok: true; item: ResolvedRiksdagItem } | Refusal> {
  // Defense in depth: `ref.dokId` already passed `sourceRefSchema`'s own BARE_DOK_ID_RE check
  // upstream, but this function does not trust its caller -- `ref.dokId` ends up in a cache file
  // path (via `createTextFetcher`), so it is re-checked here too.
  if (!BARE_DOK_ID_RE.test(ref.dokId)) {
    return {
      ok: false,
      reason: 'document_not_found',
      problem: `"${ref.dokId}" är inte ett giltigt riksdagsdokument-id.`,
    };
  }
  const client = createRiksdagClient({ fetch: deps.fetch, minIntervalMs: deps.minIntervalMs });
  let status: Awaited<ReturnType<typeof client.getDocumentStatus>>;
  try {
    status = await client.getDocumentStatus(ref.dokId);
  } catch (err) {
    if (err instanceof RiksdagHttpError && err.status === 404) {
      return {
        ok: false,
        reason: 'document_not_found',
        problem: `Riksdagens dokument-id "${ref.dokId}" kunde inte hittas.`,
      };
    }
    return {
      ok: false,
      reason: 'document_fetch_failed',
      problem: `Kunde inte hämta riksdagsdokumentet "${ref.dokId}": ${errMsg(err)}`,
    };
  }
  const doc = status.document;
  if (doc.dok_id === '') {
    return {
      ok: false,
      reason: 'document_not_found',
      problem: `Riksdagens dokument-id "${ref.dokId}" kunde inte hittas.`,
    };
  }
  const refusal = rejectedDoktyp(doc.doktyp);
  if (refusal) return refusal;

  const fetchText = createTextFetcher({
    cacheDir: deps.riksdagTextCacheDir,
    fetch: deps.fetch,
    minIntervalMs: deps.minIntervalMs,
  });
  const text = await fetchText(doc.dok_id);
  if (!text || text.trim() === '') {
    return {
      ok: false,
      reason: 'document_no_text',
      problem: `Dokumentet "${ref.dokId}" (${doc.titel}) saknar text att granska mot.`,
    };
  }

  const storeDoc: StoreDocument = {
    dok_id: doc.dok_id,
    doktyp: doc.doktyp,
    rm: doc.rm,
    beteckning: doc.beteckning,
    titel: doc.titel,
    // The status API answers "YYYY-MM-DD 00:00:00"; evidence dates are day only, as at ingest.
    datum: doc.datum.slice(0, 10),
    url: doc.dokument_url_html,
    text: text.slice(0, 600),
  };
  // The Riksdag store files a regeringens skrivelse under doktyp `prop` (apply-links.ts's
  // `isSkrivelse`), so `rejectedDoktyp` above -- which only looks at the raw `doktyp` field
  // -- lets one through as an accepted `prop`. It has its own role in the verdict rules (never a
  // submittable belägg; it is added by hand for an other_action promise whose act is the
  // skrivelse itself) and must be rejected here, the same as an explicit `skr` dok_id.
  if (isSkrivelse(storeDoc)) return SKRIVELSE_REFUSAL;
  return { ok: true, item: { kind: 'riksdag', ref, doc: storeDoc, text } };
}

// ---------------------------------------------------------------------------
// URL refs (new-promise submissions)
// ---------------------------------------------------------------------------

async function fetchSourcePages(
  source: Source,
  deps: SourceResolutionDeps,
): Promise<{ ok: true; pages: string[] } | Refusal> {
  mkdirSync(deps.submissionCacheDir, { recursive: true });
  const cachePath = resolve(deps.submissionCacheDir, `${source.id}.txt`);
  if (existsSync(cachePath)) {
    return { ok: true, pages: splitPages(readFileSync(cachePath, 'utf8')) };
  }

  const now = (deps.clock ?? (() => new Date()))();
  const deadAsOf = source.urlDeadAsOf;
  const archiveFirst =
    deadAsOf !== undefined && new Date(`${deadAsOf}T00:00:00Z`).getTime() <= now.getTime();
  const candidates = archiveFirst ? [source.archive, source.url] : [source.url, source.archive];
  const allowedOrigins = new Set([source.url, source.archive].map(originOf));
  allowedOrigins.add('https://web.archive.org');

  let body: ArrayBuffer | undefined;
  let lastReason = '';
  for (const candidate of candidates) {
    const res = await safeFetch(candidate, allowedOrigins, deps);
    if (res.ok) {
      body = res.body;
      break;
    }
    lastReason = res.reason;
  }
  if (!body) {
    return {
      ok: false,
      reason: 'source_fetch_failed',
      problem: `Kunde inte hämta källans dokument "${source.title}": ${lastReason}`,
    };
  }

  const pdfPath = resolve(deps.submissionCacheDir, `${source.id}.pdf.tmp`);
  writeFileSync(pdfPath, Buffer.from(body));
  const extract =
    deps.extractPdfText ?? ((p: string) => extractPdfPages(p, deps.python ?? 'python3'));
  let rawPages: string[];
  try {
    rawPages = extract(pdfPath);
  } catch (err) {
    return {
      ok: false,
      reason: 'source_fetch_failed',
      problem: `Kunde inte läsa PDF:en för "${source.title}": ${errMsg(err)}`,
    };
  } finally {
    try {
      unlinkSync(pdfPath);
    } catch {
      // best effort; a leftover temp file is harmless and cleaned up on the next run.
    }
  }

  const text = joinPages(rawPages);
  writeFileSync(cachePath, text);
  return { ok: true, pages: splitPages(text) };
}

async function resolveUrlRefAsSource(
  ref: Extract<SourceRef, { kind: 'url' }>,
  deps: SourceResolutionDeps,
  ctx: { sources: readonly Source[]; terms: readonly TermRecord[]; currentTerm: string },
): Promise<{ ok: true; item: ResolvedSourceItem } | Refusal> {
  const source = matchSource(ctx.sources, ref.url);
  if (!source) {
    return {
      ok: false,
      reason: 'source_unknown',
      problem: `"${ref.url}" matchar ingen känd källa (valmanifest eller överenskommelse).`,
    };
  }
  if (source.kind !== 'manifesto' && source.kind !== 'government_agreement') {
    return {
      ok: false,
      reason: 'source_wrong_kind',
      problem:
        `Källan "${source.title}" kan inte användas för ett nytt löfte (bara valmanifest och ` +
        'överenskommelser räknas).',
    };
  }
  const sourceTerm = sourceTermId(source, ctx.terms);
  if (sourceTerm !== ctx.currentTerm) {
    return {
      ok: false,
      reason: 'source_old_term',
      problem: `Källan "${source.title}" hör inte till den pågående mandatperioden (${ctx.currentTerm}).`,
    };
  }
  const pages = await fetchSourcePages(source, deps);
  if (!pages.ok) return pages;
  return { ok: true, item: { kind: 'source', ref, source, pages: pages.pages } };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

const NOT_RIKSDAG_EVIDENCE =
  'Bara riksdagsdokument kan användas som belägg just nu; det här är inte ett sådant.';
const NOT_A_SOURCE_QUOTE =
  'Ett nytt löfte måste citera en befintlig källa (till exempel ett valmanifest eller en ' +
  'överenskommelse), inte ett riksdagsdokument.';

/**
 * Resolves every classified source line of a `Submission` into fetched, verified text (or a
 * specific Swedish rejection). Never throws on a bad or unreachable source; only on a
 * misconfigured `deps` (e.g. a missing `src/data` directory).
 */
export async function resolveSources(
  submission: Submission,
  deps: SourceResolutionDeps,
): Promise<ResolvedSources> {
  const items: ResolvedItem[] = [];
  const problems: string[] = [];
  const codes = new Set<SourceRejectReason>();
  const refuse = (r: Refusal) => {
    problems.push(r.problem);
    codes.add(r.reason);
  };

  let urlCtx: { sources: Source[]; terms: TermRecord[]; currentTerm: string } | undefined;
  if (submission.type === 'promise') {
    const termIds = listTermIds(deps.root);
    urlCtx = {
      sources: loadSources(deps.root),
      terms: loadTermRecords(deps.root),
      currentTerm: currentTermId(termIds, (deps.clock ?? (() => new Date()))()),
    };
  }

  for (const ref of submission.refs) {
    if (submission.type === 'evidence') {
      if (ref.kind === 'riksdag') {
        const result = await resolveRiksdagRef(ref, deps);
        if (result.ok) items.push(result.item);
        else refuse(result);
      } else {
        refuse({ ok: false, reason: 'not_riksdag_document', problem: NOT_RIKSDAG_EVIDENCE });
      }
    } else {
      if (ref.kind === 'url') {
        const result = await resolveUrlRefAsSource(ref, deps, urlCtx!);
        if (result.ok) items.push(result.item);
        else refuse(result);
      } else {
        refuse({
          ok: false,
          reason: 'source_is_riksdag_document',
          problem: NOT_A_SOURCE_QUOTE,
        });
      }
    }
  }

  if (items.length > 0) return { ok: true, items, problems };
  const [only, ...others] = codes;
  const reason = only && others.length === 0 ? only : 'source_not_accepted';
  return { ok: false, problems, reason };
}

// ---------------------------------------------------------------------------
// Fake deps for offline / --fake runs (hemsida-fngu.8)
// ---------------------------------------------------------------------------

/** One fixture Riksdag document, keyed by `dok_id`, for `createFakeSourceDeps`. The field is named
 * `dokument_url_html`, not `url` (code review #367, discovered while adding `run.test.ts`
 * coverage): the real Riksdag `dokumentstatus` response (and `resolveRiksdagRef`'s own
 * `storeDoc.url = doc.dokument_url_html`) uses that field name, and `createFakeSourceDeps` below
 * spreads this fixture verbatim into its fake response — a `url` field here was simply never
 * read, so a caller that followed this TYPE (rather than copying an untyped fixture object) would
 * have hit `resolveRiksdagRef`'s "Invalid URL" rejection for every fixture document. */
export interface FakeRiksdagDocFixture {
  doktyp: string;
  rm: string;
  beteckning: string;
  titel: string;
  datum: string;
  dokument_url_html: string;
  /** Full document text; omit (or set to `''`) to simulate an empty-text document. */
  text?: string;
}

export interface FakeSourceFixtures {
  /** `dok_id` -> fixture document; a missing key simulates an unknown/404 `dok_id`. */
  riksdagDocuments?: Record<string, FakeRiksdagDocFixture>;
  /** `source.id` -> pre-extracted raw per-page text, written straight into the submission-text
   * cache so `--fake` runs never download or shell out to python for a source's PDF. */
  sourcePages?: Record<string, string[]>;
}

/**
 * A `SourceResolutionDeps` driven entirely by `fixtures`, for `tools/process-submission.ts`'s
 * `--fake` offline smoke mode: no real network access and no python/pypdf dependency. `cacheDir`
 * is a scratch directory (e.g. under `--root`); its riksdag-text and submission-cache
 * subdirectories are created and seeded here. Document text is written straight into the cache,
 * since a short fixture text would be rejected as an incomplete response if fetched.
 */
export function createFakeSourceDeps(
  root: string,
  fixtures: FakeSourceFixtures,
  options: { cacheDir: string; now?: Date } = {
    cacheDir: resolve(root, 'tools/out/fake-submission'),
  },
): SourceResolutionDeps {
  const riksdagTextCacheDir = resolve(options.cacheDir, 'riksdag-text');
  const submissionCacheDir = resolve(options.cacheDir, 'submission-cache');
  mkdirSync(riksdagTextCacheDir, { recursive: true });
  mkdirSync(submissionCacheDir, { recursive: true });

  for (const [sourceId, pages] of Object.entries(fixtures.sourcePages ?? {})) {
    writeFileSync(resolve(submissionCacheDir, `${sourceId}.txt`), joinPages(pages));
  }

  for (const [dokId, doc] of Object.entries(fixtures.riksdagDocuments ?? {})) {
    writeFileSync(resolve(riksdagTextCacheDir, `${dokId}.xml`), doc.text ?? '');
  }

  const fakeFetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    const statusMatch = /\/dokumentstatus\/([^./]+)\.json$/.exec(url);
    if (statusMatch) {
      const doc = fixtures.riksdagDocuments?.[decodeURIComponent(statusMatch[1]!)];
      if (!doc) return new Response('not found', { status: 404 });
      return new Response(
        JSON.stringify({
          dokumentstatus: {
            dokument: { dok_id: decodeURIComponent(statusMatch[1]!), ...doc },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    // Any other URL (a source PDF) is unreachable in fake mode: seed `fixtures.sourcePages`
    // instead, which is read straight from the cache before any fetch happens.
    return new Response('not found in --fake mode', { status: 404 });
  }) as typeof fetch;

  return {
    root,
    fetch: fakeFetch,
    clock: () => options.now ?? new Date(),
    riksdagTextCacheDir,
    submissionCacheDir,
    minIntervalMs: 0,
    extractPdfText: () => {
      throw new Error(
        '--fake mode never extracts a PDF; seed FakeSourceFixtures.sourcePages instead',
      );
    },
  };
}
