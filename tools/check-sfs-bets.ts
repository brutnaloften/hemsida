/**
 * List laws whose deciding betänkande treats none of the propositions the SFS register cites
 * (hemsida-deee), so a wrong Förarbeten citation can be corrected in tools/sfs-prop-corrections.json.
 *   node --experimental-strip-types tools/check-sfs-bets.ts [--term 2022-2026] [--no-corrections]
 *     [--sfs-store <file>] [--riksdag-store <file>] [--text-dir <dir>]
 * Offline and read-only: reads tools/out/sfs-store/<term>.json, the Riksdag store and the
 * betänkanden's cached text in tools/out/riksdag-text. Laws whose betänkanden are not in the store
 * or not cached are skipped. Prints warnings and exits 0; ingest-sfs prints the same list after a run.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadJson } from './lib/json.ts';
import { defaultStorePath, loadStore } from './lib/riksdag-ingest.ts';
import {
  betIdsByDesignation,
  lawsWithUntreatedProps,
  renderUntreatedProps,
} from './lib/sfs-bet-check.ts';
import { sfsPropCorrectionsSchema, sfsStoreSchema } from './lib/sfs-register.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: {
    term: { type: 'string', default: '2022-2026' },
    'no-corrections': { type: 'boolean', default: false },
    'sfs-store': { type: 'string' },
    'riksdag-store': { type: 'string' },
    'text-dir': { type: 'string', default: resolve(root, 'tools/out/riksdag-text') },
  },
});
const term = values.term!;
const sfsPath = resolve(
  values['sfs-store'] ?? resolve(root, 'tools/out/sfs-store', `${term}.json`),
);
if (!existsSync(sfsPath))
  throw new Error(`no SFS store at ${sfsPath}; run tools/ingest-sfs.ts first`);
const sfs = sfsStoreSchema.parse(loadJson(sfsPath));
const store = loadStore(
  values['riksdag-store'] ? resolve(values['riksdag-store']) : defaultStorePath(root, term),
  term,
);
const correctionsFile = resolve(root, 'tools/sfs-prop-corrections.json');
const corrections =
  values['no-corrections'] || !existsSync(correctionsFile)
    ? {}
    : sfsPropCorrectionsSchema.parse(loadJson(correctionsFile));
const textDir = resolve(values['text-dir']!);
const mismatches = lawsWithUntreatedProps(
  sfs.laws,
  betIdsByDesignation(Object.values(store.documents)),
  (id) => {
    const f = resolve(textDir, `${id}.xml`);
    return existsSync(f) ? readFileSync(f, 'utf-8') : undefined;
  },
  corrections,
);
console.log(
  `${mismatches.length} laws whose betänkande treats none of the cited propositions` +
    (mismatches.length ? ' (check Förarbeten; correct in tools/sfs-prop-corrections.json):' : ''),
);
for (const line of renderUntreatedProps(mismatches)) console.log(line);
