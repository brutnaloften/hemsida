/**
 * Directive-to-inquiry-promise pass (`hemsida-koba`, `tools/dir-candidates.ts`).
 *
 * An inquiry promise is fulfilled once its kommittédirektiv exists, but a directive only reaches
 * the link judge when the keyword search or a scoring run proposed it for that promise. This pass
 * pairs every directive of a term (title plus its full text in `riksdag-text`) with the inquiry
 * promises that are not fulfilled, by the promise's keywords (the same rarity rule as the SFS law
 * candidates, `keywordCandidates`), and marks the best few per promise in the promise's
 * `riksdag-candidates` file with a `found_by` label, so a link run with `found_by: <label>` judges
 * exactly those pairs and `apply-links --incremental` writes the result.
 */
import { parseRiksdagText } from './riksdag-text.ts';
import { keywordCandidates, keywordHits } from './sfs-law-text.ts';
import type { CandidateFile } from './riksdag-candidates.ts';

/** Verdicts of an inquiry promise the pass looks for a directive for (everything but fulfilled and
 * the individually assessed verdicts, which a link run never recomputes). */
export const OPEN_INQUIRY_VERDICTS: ReadonlySet<string> = new Set([
  'unassessed',
  'no_evidence',
  'in_progress',
  'partially_fulfilled',
  'expired',
]);

export interface DirPromise {
  id: string;
  keywords: readonly string[];
  /** Directives dated before this (YYYY-MM-DD) are never proposed: the promise's search window. */
  from: string;
}

export interface DirDoc {
  dok_id: string;
  titel: string;
  datum: string;
  /** Full text of the directive (plain, any case). */
  text: string;
}

export interface DirCandidate {
  promise_id: string;
  dok_id: string;
  /** The promise keywords found in the directive. */
  hits: string[];
  /** The subset of `hits` found in the directive's title. */
  title_hits: string[];
}

/** Plain text of a cached `riksdag-text` document: its paragraphs joined by newlines. */
export function directiveText(raw: string): string {
  return parseRiksdagText(raw)
    .map((p) => p.text)
    .join('\n');
}

/**
 * The best `per` directives for each promise by keyword: at least `minHits` rare keywords in the
 * title or text, dated on or after the promise's `from`. Ranked by number of keyword hits, then by
 * hits in the title, then oldest first (the directive that set an inquiry up comes before its
 * tilläggsdirektiv). `skip` holds `<promise>::<dok_id>` pairs that must not be proposed (already
 * evidence, or on the rejection list).
 */
export function dirCandidates(
  promises: readonly DirPromise[],
  dirs: readonly DirDoc[],
  opts: { skip?: ReadonlySet<string>; per?: number; minHits?: number; maxShare?: number } = {},
): DirCandidate[] {
  const per = opts.per ?? 6;
  const byId = new Map(dirs.map((d) => [d.dok_id, d]));
  const lowered = new Map(dirs.map((d) => [d.dok_id, `${d.titel}\n${d.text}`.toLowerCase()]));
  const raw = keywordCandidates(promises, lowered, opts.skip, opts.minHits ?? 1, opts.maxShare);
  const from = new Map(promises.map((p) => [p.id, p.from]));
  const grouped = new Map<string, DirCandidate[]>();
  for (const c of raw) {
    const doc = byId.get(c.key)!;
    if (doc.datum < from.get(c.promise_id)!) continue;
    const title = doc.titel.toLowerCase();
    const list = grouped.get(c.promise_id) ?? [];
    list.push({
      promise_id: c.promise_id,
      dok_id: c.key,
      hits: c.hits,
      title_hits: c.hits.filter((k) => keywordHits(title, k)),
    });
    grouped.set(c.promise_id, list);
  }
  const out: DirCandidate[] = [];
  for (const p of promises) {
    const list = grouped.get(p.id) ?? [];
    list.sort(
      (a, b) =>
        b.hits.length - a.hits.length ||
        b.title_hits.length - a.title_hits.length ||
        byId.get(a.dok_id)!.datum.localeCompare(byId.get(b.dok_id)!.datum) ||
        a.dok_id.localeCompare(b.dok_id),
    );
    out.push(...list.slice(0, per));
  }
  return out;
}

/** Store fields a new candidate entry is built from. */
export interface StoreDir {
  dok_id: string;
  doktyp: string;
  rm: string;
  beteckning: string;
  datum: string;
  titel: string;
  organ: string;
  url: string;
}

/**
 * The promise's candidate file with `label` on every directive in `hits`: a directive already in
 * the file gets the label added to its `found_by`, a new one is put first with score 10 (like
 * `widen-candidates.ts`). `label` is also recorded in `queries`. Returns the same object when
 * nothing changes.
 */
export function markDirCandidates(
  file: CandidateFile,
  hits: readonly StoreDir[],
  label: string,
): CandidateFile {
  const existing = new Set(file.candidates.map((c) => c.dok_id));
  const wanted = new Set(hits.map((h) => h.dok_id));
  let changed = false;
  const candidates = file.candidates.map((c) => {
    if (!wanted.has(c.dok_id) || c.found_by.includes(label)) return c;
    changed = true;
    return { ...c, found_by: [...c.found_by, label] };
  });
  const added = hits
    .filter((h) => !existing.has(h.dok_id))
    .map((h) => ({
      dok_id: h.dok_id,
      doktyp: h.doktyp,
      rm: h.rm,
      beteckning: h.beteckning,
      datum: h.datum,
      titel: h.titel,
      organ: h.organ,
      url: h.url,
      found_by: [label],
      score: 10,
    }));
  if (added.length > 0) changed = true;
  const queries = file.queries.includes(label) ? file.queries : [...file.queries, label];
  if (!changed && queries === file.queries) return file;
  return { ...file, queries, candidates: [...added, ...candidates] };
}
