/**
 * Write one facts file per decided betänkande to src/data/<term>/decisions/<id>.json
 * (docs/data-model.md, "Decisions").
 *   node --experimental-strip-types tools/build-decisions.ts [--term T[,T]] [--check] [--dry-run]
 *     [--keep-published] [--root <dir>] [--out-dir <dir>]
 * Offline, no model. Reads every store in <out-dir>/riksdag-store, the cached XML in
 * <out-dir>/riksdag-text and the laws of every store in <out-dir>/sfs-store (<out-dir> defaults to
 * <root>/tools/out), plus <root>/tools/sfs-supplements.json. It never deletes a file, and it keeps a file's laws when an SFS store that
 * could hold them is missing. `--keep-published` (the CI pipeline) also never removes a law, and
 * keeps the rest of a file as it is when the cached document would give less (`lostContent`). Kept
 * files and changed outcomes also go to the GitHub job summary.
 * `--check` writes nothing and exits 1 when a file differs from what
 * the caches give; a betänkande the caches cannot read is reported, not counted as a difference.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { format } from 'oxfmt';
import {
  carryRegisterFacts,
  keepLaws,
  keepPublished,
  outcomeChange,
  parseDecision,
  sfsTermsFor,
  termOfRm,
} from './lib/decisions.ts';
import { loadJson, writeFileAtomic } from './lib/json.ts';
import { loadStore } from './lib/riksdag-ingest.ts';
import { decisionSchema, type Decision } from './lib/schema.ts';
import {
  addSupplementLaws,
  sfsStoreSchema,
  sfsSupplementsSchema,
  type SfsLaw,
} from './lib/sfs-register.ts';

/** 2018-2022 is added by its own bead (hemsida-5l60.22). */
const DEFAULT_TERMS = '2022-2026,2026-2030';

const { values } = parseArgs({
  options: {
    term: { type: 'string', default: DEFAULT_TERMS },
    check: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    'keep-published': { type: 'boolean', default: false },
    root: { type: 'string', default: resolve(dirname(fileURLToPath(import.meta.url)), '..') },
    'out-dir': { type: 'string' },
  },
});
const root = resolve(values.root!);
const outDir = resolve(values['out-dir'] ?? resolve(root, 'tools/out'));
const terms = new Set(values.term!.split(',').map((t) => t.trim()));
for (const t of terms) {
  if (!/^\d{4}-\d{4}$/.test(t)) throw new Error(`--term: "${t}" is not YYYY-YYYY`);
}
const readOnly = values.check! || values['dry-run']!;

/** `<dir>/<term>.json` files by term. */
function storeFiles(dir: string): Map<string, string> {
  if (!existsSync(dir)) return new Map();
  return new Map(
    readdirSync(dir)
      .filter((f) => /^\d{4}-\d{4}\.json$/.test(f))
      .sort()
      .map((f) => [f.slice(0, -5), resolve(dir, f)]),
  );
}

const riksdagStores = storeFiles(resolve(outDir, 'riksdag-store'));
if (riksdagStores.size === 0) {
  throw new Error(`no Riksdag store in ${resolve(outDir, 'riksdag-store')}`);
}
// Another term's store can hold the first documents of a term (2022-2026 has 2026/27 ones), so a
// run without the term's own store writes a few files and looks complete.
const missingRiksdag = [...terms].filter((t) => !riksdagStores.has(t));
const bets = new Map<string, string>(); // dok_id -> rm
for (const [term, path] of riksdagStores) {
  for (const d of Object.values(loadStore(path, term).documents)) {
    if (d.doktyp === 'bet') bets.set(d.dok_id, d.rm);
  }
}

const sfsStores = storeFiles(resolve(outDir, 'sfs-store'));
const laws = new Map<string, SfsLaw>();
for (const path of sfsStores.values()) {
  for (const law of Object.values(sfsStoreSchema.parse(loadJson(path)).laws)) {
    const have = laws.get(law.sfs);
    // The same law in two stores: cite every betänkande either of them names.
    laws.set(law.sfs, have ? { ...law, bets: [...new Set([...have.bets, ...law.bets])] } : law);
  }
}
// Laws no store can give: committee bills (no proposition) and laws the register lacks.
const supplementsFile = resolve(root, 'tools/sfs-supplements.json');
if (existsSync(supplementsFile)) {
  addSupplementLaws(laws, sfsSupplementsSchema.parse(loadJson(supplementsFile)));
}
const lawList = [...laws.values()];

const written: string[] = [];
const unchanged: string[] = [];
const undecided: string[] = [];
const noText: string[] = [];
const errors: string[] = [];
const keptAsIs: string[] = [];
const changedOutcomes: string[] = [];
const otherTerm = new Map<string, string[]>();
const missingSfs = new Set<string>();
const ids = new Map<string, string>(); // term/id -> dok_id

const decisionPath = (term: string, id: string) =>
  resolve(root, 'src/data', term, 'decisions', `${id}.json`);

