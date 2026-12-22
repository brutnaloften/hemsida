/**
 * View model for the method page: what each term's promises were collected from, and how
 * often each verdict value is in use. Pure functions, so they can be tested without Astro.
 * Nothing here names a term or an agreement; it all comes from the data passed in.
 */
import { PARTIES, VERDICTS, type PromiseRecord } from '@/schema/promise';
import { isAgreement } from '@/lib/timeline';
import type { SourceInfo } from '@/lib/start-page';

type Party = (typeof PARTIES)[number];
type VerdictValue = (typeof VERDICTS)[number];

export interface TermMethod {
  id: string;
  /** The term's agreements, from the term record. */
  agreements: SourceInfo[];
  /** Parties whose manifesto the term has promises from. */
  manifestoParties: Party[];
  /** Sources that are neither an agreement nor a manifesto, e.g. a speech. */
  otherSources: SourceInfo[];
  /** Parties whose manifesto promises have been compared with an agreement. */
  comparedParties: Party[];
  promiseCount: number;
}

export function termMethod(
  term: { id: string; agreements: readonly string[] },
  promises: readonly Pick<PromiseRecord, 'source' | 'evidence'>[],
  sources: readonly SourceInfo[],
): TermMethod {
  const byId = new Map(sources.map((s) => [s.id, s]));
  const get = (id: string): SourceInfo => {
    const source = byId.get(id);
    if (!source) throw new Error(`source ${id} not found`);
    return source;
  };
  const used = [...new Set(promises.map((p) => p.source.id))].map(get);
  const manifestos = used.filter((s) => s.kind === 'manifesto');
  const inOrder = (parties: Set<string>) => PARTIES.filter((p) => parties.has(p));
  const compared = promises.filter((p) => p.evidence.some(isAgreement));
  return {
    id: term.id,
    agreements: term.agreements.map(get),
    manifestoParties: inOrder(new Set(manifestos.flatMap((s) => s.parties))),
    otherSources: used.filter((s) => s.kind !== 'manifesto' && !term.agreements.includes(s.id)),
    comparedParties: inOrder(
      new Set(
        compared
          .map((p) => get(p.source.id))
          .flatMap((s) => (s.kind === 'manifesto' ? s.parties : [])),
      ),
    ),
    promiseCount: promises.length,
  };
}

/** Number of promises that currently have each verdict value. */
export function verdictUsage(
  promises: readonly { verdict: { value: VerdictValue } }[],
): Record<VerdictValue, number> {
  const usage = Object.fromEntries(VERDICTS.map((v) => [v, 0])) as Record<VerdictValue, number>;
  for (const p of promises) usage[p.verdict.value]++;
  return usage;
}

/** "A", "A och B", "A, B och C". */
export function joinSwedish(items: readonly string[]): string {
  return new Intl.ListFormat('sv', { type: 'conjunction' }).format(items);
}
