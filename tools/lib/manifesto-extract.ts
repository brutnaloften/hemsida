/**
 * Candidate format and validation for party-manifesto promises (logic; CLI in
 * tools/validate-manifesto-candidates.ts, workflow in docs/manifesto-extraction.md).
 *
 * Extraction is done by a Claude Code subagent, not the Anthropic API, so
 * nothing here calls a model. This module defines the rules the subagent
 * follows, the file format it writes, and the checks that file must pass.
 * Everything party-specific is derived from the source record.
 */

import { z } from 'zod';
import { AREAS } from '../../src/schema/areas.ts';
import { normalizeArea } from './area-mapping.ts';
import { COMMITTEES, slugify } from './common.ts';
import {
  AGREEMENT_OUTCOMES,
  PROMISE_TYPES,
  promiseSchema,
  type PromiseRecord,
  type Source,
  type Verdict,
} from './schema.ts';

export { COMMITTEES };

/** Instructions for the extraction subagent. Adapted from SYSTEM in tido-extract.ts. */
export const EXTRACTION_RULES = `You extract election promises from a Swedish party manifesto (valmanifest) so a human can review them as candidates.
A promise is a concrete commitment by the party to do, change, investigate, fund or achieve something if it gains influence. Skip background text, analysis and descriptive passages.
Rules:
- One candidate per distinct commitment; split bullet lists whose items are separate commitments, merge sentences that restate the same one.
- Skip pure value statements ("vi tror på frihet") and criticism of opponents. If such a passage still contains a commitment too unspecific to assess, keep it with type "vague".
- Write title and description in Swedish. area must be exactly one of: ${AREAS.join('; ')}. Keep descriptions faithful to the text; do not add outcomes or judgements.
- "page" is the page number in the PDF (1-based, counting the cover as page 1), not a printed page label.
- "quote" must be verbatim from that page (copy it exactly; it is checked mechanically against the page text).
- "section" is the manifesto's own section heading above the promise. It is review-only context.
- type: ${PROMISE_TYPES.join(', ')}. legislative = needs a law change; inquiry = the promise is to investigate (utreda); budget = an amount or spending change; outcome = a measurable result; other_action = government action outside the Riksdag; vague = too unspecific to assess.
- committee: the Riksdag committee most likely to handle the matter, one of: ${COMMITTEES.join(', ')}.
- keywords: 3-6 Swedish terms useful for searching Riksdag documents.
- Do not link to the Tidö agreement here; that is a separate step.
Prefer recall over precision, but do not invent promises.`;

/** What the extraction subagent writes for one promise (before ids and roles are derived). */
export const rawManifestoCandidateSchema = z.object({
  slug: z.string().describe('Short lowercase ASCII slug with hyphens'),
  section: z.string().describe("The manifesto's own section heading (review-only)"),
  title: z.string(),
  description: z.string(),
  page: z.number().int().positive(),
  quote: z.string(),
  type: z.string(),
  area: z.string(),
  committee: z.string(),
  keywords: z.array(z.string()),
});
export type RawManifestoCandidate = z.infer<typeof rawManifestoCandidateSchema>;

/** Link proposal to Tidö promises, filled in by the linking step. */
export const candidateLinkSchema = z.object({
  promises: z.array(z.string()),
  outcome: z.enum(AGREEMENT_OUTCOMES),
  note: z.string().nullable(),
  rationale: z.string(),
});

/** One entry of src/data/2022-2026/candidates/<source-id>.json. */
export const manifestoEntrySchema = z.object({
  section: z.string(),
  promise: promiseSchema,
  link: candidateLinkSchema.optional(),
});
export type ManifestoEntry = z.infer<typeof manifestoEntrySchema>;

type Role = 'government' | 'support' | 'opposition';

