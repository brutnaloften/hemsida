/**
 * Report-only invariant checks over every promise of every term (hemsida-vr32), the committed
 * decision files (hemsida-5l60.7) and the local data (hemsida-iemu.10).
 *   node --experimental-strip-types tools/check-invariants.ts [--today YYYY-MM-DD] [--out report.md]
 *     [--json report.json] [--limit N] [--root <dir>] [--out-dir <tools/out>] [--write-judged-none]
 *
 * No model, no network, no data change. `missing-law` needs tools/out/sfs-store/<term>.json
 * (tools/ingest-sfs.ts) and also reads local sfs-judge runs when there are any, to leave out pairs
 * judged `none`. CI has no judge runs, so those `none` pairs are committed in
 * tools/invariant-judged-none.json; refresh it from local runs with `--write-judged-none`.
 * Findings never fail the run; unreadable data does.
 */
import { appendFileSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import {
  renderReport,
  runRules,
  type DecisionData,
  type InvariantInput,
  type LocalPlace,
  type MatchingData,
} from './lib/invariants.ts';
import { manifestoYear, RECORD_FILE } from './lib/match/record.ts';
import { withdrawnPropsSchema } from './lib/withdrawn-props.ts';
import { loadJson, writeJsonAtomic } from './lib/json.ts';
import {
  decisionSchema,
  localMeetingSchema,
  localMotionsSchema,
  motionSchema,
  PLACE_LEVELS,
  placeFileName,
  placeSchema,
  promiseSchema,
} from './lib/schema.ts';
import {
  applySfsPropCorrections,
  sfsPropCorrectionsSchema,
  sfsStoreSchema,
} from './lib/sfs-register.ts';
import { judgedPairLabels } from './lib/term-end-law-check.ts';

const { values } = parseArgs({
  options: {
    today: { type: 'string', default: new Date().toISOString().slice(0, 10) },
    root: { type: 'string', default: resolve(dirname(fileURLToPath(import.meta.url)), '..') },
    'out-dir': { type: 'string' },
    out: { type: 'string' },
    json: { type: 'string' },
    limit: { type: 'string' },
    'write-judged-none': { type: 'boolean', default: false },
  },
});
const root = resolve(values.root!);
const outDir = resolve(values['out-dir'] ?? resolve(root, 'tools/out'));
const today = values.today!;
if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error(`--today must be YYYY-MM-DD, got ${today}`);

/** An optional JSON file of the repo. */
function optional<T>(path: string, schema: z.ZodType<T>, fallback: T): T {
  const file = resolve(root, path);
  return existsSync(file) ? schema.parse(loadJson(file)) : fallback;
}

const corrections = optional('tools/sfs-prop-corrections.json', sfsPropCorrectionsSchema, {});
const overrides = optional(
  'tools/sfs-overrides.json',
  z.record(z.string(), z.looseObject({ label: z.string() })),
  {},
);
const exceptions = optional(
  'tools/invariant-exceptions.json',
  z.record(z.string(), z.string()),
  {},
);
const withdrawn = optional('tools/withdrawn-props.json', withdrawnPropsSchema, {});
const judged = judgedPairLabels(outDir);
const NONE_FILE = 'tools/invariant-judged-none.json';
const committedNone = optional(NONE_FILE, z.array(z.string()), []);
const localNone = [...judged].filter(([, l]) => l.every((x) => x === 'none')).map(([id]) => id);
// Writing the file starts from the findings without any judgement, so it only holds pairs in use.
const judgedNone = values['write-judged-none'] ? [] : [...committedNone, ...localNone];

const terms = readdirSync(resolve(root, 'src/data'), { withFileTypes: true })
  .filter((d) => d.isDirectory() && /^\d{4}-\d{4}$/.test(d.name))
  .map((d) => d.name)
  .sort();

const byTerm = new Map(
  terms.map((term) => {
    const dir = resolve(root, 'src/data', term, 'promises');
    const promises = readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .map((f) => promiseSchema.parse(loadJson(resolve(dir, f))));
    return [term, promises] as const;
  }),
);

/** A committed JSON file of the matching, written by its own tools. */
const committed = <T>(path: string, fallback: T): T => {
  const file = resolve(root, path);
  return existsSync(file) ? (loadJson(file) as T) : fallback;
};
const record = committed<MatchingData['record'] | undefined>(RECORD_FILE, undefined);
const matching: MatchingData | undefined = record && {
  record,
  pairs: committed<{ pairs: MatchingData['pairs'] }>('src/data/promise-threads.json', {
    pairs: [],
  }).pairs,
  checks: committed<{ checks: MatchingData['checks'] }>('tools/promised-before-checks.json', {
    checks: [],
  }).checks,
  exclusions: committed('tools/promised-before-exclusions.json', {}),
  promises: new Map(
    [...byTerm.values()]
      .flat()
      .filter((p) => manifestoYear(p.source.id))
      .map((p) => [p.id, p]),
  ),
};

const decisionFiles = terms.flatMap((term) => {
  const dir = resolve(root, 'src/data', term, 'decisions');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => decisionSchema.parse(loadJson(resolve(dir, f))));
});
const decisions: DecisionData | undefined =
  decisionFiles.length > 0
    ? { decisions: decisionFiles, promises: [...byTerm.values()].flat() }
    : undefined;