function existingDecision(path: string): Decision | undefined {
  return existsSync(path) ? decisionSchema.parse(loadJson(path)) : undefined;
}

for (const [dokId, rm] of [...bets].sort(([a], [b]) => a.localeCompare(b))) {
  const term = termOfRm(rm);
  if (!terms.has(term)) {
    otherTerm.set(term, [...(otherTerm.get(term) ?? []), dokId]);
    continue;
  }
  const textPath = resolve(outDir, 'riksdag-text', `${dokId}.xml`);
  if (!existsSync(textPath)) {
    noText.push(dokId);
    continue;
  }
  try {
    let decision = parseDecision(readFileSync(textPath, 'utf8'), lawList);
    if (!decision) {
      undecided.push(dokId);
      continue;
    }
    const key = `${decision.term}/${decision.id}`;
    const other = ids.get(key);
    if (other) throw new Error(`${dokId}: same id ${key} as ${other}`);
    ids.set(key, dokId);
    const path = decisionPath(decision.term, decision.id);
    const missing = sfsTermsFor(decision.term).filter((t) => !sfsStores.has(t));
    for (const t of missing) missingSfs.add(t);
    const before = existingDecision(path);
    if (before && values['keep-published']) {
      const kept = keepPublished(decision, before);
      decision = kept.decision;
      if (kept.lost.length > 0) keptAsIs.push(`${key}: ${kept.lost.join(', ')}`);
      const changed = outcomeChange(decision, before);
      if (changed) changedOutcomes.push(`${key}: ${changed}`);
    } else if (before) {
      decision.laws =
        missing.length > 0
          ? keepLaws(decision.laws, before.laws)
          : carryRegisterFacts(decision.laws, before.laws);
    }
    // Formatted by oxfmt itself, so that `fmt:check` accepts what is written.
    const out = await format(`${decision.id}.json`, JSON.stringify(decision, null, 2) + '\n');
    if (out.errors.length > 0) throw new Error(`${dokId}: oxfmt: ${out.errors[0]!.message}`);
    if (existsSync(path) && readFileSync(path, 'utf8') === out.code) {
      unchanged.push(key);
      continue;
    }
    written.push(key);
    if (!readOnly) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileAtomic(path, out.code);
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }
}

/** Number and total bytes of the decision files of every term. */
function dataSize(): { files: number; bytes: number } {
  const data = resolve(root, 'src/data');
  let files = 0;
  let bytes = 0;
  for (const entry of existsSync(data) ? readdirSync(data) : []) {
    const dir = resolve(data, entry, 'decisions');
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) {
      files++;
      bytes += statSync(resolve(dir, f)).size;
    }
  }
  return { files, bytes };
}

const perTerm = (keys: string[]) =>
  [...terms].map((t) => `${t}: ${keys.filter((k) => k.startsWith(`${t}/`)).length}`).join(', ');
const verb = values.check ? 'differ' : values['dry-run'] ? 'would be written' : 'written';
console.log(`${written.length} files ${verb} (${perTerm(written)})`);
if (values.check) for (const key of written) console.log(`  ${key}`);
console.log(`${unchanged.length} unchanged (${perTerm(unchanged)})`);
for (const [term, list] of [...otherTerm].sort()) {
  console.log(
    `skipped, term ${term}: ${list.length}${list.length <= 20 ? ` (${list.join(', ')})` : ''}`,
  );
}
console.log(
  `undecided or not a betänkande: ${undecided.length}${undecided.length ? ` (${undecided.join(', ')})` : ''}`,
);
if (noText.length) console.log(`no cached text: ${noText.length} (${noText.join(', ')})`);
for (const t of missingRiksdag) {
  console.log(`no Riksdag store for ${t}: decisions found only in it are not built`);
}
for (const t of [...missingSfs].sort()) {
  console.log(`no SFS store for ${t}: laws already in the files are kept`);
}
for (const k of keptAsIs) console.log(`kept, the cached document has less: ${k}`);
for (const c of changedOutcomes) console.log(`outcome changed: ${c}`);
for (const e of errors) console.error(`error: ${e}`);
const summaryFile = process.env['GITHUB_STEP_SUMMARY'];
if (summaryFile) {
  const section = (title: string, items: string[]) =>
    items.length > 0 ? `### ${title}\n\n${items.map((i) => `- ${i}`).join('\n')}\n\n` : '';
  const text =
    section('Terms with decisions not built, no Riksdag store', missingRiksdag) +
    section('Decision files kept, the cached document has less', keptAsIs) +
    section('Decisions whose outcome changed', changedOutcomes);
  if (text) appendFileSync(summaryFile, text);
}
const size = dataSize();
console.log(`decision files: ${size.files}, ${(size.bytes / 1e6).toFixed(1)} MB`);
process.exitCode = errors.length > 0 || (values.check && written.length > 0) ? 1 : 0;
