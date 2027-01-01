/**
 * Council meetings of regions and kommuner into `src/data/<term>/local/` (docs/local-ingest.md,
 * "Ingest"). No model; never deletes a file.
 *
 *   node --experimental-strip-types tools/ingest-local.ts (--place <level>/<slug>... | --all)
 *     [--term T] [--scheduled] [--offline] [--recheck] [--allow-removal] [--dry-run]
 *     [--root <dir>] [--report <file.json>] [--python path]
 *
 * `--all` takes what a cron run would: the hand-checked places whose hosts are all `allowed`; any
 * other must be named. `--scheduled` (a cron run) takes only those, named or not. Reading the PDFs needs
 * python3 with pypdf (tools/requirements-pdf.txt). Exits 1 when a document could not be read or a
 * meeting was invalid; a stopped place or a failed request is only reported.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { writeJsonAtomic } from './lib/json.ts';
import { createFetchSession } from './lib/local/fetch.ts';
import { ingestPlace, termOfDate, type PlaceResult } from './lib/local/ingest.ts';
import { parseMinutesPdf } from './lib/local/protocol/pdf.ts';
import {
  defaultSourcesDir,
  loadSourceConfigs,
  placeKey,
  selectPlaces,
} from './lib/local/source-config.ts';
import { termIdSchema } from './lib/schema.ts';

const { values: args } = parseArgs({
  options: {
    place: { type: 'string', multiple: true },
    all: { type: 'boolean', default: false },
    term: { type: 'string' },
    scheduled: { type: 'boolean', default: false },
    offline: { type: 'boolean', default: false },
    recheck: { type: 'boolean', default: false },
    'allow-removal': { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    root: { type: 'string', default: resolve(import.meta.dirname, '..') },
    report: { type: 'string' },
    python: { type: 'string', default: 'python3' },
  },
});

if (args.all === Boolean(args.place?.length)) {
  console.error('Give --place <level>/<slug> (repeatable) or --all.');
  process.exit(2);
}

const root = resolve(args.root);
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' });
const term = termIdSchema.parse(args.term ?? termOfDate(today));
const mode = args.scheduled ? 'scheduled' : 'manual';

const configs = loadSourceConfigs(defaultSourcesDir(root));
const { selected, skipped } = selectPlaces(configs, {
  // `--all` names no place, so it takes what a cron run would.
  mode: args.all ? 'scheduled' : mode,
  names: args.place,
});

const session = createFetchSession({
  mode,
  offline: args.offline,
  cacheDir: resolve(root, 'tools/out/local-cache'),
});

const scratch = mkdtempSync(join(tmpdir(), 'ingest-local-'));
/** With each place's run time. */
const places: (PlaceResult & { seconds: number })[] = [];
const errors: { place: string; error: string }[] = [];
try {
  for (const config of selected) {
    const started = Date.now();
    try {
      const result = await ingestPlace(config, {
        root,
        term,
        today,
        session,
        offline: args.offline,
        recheck: args.recheck,
        allowRemoval: args['allow-removal'],
        dryRun: args['dry-run'],
        parsePdf: (bytes, profile) => {
          const file = join(scratch, 'minutes.pdf');
          writeFileSync(file, bytes);
          return parseMinutesPdf(file, profile, args.python);
        },
      });
      places.push({ ...result, seconds: Math.round((Date.now() - started) / 1000) });
    } catch (err) {
      // One place's fault must not lose the others.
      errors.push({ place: placeKey(config), error: (err as Error).message });
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

/** Warnings that a person should act on, printed one by one. */
const NOTABLE = new Set([
  'documents_gone',
  'paragraph_lost_kept',
  'paragraph_removed',
  'paragraph_weaker_kept',
  'paragraph_weakened',
  'document_replaced',
  'meeting_withheld',
]);

for (const p of places) {
  if (p.skipped) {
    console.log(`${p.place}: skipped, ${p.skipped}`);
    continue;
  }
  console.log(
    `${p.place}: ${p.written.length} ${args['dry-run'] ? 'would be written' : 'written'}, ` +
      `${p.unchanged} unchanged, ${p.notRechecked} not rechecked, ${p.noMinutes.length} without ` +
      `minutes; ${p.counts.items} items, ${p.counts.votes} votes, ` +
      `${p.counts.decisionsNotRead} decisions without a read outcome; ${p.requests} requests, ` +
      `${(p.downloadedBytes / 1e6).toFixed(1)} MB; ${p.warnings.length} warnings`,
  );
  if (p.leftOut) console.log(`  LEFT OUT, nothing written: ${p.leftOut}`);
  if (p.stopped) console.log(`  STOPPED (${p.stopped.reason}): ${p.stopped.url}`);
  for (const f of p.failures) console.log(`  failed: ${f.detail}: ${f.url}`);
  for (const w of p.warnings.filter((w) => NOTABLE.has(w.code))) {
    const what = [w.code, w.paragraph && `§ ${w.paragraph}`, w.date].filter(Boolean).join(' ');
    console.log(`  ${what}: ${w.meeting}`);
  }
}
for (const s of skipped) console.log(`${s.place}: skipped, ${s.reason}`);
for (const e of errors) console.error(`${e.place}: ${e.error}`);

if (args.report) {
  const report = resolve(args.report);
  mkdirSync(dirname(report), { recursive: true });
  writeJsonAtomic(report, {
    term,
    mode,
    dryRun: args['dry-run'],
    offline: args.offline,
    places,
    skipped,
    errors,
  });
}

if (errors.length > 0 || places.some((p) => p.failures.some((f) => f.kind !== 'fetch'))) {
  process.exitCode = 1;
}
