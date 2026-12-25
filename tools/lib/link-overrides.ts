/**
 * Hand-checked corrections that `apply-links.ts` applies before any verdict rule runs, so a rerun
 * reproduces them. The files are static data in git (tested in `link-overrides.test.ts`).
 *
 * - `tools/document-date-overrides.json`: the real date of a store document whose register date is
 *   wrong. data.riksdagen.se dates many SOUs to 1 January of the year after they were published
 *   (SOU 2021:47, handed over in June 2021, has `datum` 2022-01-01), which puts them in the wrong
 *   place on the timeline, in the reasoning and in the "newer inquiry than the law's bill" rule.
 *   Each entry names the source the date was read from.
 * - `tools/link-label-overrides.json`: a judgement for one (promise, document) pair, read by hand
 *   from the document text. It replaces the judge's pair for that document, or adds one when the
 *   judge never saw the pair (for example a betänkande that came in only as the decision on a linked
 *   proposition, but rejected the part of it the promise is about).
 * - `tools/relevance-overrides.json`, keyed `<promise_id>::<dok_id>`: a hand-set `relevance` and
 *   `note` for one Riksdag evidence entry (not `sfs`, which `tools/sfs-overrides.json` covers). It
 *   applies only to a document the run has a pair for (also a `--incremental` baseline pair and an
 *   inherited deciding betänkande); it never adds one, since a document no run judged keeps its
 *   committed entry anyway.
 */
import { z } from 'zod/v4';
import type { JudgedPair, StoreDocument } from './apply-links.ts';
import { isRiksdagEvidence, type Evidence } from './schema.ts';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const documentDateOverrideSchema = z.object({
  dok_id: z.string().min(1),
  /** The real date (YYYY-MM-DD). */
  date: isoDate,
  /** Where the date was read, e.g. the regeringen.se page of the SOU. */
  source: z.string().min(1),
});
export const documentDateOverridesSchema = z
  .array(documentDateOverrideSchema)
  .superRefine((rows, ctx) => {
    const seen = new Set<string>();
    rows.forEach((r, i) => {
      if (seen.has(r.dok_id))
        ctx.addIssue({ code: 'custom', path: [i], message: `duplicate ${r.dok_id}` });
      seen.add(r.dok_id);
    });
  });
export type DocumentDateOverride = z.infer<typeof documentDateOverrideSchema>;

/** The store documents with their overridden dates; documents without an override are returned unchanged. */
export function withDocumentDates<D extends Pick<StoreDocument, 'dok_id' | 'datum'>>(
  docs: ReadonlyMap<string, D>,
  overrides: readonly DocumentDateOverride[],
): Map<string, D> {
  const out = new Map(docs);
  for (const o of overrides) {
    const d = out.get(o.dok_id);
    if (d) out.set(o.dok_id, { ...d, datum: o.date });
  }
  return out;
}

export const linkLabelOverrideSchema = z.object({
  promise_id: z.string().min(1),
  dok_id: z.string().min(1),
  label: z.enum(['match', 'partial', 'contradicts', 'no_match']),
  stage: z.enum(['definitive', 'preparatory', 'background']),
  /** Why, read from the document text (English). */
  reason: z.string().min(1),
  date: isoDate,
});
export const linkLabelOverridesSchema = z.array(linkLabelOverrideSchema);
export type LinkLabelOverride = z.infer<typeof linkLabelOverrideSchema>;

export const relevanceOverridesSchema = z.record(
  z.string().regex(/^[^:]+::[^:]+$/),
  z.strictObject({
    relevance: z.enum(['full', 'partial', 'contradicts']),
    /** The Swedish note shown on the evidence entry, or null for none. */
    note: z.string().min(1).nullable(),
    /** Why (English). */
    reason: z.string().min(1),
  }),
);
export type RelevanceOverrides = z.infer<typeof relevanceOverridesSchema>;

/**
 * The pair as the hand-set relevance says: proposed, never `background`, carrying the note. The
 * judge's confidence is kept, so an override cannot by itself fulfil an inquiry promise.
 */
export function withRelevanceOverride(pair: JudgedPair, overrides: RelevanceOverrides): JudgedPair {
  const o = overrides[`${pair.promise_id}::${pair.document_id}`];
  if (!o) return pair;
  return {
    ...pair,
    label: o.relevance === 'full' ? 'match' : o.relevance,
    stage: pair.stage === 'background' ? 'preparatory' : pair.stage,
    proposed: true,
    handSet: { note: o.note },
  };
}

/**
 * Replace (or add) the pair for each overridden (promise, document), at high confidence and
 * proposed. Promises without an override keep their pairs untouched; an override for a promise with
 * no pairs at all creates its list.
 */
export function withLabelOverrides(
  pairsBy: ReadonlyMap<string, readonly JudgedPair[]>,
  overrides: readonly LinkLabelOverride[],
): Map<string, JudgedPair[]> {
  const out = new Map([...pairsBy].map(([k, v]) => [k, [...v]]));
  for (const o of overrides) {
    const pair: JudgedPair = {
      promise_id: o.promise_id,
      document_id: o.dok_id,
      label: o.label,
      stage: o.stage,
      confidence: 'high',
      proposed: o.label !== 'no_match',
      reason: o.reason,
    };
    const list = (out.get(o.promise_id) ?? []).filter((p) => p.document_id !== o.dok_id);
    out.set(o.promise_id, [...list, pair]);
  }
  return out;
}

/**
 * A promise's evidence with every Riksdag entry's date corrected from the overrides (and the Riksdag
 * entries re-sorted by date, as `applyLinks` orders them). Returns the same array when nothing
 * changes, so a caller can tell whether the date fix alone needs a write.
 */
export function withEvidenceDates(
  evidence: readonly Evidence[],
  overrides: readonly DocumentDateOverride[],
): readonly Evidence[] {
  const byId = new Map(overrides.map((o) => [o.dok_id, o.date]));
  if (
    !evidence.some(
      (e) => isRiksdagEvidence(e) && byId.has(e.dok_id) && byId.get(e.dok_id) !== e.date,
    )
  )
    return evidence;
  const other = evidence.filter((e) => !isRiksdagEvidence(e));
  const riksdag = evidence
    .filter(isRiksdagEvidence)
    .map((e) => (byId.has(e.dok_id) ? { ...e, date: byId.get(e.dok_id)! } : e))
    .sort((a, b) => a.date.localeCompare(b.date) || a.dok_id.localeCompare(b.dok_id));
  return [...other, ...riksdag];
}
