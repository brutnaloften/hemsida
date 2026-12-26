/**
 * Turn raw extracted candidates into schema-valid manifesto candidate entries and merge them
 * into the candidate file. See docs/manifesto-extraction.md. Run with:
 *   node --experimental-strip-types tools/add-manifesto-candidates.ts --source <id> \
 *     --input raw.json [--date YYYY-MM-DD] [--data-dir dir] [--term 2022-2026] [--pages 12-18]
 * `raw.json` is an array of objects shaped like rawManifestoCandidateSchema. Entries already in
 * the candidate file from the pages the input covers are replaced, as are those in --pages (the
 * page range of the re-run chunk, `N` or `N-M`). Makes no network or API calls.
 */

import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadJson, writeJson } from './lib/json.ts';
import { addRawCandidates, manifestoEntrySchema } from './lib/manifesto-extract.ts';
import { sourceSchema } from './lib/schema.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const { values } = parseArgs({
  options: {
    source: { type: 'string' },
    input: { type: 'string' },
    date: { type: 'string', default: new Date().toISOString().slice(0, 10) },
    term: { type: 'string', default: '2022-2026' },
    pages: { type: 'string' },
    'data-dir': { type: 'string', default: resolve(root, 'src/data') },
  },
});

function fail(msg: string): never {
  console.error(`Error: ${msg}`);
  process.exit(2);
}

function readJson(path: string): unknown {
  try {
    return loadJson(path);
  } catch (err) {
    fail(`cannot read ${path}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function pageRange(spec: string | undefined): number[] {
  if (spec === undefined) return [];
  const m = /^([1-9]\d{0,3})(?:-([1-9]\d{0,3}))?$/.exec(spec);
  const from = Number(m?.[1]);
  const to = Number(m?.[2] ?? m?.[1]);
  if (!m || to < from) fail(`--pages must be N or N-M, got "${spec}"`);
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

if (!values.source) fail('--source <source-id> is required');
if (!values.input) fail('--input <raw.json> is required');
const dataDir = resolve(values['data-dir']!);
const termDir = resolve(dataDir, values.term!);

const sourcePath = resolve(dataDir, 'sources', `${values.source}.json`);
if (!existsSync(sourcePath)) fail(`source file not found: ${sourcePath}`);
const parsedSource = sourceSchema.safeParse(readJson(sourcePath));
if (!parsedSource.success) {
  const issues = parsedSource.error.issues.map((e) => `${e.path.join('.')}: ${e.message}`);
  fail(`invalid source file ${sourcePath}: ${issues.join('; ')}`);
}
const source = parsedSource.data;

const rawList = readJson(resolve(values.input));
if (!Array.isArray(rawList)) fail('input must be a JSON array');

const candidatesPath = resolve(termDir, 'candidates', `${source.id}.json`);
const existingData = existsSync(candidatesPath) ? readJson(candidatesPath) : [];
const existing = manifestoEntrySchema.array().safeParse(existingData);
if (!existing.success) fail(`existing candidate file is invalid: ${candidatesPath}`);

const replacePages = pageRange(values.pages);
const promisesDir = resolve(termDir, 'promises');
const existingIds = new Set(
  existsSync(promisesDir)
    ? readdirSync(promisesDir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.replace(/\.json$/, ''))
    : [],
);

try {
  const merged = addRawCandidates(
    rawList,
    source,
    existingIds,
    existing.data,
    values.date!,
    values.term!,
    replacePages,
  );
  // A new term (or source) has no candidates/ directory yet. Created only after the merge
  // succeeded, so a rejected input leaves nothing behind.
  mkdirSync(dirname(candidatesPath), { recursive: true });
  writeJson(candidatesPath, merged);
  console.log(
    `${source.id}: wrote ${merged.length} candidates (${rawList.length} added or replaced)`,
  );
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}
