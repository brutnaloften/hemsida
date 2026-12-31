/**
 * What makes the cross-year matching incremental (hemsida-gx7d.6): a committed record of which
 * manifesto promises have been matched, with a hash of the text they were matched on, so that a run
 * (in CI too, where the tools/out caches start empty) asks a model only about new and changed ones.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Block, ManifestoPromise } from './candidates.ts';

export const RECORD_FILE = 'tools/promise-match-record.json';

/** A manifesto promise with the verbatim words the second check reads. */
export type LoadedPromise = ManifestoPromise & { quote: string };

/** Election year of a manifesto source id, or undefined for another source. */
export const manifestoYear = (sourceId: string): number | undefined => {
  const year = /^valmanifest-(\d{4})-/.exec(sourceId)?.[1];
  return year ? Number(year) : undefined;
};

/** Hash of everything either model step reads of a promise. Verdicts and evidence are not part of it. */
export function matchHash(p: {
  party: string;
  year: number;
  area: string;
  title: string;
  description: string;
  keywords: readonly string[];
  quote: string;
}): string {
  return createHash('sha256')
    .update(JSON.stringify([p.party, p.year, p.area, p.title, p.description, p.keywords, p.quote]))
    .digest('hex')
    .slice(0, 16);
}

/** Every manifesto promise under `root`, and the verdicts of the agreement promises. */
export function loadPromises(root: string): {
  promises: Map<string, LoadedPromise>;
  agreementVerdicts: Map<string, string>;
} {
  const promises = new Map<string, LoadedPromise>();
  const agreementVerdicts = new Map<string, string>();
  const dataDir = resolve(root, 'src/data');
  for (const term of readdirSync(dataDir).filter((t) => /^\d{4}-\d{4}$/.test(t))) {
    const dir = resolve(dataDir, term, 'promises');
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .sort()) {
      const p = JSON.parse(readFileSync(resolve(dir, f), 'utf8'));
      const year = manifestoYear(p.source.id);
      if (!year) {
        agreementVerdicts.set(p.id, p.verdict.value);
        continue;
      }
      promises.set(p.id, {
        id: p.id,
        term,
        year,
        party: p.parties[0],
        area: p.area,
        type: p.type,
        title: p.title,
        description: p.description,
        keywords: p.keywords ?? [],
        quote: p.source.quote ?? '',
        verdict: p.verdict.value,
        negative: p.negative === true,
        agreementPromises: (p.evidence ?? []).flatMap((e: { kind: string; promises?: string[] }) =>
          e.kind === 'agreement' ? (e.promises ?? []) : [],
        ),
      });
    }
  }
  return { promises, agreementVerdicts };
}

export type MatchRecord = Record<string, string>;

/** Ids never matched, or changed since they were; sorted. */
export function pendingIds(
  promises: ReadonlyMap<string, LoadedPromise>,
  record: MatchRecord,
): string[] {
  return [...promises.values()]
    .filter((p) => record[p.id] !== matchHash(p))
    .map((p) => p.id)
    .sort();
}

export function buildRecord(promises: ReadonlyMap<string, LoadedPromise>): MatchRecord {
  return Object.fromEntries(
    [...promises.values()].sort((a, b) => (a.id < b.id ? -1 : 1)).map((p) => [p.id, matchHash(p)]),
  );
}

/**
 * The part of the blocks that involves a pending promise: a pending later one against every earlier
 * one it would be shown, and an already matched later one against the pending earlier ones only.
 */
export function restrictBlocks(blocks: Block[], pending: ReadonlySet<string>): Block[] {
  return blocks.flatMap((b) => {
    const fresh = b.later.filter((p) => pending.has(p.id));
    const old = b.later.filter((p) => !pending.has(p.id));
    const freshEarlier = b.earlier.filter((p) => pending.has(p.id));
    return [
      ...(fresh.length ? [{ ...b, later: fresh }] : []),
      ...(old.length && freshEarlier.length ? [{ ...b, later: old, earlier: freshEarlier }] : []),
    ];
  });
}

/** Earlier answers that still stand: neither side is gone or pending. */
export function keptPairs<T extends { earlier: string; later: string }>(
  pairs: readonly T[],
  promises: ReadonlyMap<string, unknown>,
  pending: ReadonlySet<string>,
): T[] {
  return pairs.filter((p) =>
    [p.earlier, p.later].every((id) => promises.has(id) && !pending.has(id)),
  );
}
