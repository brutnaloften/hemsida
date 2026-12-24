/**
 * Before the term-end sweep expires a legislative promise (hemsida-vju3): is there a law that may
 * deliver it and that no sfs-judge run has judged? Such a promise may have been delivered by a law
 * nobody has looked at. Three kinds of pair count:
 * - `linked`: a law of a proposition linked on the promise (the ordinary `judge-sfs` pairs);
 * - `outside`: a law outside the linked propositions that keyword-matches the promise
 *   (`judge-sfs --outside-laws all-outside`, or every law of the term with `lawScope: 'all'`);
 * - `related`: a law whose betänkande or proposition is evidence on the promise, or that is evidence
 *   on a sibling promise (`judge-sfs --related-laws`, `planRelatedLawPairs`; hemsida-sxt4.29).
 */
import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import type { StoreDocument } from './apply-links.ts';
import { loadJson } from './json.ts';
import { loadStore } from './riksdag-ingest.ts';
import type { PromiseRecord } from './schema.ts';
import {
  linkedDokIds,
  planOutsideLawPairs,
  planRelatedLawPairs,
  planSfsPairs,
  type SfsPair,
} from './sfs-judge.ts';
import { readLawTexts } from './sfs-law-text-files.ts';
import { lawsInScope, predatesTerm, termStartYear } from './sfs-law-text.ts';
import { sfsStoreSchema } from './sfs-register.ts';

export interface LawCheck {
  /** Set when the check could not run at all. */
  unavailable?: string;
  /** Laws in scope with no text file: they were not matched against any promise. */
  lawsWithoutText: string[];
  /** Candidate pairs no sfs-judge run has judged. */
  unjudged: {
    promise_id: string;
    sfs_key: string;
    title: string;
    via: 'linked' | 'outside' | 'related';
  }[];
}

/**
 * Pair ids judged by any run under `<outDir>/sfs-judge-runs`. A fake-judge run judged nothing, so
 * it does not count. A damaged results file throws.
 */
export function judgedPairIds(outDir: string): Set<string> {
  const dir = resolve(outDir, 'sfs-judge-runs');
  const out = new Set<string>();
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const results = resolve(dir, entry.name, 'results.json');
    if (!existsSync(results)) continue;
    const manifest = resolve(dir, entry.name, 'manifest.json');
    if (
      existsSync(manifest) &&
      z.looseObject({ judge_kind: z.string().optional() }).parse(loadJson(manifest)).judge_kind ===
        'fake'
    )
      continue;
    const file = z
      .looseObject({ results: z.array(z.looseObject({ id: z.string() })) })
      .parse(loadJson(results));
    for (const r of file.results) out.add(r.id);
  }
  return out;
}

export function checkOutsideLaws(opts: {
  term: string;
  outDir: string;
  /** Every promise of the term. */
  promises: readonly PromiseRecord[];
  /** Ids of the promises the sweep would expire. */
  expiring: ReadonlySet<string>;
  /**
   * Laws whose keyword candidates must be judged: `all-outside` (default) or `all`, after a
   * whole-corpus screen (`judge-sfs --outside-laws all`).
   */
  lawScope?: 'all-outside' | 'all';
}): LawCheck {
  const { term, outDir, promises, expiring } = opts;
  const lawScope = opts.lawScope ?? 'all-outside';
  const targets = promises.filter((p) => expiring.has(p.id) && p.type === 'legislative');
  const none: LawCheck = { lawsWithoutText: [], unjudged: [] };
  if (targets.length === 0) return none;
  const sfsPath = resolve(outDir, 'sfs-store', `${term}.json`);
  const storePath = resolve(outDir, 'riksdag-store', `${term}.json`);
  const missing = [sfsPath, storePath].filter((f) => !existsSync(f));
  if (missing.length > 0) return { ...none, unavailable: `missing ${missing.join(', ')}` };

  const sfs = sfsStoreSchema.parse(loadJson(sfsPath));
  const docs = Object.values(loadStore(storePath, term).documents) as StoreDocument[];
  const startYear = termStartYear(term);
  const keys = lawsInScope(sfs, docs, linkedDokIds(promises), lawScope, startYear);
  const laws = readLawTexts(resolve(outDir, 'sfs-text'), sfs, keys);
  const judged = judgedPairIds(outDir);
  const seen = new Set<string>();
  const unjudged: LawCheck['unjudged'] = [];
  const add = (pairs: readonly SfsPair[], via: LawCheck['unjudged'][number]['via']) => {
    for (const p of pairs) {
      if (judged.has(p.id) || seen.has(p.id)) continue;
      seen.add(p.id);
      unjudged.push({
        promise_id: p.promise_id,
        sfs_key: p.sfs_key,
        title: sfs.laws[p.sfs_key]!.title,
        via,
      });
    }
  };
  add(
    planSfsPairs(targets, sfs, docs).filter((p) => !predatesTerm(sfs.laws[p.sfs_key]!, startYear)),
    'linked',
  );
  add(planOutsideLawPairs(targets, sfs, docs, laws), 'outside');
  add(planRelatedLawPairs(targets, promises, sfs, docs, { startYear }), 'related');
  return { lawsWithoutText: keys.filter((k) => !laws.has(k)), unjudged };
}

/** True when `--apply` must not go ahead on its own. */
export function lawCheckBlocks(c: LawCheck): boolean {
  return c.unavailable !== undefined || c.lawsWithoutText.length > 0 || c.unjudged.length > 0;
}

/** Plain lines for the console and the markdown report. */
export function lawCheckLines(c: LawCheck): string[] {
  if (c.unavailable !== undefined) return [`outside-law check not run: ${c.unavailable}`];
  const promises = new Set(c.unjudged.map((u) => u.promise_id)).size;
  return [
    `unjudged law candidates: ${c.unjudged.length} pairs on ${promises} promises (${(['linked', 'outside', 'related'] as const).map((v) => `${v} ${c.unjudged.filter((u) => u.via === v).length}`).join(', ')})`,
    ...c.unjudged.map((u) => `- ${u.promise_id}: ${u.sfs_key} (${u.title}) [${u.via}]`),
    ...(c.lawsWithoutText.length > 0
      ? [
          `laws in scope without text (not checked; run tools/fetch-sfs-text.ts --scope <the check's law scope>): ${c.lawsWithoutText.length}: ${c.lawsWithoutText.slice(0, 20).join(', ')}${c.lawsWithoutText.length > 20 ? ', ...' : ''}`,
        ]
      : []),
  ];
}