/**
 * Party roles per term. Parties not listed are in opposition. `'pending'` marks a term whose
 * government is not formed yet (matches `rolesPending` in the term record): promises then get no
 * roles at all, rather than a guessed one. Replace it with a table once the government exists,
 * together with the term record, and update the promises' `roles`.
 */
export const TERM_ROLES: Record<string, Record<string, Role> | 'pending'> = {
  // S+MP government; C and L supported it through Januariavtalet.
  '2018-2022': { S: 'government', MP: 'government', C: 'support', L: 'support' },
  '2022-2026': { M: 'government', KD: 'government', L: 'government', SD: 'support' },
  // Confirmed from primary sources (data.riksdagen.se protocol 2026/27:25, regeringen.se's
  // regeringsförklaringen and "Sveriges nya regering" press release): a four-party M+C+KD+L
  // government with no support party -- unlike Tidö, SD is not party to any agreement with the
  // government (see src/data/sources/samarbetsregeringen-2026.json and bead hemsida-e3b8).
  '2026-2030': { M: 'government', C: 'government', KD: 'government', L: 'government' },
};

export function rolesFor(term: string, parties: readonly string[]): Record<string, Role> {
  const table = TERM_ROLES[term];
  if (!table) throw new Error(`no role table for term ${term}; add it to TERM_ROLES`);
  if (table === 'pending') return {};
  return Object.fromEntries(parties.map((p) => [p, table[p] ?? 'opposition']));
}

/** `val2022-l` for a manifesto source dated 2022 with party L. The year is the year of the source `date`, which for a manifesto must be the election year. */
export function idPrefix(source: Pick<Source, 'kind' | 'parties' | 'date'>): string {
  if (source.kind !== 'manifesto') {
    throw new Error(`source kind must be "manifesto", got "${source.kind}"`);
  }
  if (source.parties.length !== 1) {
    throw new Error(`manifesto source must have exactly one party, got [${source.parties}]`);
  }
  return `val${source.date.slice(0, 4)}-${source.parties[0].toLowerCase()}`;
}

/** Turn a raw candidate into a schema-valid draft promise (verdict unassessed). Throws on invalid data. */
export function toManifestoEntry(
  raw: RawManifestoCandidate,
  source: Pick<Source, 'id' | 'kind' | 'parties' | 'date'>,
  taken: Set<string>,
  verdictDate: string,
  term = '2022-2026',
): ManifestoEntry {
  if (!(PROMISE_TYPES as readonly string[]).includes(raw.type)) {
    throw new Error(`unknown type "${raw.type}"`);
  }
  const base = `${idPrefix(source)}-${slugify(raw.slug) || slugify(raw.title)}`;
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
  const verdict: Verdict = { value: 'unassessed', reasoning: '', date: verdictDate, history: [] };
  const promise: PromiseRecord = promiseSchema.parse({
    id,
    term,
    title: raw.title.trim(),
    description: raw.description.trim(),
    source: { id: source.id, page: raw.page, quote: raw.quote.trim() || undefined },
    parties: [...source.parties],
    roles: rolesFor(term, source.parties),
    type: raw.type,
    area: normalizeArea(
      raw.area,
      (COMMITTEES as readonly string[]).includes(raw.committee) ? raw.committee : undefined,
      id,
    ),
    committee: (COMMITTEES as readonly string[]).includes(raw.committee)
      ? raw.committee
      : undefined,
    keywords: raw.keywords.map((k) => k.trim()).filter(Boolean),
    verdict,
    evidence: [],
  });
  return { section: raw.section.trim(), promise };
}

