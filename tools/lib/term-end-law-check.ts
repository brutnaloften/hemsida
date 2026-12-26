/**
 * Before the term-end sweep expires a legislative promise (hemsida-vju3): is there a law that may
 * deliver it and that no sfs-judge run has judged? Such a promise may have been delivered by a law
 * nobody has looked at. Three kinds of pair count:
 * - `linked`: a law of a proposition linked on the promise (the ordinary `judge-sfs` pairs);
 * - `outside`: a law outside the linked propositions that keyword-matches the promise
 *   (`judge-sfs --outside-laws all-outside`, or every law of the term with `lawScope: 'all'`);
 * - `related`: a law whose betänkande or proposition is evidence on the promise, or that is evidence
 *   on a sibling promise (`judge-sfs --related-laws`, `planRelatedLawPairs`; hemsida-sxt4.29).
 * For a legislative promise to be expired, a judged pair counts too when its judgement is not `none` and the promise does not carry the law as
 * `sfs` evidence yet (`delivering`, hemsida-7lus): a law judged to deliver the promise that
 * `apply-links` has not consumed, so expiring it would hide a delivered promise.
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
  /**
   * Pairs of a promise to be expired whose judgement is `full`, `partial` or `weaker` but whose law
   * is not `sfs` evidence on it: run `apply-links` with the judging run first (hemsida-7lus).
   */
  delivering: { promise_id: string; sfs_key: string; title: string; label: string }[];
}

/** One judgement of a pair as it is used by the check. */
interface PairJudgement {
  label: string;
  /** Higher wins: a full-model run over a screen (a Haiku run), then the newer template version. */
  rank: number;
}

const rankOf = (model: string | undefined, templateVersion: string | undefined) =>
  (/haiku/i.test(model ?? '') ? 0 : 1000) +
  Number(/^v(\d+)$/.exec(templateVersion ?? '')?.[1] ?? 0);

/**
 * The deciding judgements of every pair judged by any run under `<outDir>/sfs-judge-runs`: per pair,
 * the labels of its highest-ranked results (`rankOf`; a recheck supersedes an older template, a
 * Sonnet run a Haiku screen). A fake-judge run judged nothing, so it does not count. A damaged
 * results file throws.
 */
export function judgedPairLabels(outDir: string): Map<string, string[]> {
  const dir = resolve(outDir, 'sfs-judge-runs');
  const best = new Map<string, PairJudgement[]>();
  if (!existsSync(dir)) return new Map();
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
      .looseObject({
        model: z.string().optional(),
        template_version: z.string().optional(),
        results: z.array(
          z.looseObject({
            id: z.string(),
            label: z.string().optional(),
            template_version: z.string().optional(),
          }),
        ),
      })
      .parse(loadJson(results));
    for (const r of file.results) {
      const j = {
        label: r.label ?? 'none',
        rank: rankOf(file.model, r.template_version ?? file.template_version),
      };
      const old = best.get(r.id);
      if (!old || j.rank > old[0]!.rank) best.set(r.id, [j]);
      else if (j.rank === old[0]!.rank) old.push(j);
    }
  }
  return new Map([...best].map(([id, js]) => [id, js.map((j) => j.label)]));
}

/** Pair ids judged by any run under `<outDir>/sfs-judge-runs` (`judgedPairLabels`). */
export function judgedPairIds(outDir: string): Set<string> {
  return new Set(judgedPairLabels(outDir).keys());
}

/**
 * Judged pairs of the promises in `expiring` that may deliver them: the deciding judgement (an
 * override in `tools/sfs-overrides.json` wins) is not `none`, and the promise does not carry the law
 * as `sfs` evidence. A law from before the term is never counted (`predatesTerm`).
 */
