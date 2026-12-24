/**
 * Directive-to-inquiry-promise pass (hemsida-koba): propose every kommittédirektiv of a term to the
 * inquiry promises that are not fulfilled, by keyword, for the link judge.
 *   node --experimental-strip-types tools/dir-candidates.ts [--term 2022-2026] [--per 6]
 *     [--min-hits 1] [--max-share 0.05] [--label dir-pass] [--ids a,b] [--dry-run]
 *     [--screen <link run> --label dir-pass-screened]
 * Reads the term's store (`tools/out/riksdag-store/<term>.json`) and each directive's cached text
 * (`tools/out/riksdag-text/<dok_id>.xml`, from fetch-riksdag-text). For each inquiry promise whose
 * verdict is open (OPEN_INQUIRY_VERDICTS) the best `--per` directives by rare-keyword hits get
 * `found_by` `<label>` in `src/data/<term>/riksdag-candidates/<id>.json` (added when new). Directives
 * already in the promise's evidence or on rejected-candidates.json are skipped. It also prints a
 * recall check: how many of the directives already in the evidence of the term's inquiry promises
 * the same ranking would have proposed. Then judge with a link config whose pairs have
 * `found_by: "<label>"` and write with `apply-links --incremental --reopen-expired`
 * (docs/riksdag-linking.md, "Directive pass for inquiry promises").
 * --screen <run>: two-step screening. A cheap model (Haiku) first judges the `dir-pass` pairs in a
 * link run; this second call keeps only the pairs that run did not judge no_match (a failed request is kept) and marks them
 * with a separate --label, which the full (Sonnet) link run then selects with `found_by`.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { loadJson, writeJson } from './lib/json.ts';
import { candidateFileSchema, termWindow, type CandidateFile } from './lib/riksdag-candidates.ts';
import { defaultStorePath, storeSchema } from './lib/riksdag-ingest.ts';
import {
  dirCandidates,
  directiveText,
  markDirCandidates,
  OPEN_INQUIRY_VERDICTS,
  type DirDoc,
  type DirPromise,
} from './lib/dir-candidates.ts';
import { rejectedCandidatesFileSchema } from '../src/schema/rejected.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: {
    term: { type: 'string', default: '2022-2026' },
    per: { type: 'string', default: '6' },
    'min-hits': { type: 'string', default: '1' },
    'max-share': { type: 'string', default: '0.05' },
    label: { type: 'string', default: 'dir-pass' },
    ids: { type: 'string' },
    screen: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
  },
});
const term = values.term!;
const per = Number(values.per);
const minHits = Number(values['min-hits']);
const maxShare = Number(values['max-share']);
if (!Number.isInteger(per) || per < 1) throw new Error('--per must be a positive integer');
if (!Number.isInteger(minHits) || minHits < 1) throw new Error('--min-hits must be >= 1');
if (!(maxShare > 0 && maxShare <= 1)) throw new Error('--max-share must be in (0, 1]');
const label = values.label!;
const only = new Set(values.ids?.split(',').filter(Boolean) ?? []);

const promiseShape = z.object({
  type: z.string().optional(),
  keywords: z.array(z.string()).optional(),
  verdict: z.object({ value: z.string() }),
  evidence: z.array(z.object({ kind: z.string(), dok_id: z.string().optional() })).default([]),
});
const promiseDir = resolve(root, 'src/data', term, 'promises');
const candDir = resolve(root, 'src/data', term, 'riksdag-candidates');
const textDir = resolve(root, 'tools/out/riksdag-text');

const store = storeSchema.parse(JSON.parse(readFileSync(defaultStorePath(root, term), 'utf8')));
// The store holds some directives twice under different dok_ids (e.g. ZZB15 and H9B15 are both
// Dir. 2021:5): keep one per designation, preferring the non-ZZ id, and treat the twins as one.
const designation = (d: { rm: string; beteckning: string }) => `${d.rm}:${d.beteckning}`;
const byDesignation = new Map<string, string[]>();
const storeDirs = Object.values(store.documents)
  .filter((d) => d.doktyp === 'dir' && d.datum)
  .sort(
    (a, b) =>
      Number(a.dok_id.startsWith('ZZ')) - Number(b.dok_id.startsWith('ZZ')) ||
      a.dok_id.localeCompare(b.dok_id),
  )
  .filter((d) => {
    const twins = byDesignation.get(designation(d));
    if (twins) {
      twins.push(d.dok_id);
      return false;
    }
    byDesignation.set(designation(d), [d.dok_id]);
    return true;
  });
const twinsOf = new Map<string, string[]>();
for (const ids of byDesignation.values()) for (const id of ids) twinsOf.set(id, ids);
const dirs: DirDoc[] = [];
const missing: string[] = [];
for (const d of storeDirs) {
  const file = resolve(textDir, `${d.dok_id}.xml`);
  if (!existsSync(file)) {
    missing.push(d.dok_id);
    continue;
  }
  dirs.push({
    dok_id: d.dok_id,
    titel: d.titel,
    datum: d.datum,
    text: directiveText(readFileSync(file, 'utf8')),
  });
}
console.log(
  `${term}: ${dirs.length} directives with text` +
    (missing.length
      ? `, ${missing.length} without (fetch-riksdag-text): ${missing.join(' ')}`
      : ''),
);

const rejectedFile = resolve(root, 'src/data', term, 'rejected-candidates.json');
const rejected = existsSync(rejectedFile)
  ? rejectedCandidatesFileSchema.parse(loadJson(rejectedFile))
  : [];

const open: DirPromise[] = [];
const all: DirPromise[] = [];
const evidenceDirs = new Map<string, Set<string>>();
const skip = new Set<string>();
const skipPair = (promiseId: string, dokId: string) => {
  for (const id of twinsOf.get(dokId) ?? [dokId]) skip.add(`${promiseId}::${id}`);
};
for (const r of rejected) skipPair(r.promise_id, r.dok_id);
const files = new Map<string, CandidateFile | null>();
for (const name of readdirSync(promiseDir).sort()) {
  if (!name.endsWith('.json')) continue;
  const id = name.slice(0, -'.json'.length);
  const p = promiseShape.parse(loadJson(resolve(promiseDir, name)));
  if (p.type !== 'inquiry') continue;
  const candFile = resolve(candDir, name);
  const existing = existsSync(candFile) ? candidateFileSchema.parse(loadJson(candFile)) : null;
  files.set(id, existing);
  const dp: DirPromise = {
    id,
    keywords: p.keywords ?? [],
    from: existing?.window.from ?? termWindow(term).from,
  };
  all.push(dp);
  const ev = new Set(p.evidence.filter((e) => e.kind === 'dir' && e.dok_id).map((e) => e.dok_id!));
  evidenceDirs.set(id, ev);
  for (const d of ev) skipPair(id, d);
  if (OPEN_INQUIRY_VERDICTS.has(p.verdict.value) && (only.size === 0 || only.has(id)))
    open.push(dp);
}

// Recall check: the directives already linked to inquiry promises, ranked without a skip list.
const withEvidence = all.filter((p) => (evidenceDirs.get(p.id)?.size ?? 0) > 0);
const recallHits = dirCandidates(withEvidence, dirs, { per, minHits, maxShare });
let linked = 0;
let found = 0;
for (const p of withEvidence) {
  const ev = evidenceDirs.get(p.id)!;
  linked += ev.size;
  found += [...ev].filter((d) =>
    recallHits.some((h) => h.promise_id === p.id && (twinsOf.get(d) ?? [d]).includes(h.dok_id)),
  ).length;
}
console.log(
  `recall check: ${found} of ${linked} linked directives (${withEvidence.length} promises) in the top ${per}`,
);

let hits = dirCandidates(open, dirs, { skip, per, minHits, maxShare });
if (values.screen) {
  if (label === 'dir-pass')
    throw new Error('--screen needs its own --label, e.g. dir-pass-screened');
  const run = z
    .object({
      complete: z.boolean(),
      results: z.array(
        z.object({
          promise_id: z.string(),
          document_id: z.string(),
          judgement: z.object({ label: z.string() }).nullable().optional(),
        }),
      ),
    })
    .parse(loadJson(resolve(root, 'tools/out/link-runs', values.screen, 'results.json')));
  if (!run.complete) throw new Error(`screen run ${values.screen} is not complete`);
  const judged = new Map(run.results.map((r) => [`${r.promise_id}::${r.document_id}`, r]));
  const unjudged = hits.filter((h) => !judged.has(`${h.promise_id}::${h.dok_id}`));
  if (unjudged.length > 0)
    throw new Error(`${unjudged.length} pairs have no judgement in screen run ${values.screen}`);
  hits = hits.filter((h) => {
    const j = judged.get(`${h.promise_id}::${h.dok_id}`)!.judgement;
    return j == null || j.label !== 'no_match';
  });
}
const storeById = new Map(storeDirs.map((d) => [d.dok_id, d]));
let pairs = 0;
let touched = 0;
for (const p of open) {
  const mine = hits.filter((h) => h.promise_id === p.id);
  console.log(`${p.id}: ${mine.length}`);
  for (const h of mine) {
    const d = storeById.get(h.dok_id)!;
    console.log(
      `  ${d.dok_id} Dir. ${d.rm}:${d.beteckning} ${d.datum} ${d.titel.slice(0, 80)} [${h.hits.join(', ')}]`,
    );
  }
  pairs += mine.length;
  if (values['dry-run'] || mine.length === 0) continue;
  const base: CandidateFile = files.get(p.id) ?? {
    promise_id: p.id,
    searched_at: new Date().toISOString().slice(0, 10),
    window: { ...termWindow(term), from: p.from },
    queries: [],
    candidates: [],
  };
  const next = markDirCandidates(
    base,
    mine.map((h) => storeById.get(h.dok_id)!),
    label,
  );
  if (next === base && files.get(p.id)) continue;
  writeJson(resolve(candDir, `${p.id}.json`), next);
  touched++;
}
console.log(
  `${open.length} open inquiry promises, ${pairs} pairs` +
    (values['dry-run'] ? ' (dry run, nothing written)' : `, ${touched} candidate files written`),
);
