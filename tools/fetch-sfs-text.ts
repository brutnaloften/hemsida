/**
 * Fetch the law's own text from svenskforfattningssamling.se for the laws the link-driven SFS step
 * never reaches (hemsida-nha5): the laws of budget and ändringsbudget bills, and/or the laws of
 * propositions no promise links.
 *   node --experimental-strip-types tools/fetch-sfs-text.ts [--term 2022-2026]
 *     [--scope budget|unlinked|all-outside] [--python <path>] [--limit N] [--dry-run]
 *
 * Reads tools/out/sfs-store/<term>.json and the term's riksdag store, fetches each law's page and
 * PDF once (sequential, 1 request/s, raw files cached in tools/out/sfs-text/raw/), extracts the PDF
 * text with pypdf (`tools/extract-pdf-pages.py`; `--python` names an interpreter that has pypdf)
 * and writes tools/out/sfs-text/<sfs-key>.txt. A rerun only fetches what is missing. `--dry-run`
 * lists the laws in scope and how many are not cached yet. Then run `judge-sfs --outside-laws`
 * (docs/riksdag-linking.md, "Laws outside linked propositions").
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { promiseSchema, isRiksdagEvidence } from './lib/schema.ts';
import { extractPdfPages } from './lib/pdf-extract.ts';
import { defaultStorePath, loadStore } from './lib/riksdag-ingest.ts';
import { sfsStoreSchema } from './lib/sfs-register.ts';
import {
  lawsInScope,
  lawTextFromPages,
  sfsPdfUrl,
  termStartYear,
  type LawScope,
} from './lib/sfs-law-text.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const USER_AGENT =
  'brutna-loften-tools (+https://github.com/brutnaloften/hemsida; sequential, 1 request/s, cached)';
const MIN_INTERVAL_MS = 1000;

const { values } = parseArgs({
  options: {
    term: { type: 'string', default: '2022-2026' },
    scope: { type: 'string', default: 'budget' },
    python: { type: 'string', default: 'python3' },
    limit: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
  },
});
const term = values.term!;
const scope = values.scope as LawScope;
if (!['budget', 'unlinked', 'all-outside'].includes(scope)) {
  throw new Error('--scope must be budget, unlinked or all-outside');
}

const sfs = sfsStoreSchema.parse(
  JSON.parse(readFileSync(resolve(root, 'tools/out/sfs-store', `${term}.json`), 'utf8')),
);
const store = loadStore(defaultStorePath(root, term), term);
const promisesDir = resolve(root, 'src/data', term, 'promises');
const linked = new Set<string>();
for (const f of readdirSync(promisesDir).filter((x) => x.endsWith('.json'))) {
  const p = promiseSchema.parse(JSON.parse(readFileSync(resolve(promisesDir, f), 'utf8')));
  for (const e of p.evidence) if (isRiksdagEvidence(e)) linked.add(e.dok_id);
}
let keys = lawsInScope(sfs, Object.values(store.documents), linked, scope, termStartYear(term));
if (values.limit) keys = keys.slice(0, Number.parseInt(values.limit, 10));

const outDir = resolve(root, 'tools/out/sfs-text');
const rawDir = resolve(outDir, 'raw');
const missing = keys.filter((k) => !existsSync(resolve(outDir, `${k}.txt`)));
console.log(`${keys.length} laws in scope (${scope}), ${missing.length} without text yet`);
if (values['dry-run']) process.exit(0);
mkdirSync(rawDir, { recursive: true });

let lastStart = Number.NEGATIVE_INFINITY;
async function get(url: string): Promise<Buffer> {
  for (let attempt = 0; ; attempt++) {
    const wait = lastStart + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastStart = Date.now();
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(60_000),
    }).catch((e: unknown) => (attempt >= 3 ? Promise.reject(e) : undefined));
    if (res?.ok) return Buffer.from(await res.arrayBuffer());
    if (res && res.status < 500 && res.status !== 429) {
      throw new Error(`${url}: HTTP ${res.status}`);
    }
    if (attempt >= 3) throw new Error(`${url}: HTTP ${res?.status ?? 'network error'}`);
    await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
  }
}

let failed = 0;
for (const key of missing) {
  const law = sfs.laws[key]!;
  try {
    const htmlFile = resolve(rawDir, `${key}.html`);
    if (!existsSync(htmlFile)) writeFileSync(htmlFile, await get(law.url));
    const pdfUrl = sfsPdfUrl(readFileSync(htmlFile, 'utf8'), law.url);
    if (!pdfUrl) throw new Error(`no PDF link on ${law.url}`);
    const pdfFile = resolve(rawDir, `${key}.pdf`);
    if (!existsSync(pdfFile)) writeFileSync(pdfFile, await get(pdfUrl));
    const text = lawTextFromPages(extractPdfPages(pdfFile, values.python));
    writeFileSync(resolve(outDir, `${key}.txt`), text);
    console.log(`${key}: ${text.length} chars`);
  } catch (e) {
    failed++;
    console.warn(`${key}: ${(e as Error).message}`);
  }
}
console.log(`done: ${missing.length - failed} written, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
