/**
 * Build-time data for the new-promise form on /skicka-in/: which parties and sources to offer.
 * The pipeline accepts a new promise only from a source of the current term
 * (docs/user-submissions.md, section 2), so the form offers exactly those. The rules mirror
 * `currentTermId` and `sourceTermId` in `tools/lib/submission/sources.ts`;
 * `submission-form-data.test.ts` checks them against that module.
 */
import { partyName } from '@/lib/promise-labels';

interface TermLike {
  id: string;
  roles: Record<string, string>;
  agreements: string[];
}

interface SourceLike {
  id: string;
  title: string;
  kind: string;
  date: string;
  parties?: string[];
}

function termStart(id: string): number {
  return Date.UTC(Number(id.slice(0, 4)), 8, 1);
}

function termEnd(id: string): number {
  return Date.UTC(Number(id.slice(5, 9)), 8, 1);
}

/** The term whose range (1 September of its first year to 1 September of its last) holds `now`,
 * else the latest one that started before it, else the earliest. */
export function currentTermId(termIds: readonly string[], now: Date): string | undefined {
  const t = now.getTime();
  const exact = termIds.find((id) => termStart(id) <= t && t < termEnd(id));
  if (exact) return exact;
  const byStart = [...termIds].sort((a, b) => termStart(a) - termStart(b));
  return byStart.filter((id) => termStart(id) <= t).at(-1) ?? byStart[0];
}

/** The term a source belongs to: an agreement by the term that lists it, anything else by the
 * year of its date (a manifesto's election year). */
export function sourceTermId(source: SourceLike, terms: readonly TermLike[]): string | undefined {
  if (source.kind === 'government_agreement') {
    return terms.find((t) => t.agreements.includes(source.id))?.id;
  }
  const year = source.date.slice(0, 4);
  return terms.find((t) => t.id.startsWith(`${year}-`))?.id;
}

export interface Option {
  value: string;
  label: string;
}

export interface PromiseFormData {
  term: string;
  parties: Option[];
  /** Each source with the parties it belongs to, so the form can put the party's own first. */
  sources: (Option & { parties: string[] })[];
}

export function promiseFormData(
  terms: readonly TermLike[],
  sources: readonly SourceLike[],
  now: Date,
): PromiseFormData | undefined {
  const term = currentTermId(
    terms.map((t) => t.id),
    now,
  );
  const record = terms.find((t) => t.id === term);
  if (!term || !record) return undefined;
  const parties = Object.keys(record.roles)
    .map((code) => ({ value: code, label: partyName(code) }))
    .sort((a, b) => a.label.localeCompare(b.label, 'sv'));
  const termSources = sources
    .filter((s) => sourceTermId(s, terms) === term)
    .map((s) => ({ value: s.id, label: s.title, parties: s.parties ?? [], kind: s.kind }))
    // Agreements first, then the manifestos in alphabetical order.
    .sort(
      (a, b) =>
        Number(b.kind === 'government_agreement') - Number(a.kind === 'government_agreement') ||
        a.label.localeCompare(b.label, 'sv'),
    )
    .map(({ kind: _kind, ...rest }) => rest);
  return { term, parties, sources: termSources };
}