/** The term's motion files, or undefined when it has none. */
const motionsOf = (term: string) => {
  const dir = resolve(root, 'src/data', term, 'motions');
  if (!existsSync(dir)) return undefined;
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => motionSchema.parse(loadJson(resolve(dir, f))));
};

/** The places with local data in the term, or undefined when it has none. */
const localOf = (term: string): LocalPlace[] | undefined => {
  const places = PLACE_LEVELS.flatMap((level) => {
    const levelDir = resolve(root, 'src/data', term, 'local', level);
    if (!existsSync(levelDir)) return [];
    return readdirSync(levelDir)
      .sort()
      .map((slug): LocalPlace => {
        const name = `${placeFileName({ level, slug })}.json`;
        const place = placeSchema.parse(loadJson(resolve(root, 'src/data/places', name)));
        const meetingDir = resolve(levelDir, slug, 'meetings');
        const meetings = existsSync(meetingDir)
          ? readdirSync(meetingDir)
              .filter((f) => f.endsWith('.json'))
              .sort()
              .map((f) => localMeetingSchema.parse(loadJson(resolve(meetingDir, f))))
          : [];
        const motions = resolve(levelDir, slug, 'motions.json');
        return {
          place,
          meetings,
          ...(existsSync(motions) && { motions: localMotionsSchema.parse(loadJson(motions)) }),
        };
      });
  });
  return places.length > 0 ? places : undefined;
};

const inputs: InvariantInput[] = terms.map((term) => {
  const promises = byTerm.get(term)!;

  const ruledOut = new Set(
    optional(
      `src/data/${term}/rejected-candidates.json`,
      z.array(z.looseObject({ promise_id: z.string(), dok_id: z.string() })),
      [],
    ).map((r) => `${r.promise_id}::${r.dok_id}`),
  );
  for (const id of judgedNone) ruledOut.add(id);
  // A later local run that found delivery wins over the committed list.
  for (const [id, labels] of judged) if (labels.some((l) => l !== 'none')) ruledOut.delete(id);
  for (const [id, o] of Object.entries(overrides)) {
    // An override decides over the judge, both ways.
    if (o.label === 'none') ruledOut.add(id);
    else ruledOut.delete(id);
  }

  const sfsPath = resolve(outDir, 'sfs-store', `${term}.json`);
  const store = existsSync(sfsPath) ? sfsStoreSchema.parse(loadJson(sfsPath)) : undefined;
  return {
    term,
    today,
    promises,
    ruledOut,
    withdrawn,
    matching,
    decisions,
    motions: motionsOf(term),
    local: localOf(term),
    ...(store && {
      sfs: { laws: store.laws, byProp: applySfsPropCorrections(store, corrections) },
    }),
  };
});

if (values['write-judged-none']) {
  const known = new Set([...committedNone, ...localNone]);
  const inUse = runRules(inputs).rules.flatMap((r) => r.findings.flatMap((f) => f.pairs ?? []));
  const keep = [...new Set(inUse.filter((id) => known.has(id)))].sort();
  writeJsonAtomic(resolve(root, NONE_FILE), keep);
  for (const i of inputs) for (const id of keep) (i.ruledOut as Set<string>).add(id);
}

const report = runRules(inputs, exceptions);
const limit = values.limit ? Number(values.limit) : undefined;
const markdown = renderReport(report, limit);
if (values.json) writeJsonAtomic(resolve(values.json), report);
if (values.out) writeFileSync(resolve(values.out), markdown);
else console.log(markdown);
if (process.env['GITHUB_STEP_SUMMARY']) {
  appendFileSync(process.env['GITHUB_STEP_SUMMARY'], renderReport(report, limit ?? 100));
}
for (const r of report.rules) console.error(`${r.id}: ${r.findings.length}`);