export function deliveringPairs(opts: {
  promises: readonly PromiseRecord[];
  expiring: ReadonlySet<string>;
  labels: ReadonlyMap<string, readonly string[]>;
  overrides?: Readonly<Record<string, { label: string }>>;
  laws: Readonly<Record<string, { sfs: string; title: string }>>;
  startYear: number;
}): LawCheck['delivering'] {
  const { promises, expiring, labels, laws, startYear } = opts;
  const overrides = opts.overrides ?? {};
  const out: LawCheck['delivering'] = [];
  const ids = new Set([...labels.keys(), ...Object.keys(overrides)]);
  const byId = new Map(promises.map((p) => [p.id, p]));
  for (const id of [...ids].sort()) {
    const [promiseId, sfsKey] = id.split('::') as [string, string | undefined];
    const p = byId.get(promiseId);
    if (!p || !sfsKey || !expiring.has(promiseId)) continue;
    const law = laws[sfsKey];
    if (law && predatesTerm(law, startYear)) continue;
    const label =
      overrides[id]?.label ?? (labels.get(id) ?? []).find((l) => l !== 'none') ?? 'none';
    if (label === 'none') continue;
    if (p.evidence.some((e) => e.kind === 'sfs' && e.dok_id === sfsKey)) continue;
    out.push({ promise_id: promiseId, sfs_key: sfsKey, title: law?.title ?? sfsKey, label });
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
  /** `tools/sfs-overrides.json`: a hand-set label wins over the judge's. */
  overrides?: Readonly<Record<string, { label: string }>>;
}): LawCheck {
  const { term, outDir, promises, expiring } = opts;
  const lawScope = opts.lawScope ?? 'all-outside';
  const targets = promises.filter((p) => expiring.has(p.id) && p.type === 'legislative');
  const none: LawCheck = { lawsWithoutText: [], unjudged: [], delivering: [] };
  if (targets.length === 0) return none;
  const sfsPath = resolve(outDir, 'sfs-store', `${term}.json`);
  const storePath = resolve(outDir, 'riksdag-store', `${term}.json`);
  const missing = [sfsPath, storePath].filter((f) => !existsSync(f));
  if (missing.length > 0) return { ...none, unavailable: `missing ${missing.join(', ')}` };

  const sfs = sfsStoreSchema.parse(loadJson(sfsPath));
  const startYear = termStartYear(term);
  const labels = judgedPairLabels(outDir);
  const delivering = deliveringPairs({
    promises,
    expiring: new Set(targets.map((p) => p.id)),
    labels,
    overrides: opts.overrides,
    laws: sfs.laws,
    startYear,
  });
  const docs = Object.values(loadStore(storePath, term).documents) as StoreDocument[];
  const keys = lawsInScope(sfs, docs, linkedDokIds(promises), lawScope, startYear);
  const laws = readLawTexts(resolve(outDir, 'sfs-text'), sfs, keys);
  const judged = new Set(labels.keys());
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
  return { lawsWithoutText: keys.filter((k) => !laws.has(k)), unjudged, delivering };
}

/** True when `--apply` must not go ahead on its own. */
export function lawCheckBlocks(c: LawCheck): boolean {
  return (
    c.unavailable !== undefined ||
    c.lawsWithoutText.length > 0 ||
    c.unjudged.length > 0 ||
    c.delivering.length > 0
  );
}

/** Plain lines for the console and the markdown report. */
export function lawCheckLines(c: LawCheck): string[] {
  if (c.unavailable !== undefined) return [`outside-law check not run: ${c.unavailable}`];
  const promises = new Set(c.unjudged.map((u) => u.promise_id)).size;
  return [
    `unjudged law candidates: ${c.unjudged.length} pairs on ${promises} promises (${(['linked', 'outside', 'related'] as const).map((v) => `${v} ${c.unjudged.filter((u) => u.via === v).length}`).join(', ')})`,
    ...c.unjudged.map((u) => `- ${u.promise_id}: ${u.sfs_key} (${u.title}) [${u.via}]`),
    ...(c.delivering.length > 0
      ? [
          `judged to deliver but not applied (run apply-links with the judging run first): ${c.delivering.length} pairs on ${new Set(c.delivering.map((d) => d.promise_id)).size} promises`,
          ...c.delivering.map((d) => `- ${d.promise_id}: ${d.sfs_key} (${d.title}) [${d.label}]`),
        ]
      : []),
    ...(c.lawsWithoutText.length > 0
      ? [
          `laws in scope without text (not checked; run tools/fetch-sfs-text.ts --scope <the check's law scope>): ${c.lawsWithoutText.length}: ${c.lawsWithoutText.slice(0, 20).join(', ')}${c.lawsWithoutText.length > 20 ? ', ...' : ''}`,
        ]
      : []),
  ];
}