/** Normalise PDF text or a quote for comparison: ligatures, quotes, dashes, hyphenation, whitespace. */
export function normalizeText(s: string, softHyphen: 'join' | 'hyphen' = 'join'): string {
  return s
    .normalize('NFKC')
    .replace(
      /\u00AD([ \t]*)(\r?\n\s*)?/g,
      // 'join': a soft hyphen at a line end is invisible, so the word continues.
      // 'hyphen': the PDF draws it as a visible hyphen ("hälso- och", "hbtqi-flyktingar").
      (_m: string, sp: string, nl?: string) => (softHyphen === 'join' ? '' : nl ? '- ' : `-${sp}`),
    )
    .replace(/[‘’‚`´]/g, "'")
    .replace(/[“”„«»]/g, '"')
    .replace(/[‐‑–—−]/g, '-')
    .replace(/(\p{L})-[ \t]*\r?\n\s*(\p{L})/gu, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Hyphens and whitespace: the characters the loose comparison ignores. */
const LOOSE_STRIP_RE = /[-\s]/g;

/** Per-character form of `LOOSE_STRIP_RE`, for `looseMatchSpan`. Its own literal on purpose:
 * `.test` on a `/g` regex is stateful (`lastIndex`), so the shared one cannot be reused here. */
function isLooseStripped(ch: string): boolean {
  return /[-\s]/.test(ch);
}

/**
 * Strip every hyphen and space from the normalised text: the fallback comparison when a real
 * hyphen was split by a line break (`quoteMatchKind`'s `'loose'` tier), and also the right
 * comparison key for "is this substantively the same quote" elsewhere (e.g. duplicate-quote and
 * rejected-quote checks in `tools/lib/submission/promise-draft.ts`), since a quote located via the
 * loose fallback keeps the page's own unhealed hyphen/line-wrap artifact while an already-stored
 * quote for the same underlying text may be in healed (or differently split) form; comparing with
 * `normalizeText` alone would miss that they are the same passage (hemsida-wylq).
 */
export function looseKey(s: string): string {
  return normalizeText(s).replace(LOOSE_STRIP_RE, '');
}

/**
 * How a quote matched the page text: `exact` after normalisation (the primary check),
 * `loose` only when hyphens and spaces are ignored entirely, or `none`.
 *
 * Each strict mode reads every soft hyphen the same way, so a quote crossing both kinds (one that
 * joins a word and one the PDF draws as a visible hyphen) fails both and can only match loosely.
 */
export function quoteMatchKind(pageText: string, quote: string): 'exact' | 'loose' | 'none' {
  if (normalizeText(quote) === '') return 'none';
  // Strict first: try the soft hyphen as a word join, then as a visible hyphen.
  for (const mode of ['join', 'hyphen'] as const) {
    if (normalizeText(pageText, mode).includes(normalizeText(quote, mode))) return 'exact';
  }
  return looseKey(pageText).includes(looseKey(quote)) ? 'loose' : 'none';
}

/**
 * The span of `pageText` (as indices into `normalizeText(pageText, mode)`) that a `'loose'` match
 * (hyphens and spaces ignored entirely) corresponds to, or `null` when no such span exists for
 * that `mode`. This exists so a caller that needs to slice the matched text back out of the page
 * (not just learn that a match exists, the way `quoteMatchKind` does) can do so even when the
 * match is loose-only, e.g. a real hyphen split by a line break that whitespace-collapsing turned
 * into a visible `"word- word"` artifact (`docs/manifesto-extraction.md`, "Loose quote fallback").
 * The returned span is sliced from the PAGE text, never reconstructed from `quote` — same
 * provenance rule as the exact-match path.
 */
export function looseMatchSpan(
  pageText: string,
  quote: string,
  mode: 'join' | 'hyphen' = 'join',
): { start: number; end: number } | null {
  const normPage = normalizeText(pageText, mode);
  const normQuote = normalizeText(quote, mode);
  const looseQuote = normQuote.replace(LOOSE_STRIP_RE, '');
  if (looseQuote === '') return null;
  // Map each character kept by `looseKey`'s stripping rule back to its index in `normPage`.
  const keptIndices: number[] = [];
  let loosePage = '';
  for (let i = 0; i < normPage.length; i++) {
    const ch = normPage[i]!;
    if (isLooseStripped(ch)) continue;
    keptIndices.push(i);
    loosePage += ch;
  }
  const looseIdx = loosePage.indexOf(looseQuote);
  if (looseIdx < 0) return null;
  const start = keptIndices[looseIdx]!;
  const end = keptIndices[looseIdx + looseQuote.length - 1]! + 1;
  return { start, end };
}

/**
 * Where a quote that matches the page exactly starts or ends in the middle of a word, i.e. a
 * letter or digit sits right before its first or after its last character on the page.
 */
export function midWordCut(pageText: string, quote: string): 'start' | 'end' | 'both' | null {
  let page = '';
  let q = '';
  let idx = -1;
  for (const mode of ['join', 'hyphen'] as const) {
    page = normalizeText(pageText, mode);
    q = normalizeText(quote, mode);
    if (q === '') return null;
    idx = page.indexOf(q);
    if (idx >= 0) break;
  }
  if (idx < 0) return null;
  const word = /[\p{L}\p{N}]/u;
  const start = idx > 0 && word.test(page[idx - 1]) && word.test(q[0]);
  const end =
    idx + q.length < page.length && word.test(page[idx + q.length]) && word.test(q[q.length - 1]);
  return start && end ? 'both' : start ? 'start' : end ? 'end' : null;
}

/** True if the quote appears in the page text, strictly or via the loose fallback. */
export function quoteMatches(pageText: string, quote: string): boolean {
  return quoteMatchKind(pageText, quote) !== 'none';
}

/**
 * Build entries for a batch of raw candidates and merge them into the existing file contents.
 * Existing entries from pages the batch covers, or from `replacePages` (the whole page range of a
 * re-run chunk, so a page that now yields nothing is cleared too), are replaced; the result is
 * sorted by page, then id. Ids are derived (collisions with other promises or kept entries get a numeric suffix).
 * Throws on the first invalid candidate, so nothing is written for a bad batch.
 */
export function addRawCandidates(
  rawList: readonly unknown[],
  source: Pick<Source, 'id' | 'kind' | 'parties' | 'date'>,
  existingIds: ReadonlySet<string>,
  existing: readonly ManifestoEntry[],
  verdictDate: string,
  term = '2022-2026',
  replacePages: Iterable<number> = [],
): ManifestoEntry[] {
  const parsed = rawList.map((r, i) => {
    const res = rawManifestoCandidateSchema.safeParse(r);
    if (!res.success) {
      const issues = res.error.issues.map((e) => `${e.path.join('.')}: ${e.message}`);
      throw new Error(`raw candidate [${i}]: ${issues.join('; ')}`);
    }
    return res.data;
  });
  const pages = new Set([...replacePages, ...parsed.map((r) => r.page)]);
  const kept = existing.filter((e) => !pages.has(e.promise.source.page ?? -1));
  const taken = new Set([...existingIds, ...kept.map((e) => e.promise.id)]);
  const fresh = parsed.map((r, i) => {
    let entry: ManifestoEntry;
    try {
      entry = toManifestoEntry(r, source, taken, verdictDate, term);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`raw candidate [${i}] (${r.slug || r.title}): ${message}`, { cause: err });
    }
    taken.add(entry.promise.id);
    return entry;
  });
  return [...kept, ...fresh].sort(
    (a, b) =>
      (a.promise.source.page ?? 0) - (b.promise.source.page ?? 0) ||
      a.promise.id.localeCompare(b.promise.id),
  );
}

/**
 * Split pdftotext output into 1-based pages. pdftotext ends every page with a form feed,
 * so the trailing empty piece is dropped.
 */
export function splitPages(text: string): string[] {
  const pages = text.split('\f');
  if (pages.length > 0 && pages[pages.length - 1].trim() === '') pages.pop();
  return pages;
}

export interface ValidationContext {
  sourceId: string;
  /** Ids of existing files in promises/. */
  existingIds: ReadonlySet<string>;
  /** Ids of Tidö promises that links may point at. */
  tidoIds: ReadonlySet<string>;
  /** 1-based page texts (index 0 = page 1), or null to skip the quote check. */
  pages: readonly string[] | null;
  /** Expected id prefix, e.g. val2022-l. Skipped when omitted. */
  prefix?: string;
}

export interface ValidationResult {
  errors: string[];
  warnings: string[];
  count: number;
  linked: number;
}

/** Validate a parsed candidate file. Never throws on bad data; reports errors instead. */
export function validateCandidates(data: unknown, ctx: ValidationContext): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!Array.isArray(data)) {
    return { errors: ['candidate file must be a JSON array'], warnings, count: 0, linked: 0 };
  }
  const seen = new Set<string>();
  let linked = 0;
  for (const [i, item] of data.entries()) {
    const parsed = manifestoEntrySchema.safeParse(item);
    const label = `[${i}]`;
    if (!parsed.success) {
      const issues = parsed.error.issues.map((e) => `${e.path.join('.')}: ${e.message}`);
      errors.push(`${label} schema: ${issues.join('; ')}`);
      continue;
    }
    const { promise, link } = parsed.data;
    const where = `${label} ${promise.id}`;
    if (promise.source.id !== ctx.sourceId) {
      errors.push(`${where}: source.id is "${promise.source.id}", expected "${ctx.sourceId}"`);
    }
    if (ctx.prefix && !promise.id.startsWith(`${ctx.prefix}-`)) {
      errors.push(`${where}: id must start with "${ctx.prefix}-"`);
    }
    if (seen.has(promise.id)) errors.push(`${where}: duplicate id in candidate file`);
    seen.add(promise.id);
    if (ctx.existingIds.has(promise.id)) {
      errors.push(`${where}: id collides with an existing promise file`);
    }

    const { page, quote } = promise.source;
    if (quote !== undefined && /\u00AD|\s{2,}/.test(quote)) {
      errors.push(
        `${where}: quote contains a soft hyphen or repeated whitespace (PDF artifact); clean it`,
      );
    }
    if (ctx.pages) {
      if (page === undefined || quote === undefined) {
        errors.push(`${where}: source.page and source.quote are required for the quote check`);
      } else if (page > ctx.pages.length) {
        errors.push(`${where}: page ${page} is beyond the ${ctx.pages.length} pages of text`);
      } else {
        const kind = quoteMatchKind(ctx.pages[page - 1], quote);
        if (kind === 'none') {
          errors.push(`${where}: quote is not a verbatim substring of page ${page}: "${quote}"`);
        } else if (kind === 'loose') {
          warnings.push(`${where}: quote only matches page ${page} ignoring spaces and hyphens`);
        } else {
          const cut = midWordCut(ctx.pages[page - 1], quote);
          if (cut) {
            const what = cut === 'both' ? 'starts and ends' : cut === 'start' ? 'starts' : 'ends';
            warnings.push(`${where}: quote ${what} mid-word on page ${page}`);
          }
        }
      }
    }

    if (link) {
      linked++;
      for (const id of link.promises) {
        if (!ctx.tidoIds.has(id)) errors.push(`${where}: linked Tidö promise "${id}" not found`);
      }
      if (new Set(link.promises).size !== link.promises.length) {
        errors.push(`${where}: link.promises contains duplicates`);
      }
      if (link.outcome === 'not_addressed' && link.promises.length > 0) {
        errors.push(`${where}: outcome not_addressed must have an empty promises list`);
      }
      if (link.outcome !== 'not_addressed' && link.promises.length === 0) {
        errors.push(`${where}: outcome "${link.outcome}" needs at least one linked promise`);
      }
    }
  }
  if (!ctx.pages) warnings.push('quote check skipped (no --pdf or --pages-text)');
  return { errors, warnings, count: data.length, linked };
}
