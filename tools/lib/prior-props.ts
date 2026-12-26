/**
 * Propositions a term's promises link that are not in the term's Riksdag store (hemsida-nrj6). The
 * store only holds documents dated inside the term window, so a proposition from an earlier term
 * (e.g. a vilande constitutional amendment decided after the election) is missing from it, and its
 * laws were never ingested or judged. These stand-ins are built from the promise's own `prop`
 * evidence, so `ingest-sfs`, `fetch-riksdag-text` and `judge-sfs` reach them like any stored one.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import type { StoreDocument } from './apply-links.ts';

/** Only what `priorProps` reads; the tools that need a valid promise parse the files themselves. */
const linkingPromiseSchema = z.looseObject({
  evidence: z
    .array(
      z.looseObject({
        kind: z.string().optional(),
        dok_id: z.string().optional(),
        designation: z.string().optional(),
        title: z.string().optional(),
        date: z.string().optional(),
        url: z.string().optional(),
        relevance: z.string().optional(),
      }),
    )
    .default([]),
});
export type LinkingPromise = z.infer<typeof linkingPromiseSchema>;

export function loadTermPromises(root: string, term: string): LinkingPromise[] {
  const dir = resolve(root, 'src/data', term, 'promises');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => linkingPromiseSchema.parse(JSON.parse(readFileSync(resolve(dir, f), 'utf8'))));
}

/** Full/partial `prop` evidence missing from `stored`, one document per dok_id, sorted by it. */
export function priorProps(
  promises: readonly LinkingPromise[],
  stored: Readonly<Record<string, unknown>>,
): StoreDocument[] {
  const out = new Map<string, StoreDocument>();
  // A reference the store already holds is left to it: a stand-in would compete with the stored
  // document for the reference (`planSfsPairs` keeps the shortest dok_id as the bill's main one).
  const storedRefs = new Set(
    Object.values(stored).map(
      (d) => `${(d as StoreDocument).rm}:${(d as StoreDocument).beteckning}`,
    ),
  );
  for (const p of promises) {
    for (const e of p.evidence) {
      if (e.kind !== 'prop' || (e.relevance !== 'full' && e.relevance !== 'partial')) continue;
      if (!e.dok_id || Object.hasOwn(stored, e.dok_id)) continue;
      const ref = /^Prop\. (\d{4}\/\d{2}):(\S+)$/.exec(e.designation ?? '');
      if (!ref || storedRefs.has(`${ref[1]}:${ref[2]}`)) continue;
      out.set(e.dok_id, {
        dok_id: e.dok_id,
        doktyp: 'prop',
        rm: ref[1]!,
        beteckning: ref[2]!,
        titel: e.title ?? '',
        datum: e.date ?? '',
        url: e.url ?? '',
      });
    }
  }
  return [...out.values()].sort((a, b) => a.dok_id.localeCompare(b.dok_id));
}
