/**
 * Write one facts file per motion that gets a page to src/data/<term>/motions/<id>.json
 * (docs/data-model.md, "Motions").
 *   node --experimental-strip-types tools/ingest-motions.ts [--term T[,T]] [--since D] [--dry-run]
 *     [--root <dir>] [--out-dir <dir>]
 * No model. Candidates come from the committed decision and promise files; `subtyp` from
 * dokumentlista and each selected motion from dokumentstatus, 1 request/s, cached without the full
 * text in <out-dir>/motions (<out-dir> defaults to <root>/tools/out). A file whose yrkanden all
 * have an answer is final and is not fetched again, so it needs no cache. `--since D` only takes on
 * motions answered by a decision on or after D (evidence motions are always considered).
 * `--dry-run` lists (to count the selection) but fetches no motion and writes no data file.
 * It never deletes a data file.
 *
 * Afterwards every motion file of the terms gets the points that handle its yrkanden, from the
 * decision files and the betänkandenas cached text in <out-dir>/riksdag-text (lib/motion-points.ts);
 * a yrkande whose text is not cached keeps what the file says. `--match-only` does just that step,
 * with no network.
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
import { decisionId, termOfRm } from './lib/decisions.ts';
import { loadJson, writeFileAtomic } from './lib/json.ts';
import { matchMotion, parseReportText, type Report } from './lib/motion-points.ts';
import {
  isPending,
  lostMotionContent,
  motionKind,
  parseMotion,
  selectCandidates,
  splitDesignation,
  type Candidate,
} from './lib/motions.ts';
import { createRiksdagClient } from './lib/riksdag.ts';
import { decisionSchema, motionSchema, promiseSchema, type Motion } from './lib/schema.ts';

/** The terms with decision files. */
const DEFAULT_TERMS = '2022-2026,2026-2030';

const { values } = parseArgs({
  options: {
    term: { type: 'string', default: DEFAULT_TERMS },
    since: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    'match-only': { type: 'boolean', default: false },
    root: { type: 'string', default: resolve(dirname(fileURLToPath(import.meta.url)), '..') },
    'out-dir': { type: 'string' },
  },
});
const root = resolve(values.root!);
const outDir = resolve(values['out-dir'] ?? resolve(root, 'tools/out'));
const cacheDir = resolve(outDir, 'motions');
const terms = new Set(values.term!.split(',').map((t) => t.trim()));
for (const t of terms) {
  if (!/^\d{4}-\d{4}$/.test(t)) throw new Error(`--term: "${t}" is not YYYY-YYYY`);
}
if (values.since && !/^\d{4}-\d{2}-\d{2}$/.test(values.since)) {
  throw new Error(`--since: "${values.since}" is not YYYY-MM-DD`);
}
const today = new Date().toISOString().slice(0, 10);

/** Parsed JSON files of `src/data/<term>/<name>` for every term in git. */
function dataFiles(name: string, only?: ReadonlySet<string>): unknown[] {
  const data = resolve(root, 'src/data');
  return readdirSync(data)
    .filter((t) => /^\d{4}-\d{4}$/.test(t) && (!only || only.has(t)))
    .flatMap((t) => {
      const dir = resolve(data, t, name);
      if (!existsSync(dir)) return [];
      return readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .sort()
        .map((f) => loadJson(resolve(dir, f)));
    });
}

// Every term's promises: an older term's promise can cite a motion of a later one.
const decisions = dataFiles('decisions').map((d) => decisionSchema.parse(d));
const { candidates, outsideTerms } = selectCandidates(
  decisions,
  dataFiles('promises').map((p) => promiseSchema.parse(p)),
  terms,
);

const motionPath = (c: Candidate) =>
  resolve(
    root,
    'src/data',
    termOfRm(c.rm),
    'motions',
    `${decisionId(...splitDesignation(c.designation)!)}.json`,
  );
const existingMotion = (c: Candidate): Motion | undefined =>
  existsSync(motionPath(c)) ? motionSchema.parse(loadJson(motionPath(c))) : undefined;
const cachePath = (dokId: string) => resolve(cacheDir, `${dokId}.json`);

const client = createRiksdagClient({ userAgent: 'riksdag-open-data-client' });

// --- which of the candidates are party or committee motions ------------------------------------

const inSince = (c: Candidate) =>
  !values.since || c.evidence || (c.decided !== null && c.decided >= values.since);
/** Candidates without a data file: their `subtyp` is unknown. */
const unknown = candidates.filter((c) => !existsSync(motionPath(c)) && inSince(c));

async function subtypes(rm: string, wanted: string[]): Promise<Record<string, string>> {
  const path = resolve(cacheDir, `list-${rm.replace('/', '-')}.json`);
  const cached = existsSync(path) ? (loadJson(path) as Record<string, string>) : {};
  if (wanted.every((id) => id in cached)) return cached;
  let n = 0;
  for await (const d of client.listAllDocuments({
    doktyp: 'mot',
    rm,
    sort: 'datum',
    sortorder: 'asc',
  })) {
    cached[d.dok_id] = d.subtyp;
    if (++n % 1000 === 0) console.log(`listing ${rm}: ${n}`);
  }
  mkdirSync(cacheDir, { recursive: true });
  writeFileAtomic(path, JSON.stringify(cached));
  return cached;
}

const listed = new Map<string, string>();
for (const rm of values['match-only'] ? [] : [...new Set(unknown.map((c) => c.rm))].sort()) {
  const wanted = unknown.filter((c) => c.rm === rm).map((c) => c.dok_id);
  for (const [id, subtyp] of Object.entries(await subtypes(rm, wanted))) listed.set(id, subtyp);
}
const selected = unknown.filter((c) => motionKind(listed.get(c.dok_id) ?? ''));
const notListed = unknown.filter((c) => !listed.has(c.dok_id));
/** Evidence motions that keep their link to riksdagen.se. */
const individual = unknown.filter(
  (c) => c.evidence && listed.has(c.dok_id) && !motionKind(listed.get(c.dok_id)!),
);
const withFile = candidates.filter((c) => existsSync(motionPath(c)));
const pending = withFile.filter((c) => isPending(existingMotion(c)!, today));
/** Rebuilt from the cache at no cost, so a parser change reaches every cached file. */
const cached = withFile.filter((c) => !pending.includes(c) && existsSync(cachePath(c.dok_id)));
const todo = [...selected, ...pending, ...cached];

if (!values['match-only']) {
  console.log(`candidates: ${candidates.length} (evidence or answered in a point with a vote)`);
  console.log(`selected: ${selected.length} new party or committee motions`);
  console.log(`already in git: ${withFile.length}, of which awaiting an answer: ${pending.length}`);
  console.log(`not a party or committee motion: ${unknown.length - selected.length}`);
  for (const c of individual) {
    console.log(`evidence motion without a page: ${c.designation} (${c.dok_id})`);
  }
  for (const m of outsideTerms) console.log(`outside the terms, no page: ${m}`);
  if (notListed.length > 0) {
    console.log(`not in dokumentlista: ${notListed.map((c) => c.designation).join(', ')}`);
  }
}

// --- fetch and write ----------------------------------------------------------------------------

/** The response without the motion's full text. */
async function fetchStatus(dokId: string): Promise<unknown> {
  const json = (await client.getDocumentStatusJson(dokId)) as {
    dokumentstatus?: { dokument?: { html?: unknown } };
  } | null;
  delete json?.dokumentstatus?.dokument?.html;
  mkdirSync(cacheDir, { recursive: true });
  writeFileAtomic(cachePath(dokId), JSON.stringify(json));
  return json;
}

function withPointsOf(motion: Motion, before: Motion | undefined): Motion {
  return {
    ...motion,
    yrkanden: motion.yrkanden.map((y) => {
      const points = before?.yrkanden.find(
        (o) => o.number === y.number && o.report === y.report,
      )?.points;
      return points ? { ...y, points } : y;
    }),
  };
}

/** Formatted by oxfmt itself, so that `fmt:check` accepts what is written. */
async function writeMotion(path: string, motion: Motion): Promise<void> {
  const out = await format(
    `${motion.id}.json`,
    JSON.stringify(motionSchema.parse(motion), null, 2) + '\n',
  );
  if (out.errors.length > 0) throw new Error(`oxfmt: ${out.errors[0]!.message}`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileAtomic(path, out.code);
}

const written: string[] = [];
const kept: string[] = [];
const errors: string[] = [];
let unchanged = 0;
if (!values['dry-run'] && !values['match-only']) {
  for (const [i, c] of todo.entries()) {
    if (i > 0 && i % 100 === 0) console.log(`${i}/${todo.length}`);
    try {
      const before = existingMotion(c);
      // A cached response with an answer still missing is stale.
      let motion = existsSync(cachePath(c.dok_id))
        ? parseMotion(loadJson(cachePath(c.dok_id)))
        : null;
      if (!motion || isPending(motion, today)) motion = parseMotion(await fetchStatus(c.dok_id));
      if (!motion) {
        errors.push(`${c.designation}: the document is not a party or committee motion`);
        continue;
      }
      if (before) {
        const lost = lostMotionContent(motion, before);
        if (lost.length > 0) {
          kept.push(`${before.term}/${before.id}: ${lost.join(', ')}`);
          continue;
        }
      }
      const path = motionPath(c);
      if (resolve(root, 'src/data', motion.term, 'motions', `${motion.id}.json`) !== path) {
        throw new Error(`the document is ${motion.rm}:${motion.number}`);
      }
      // The points are read again below; until then the file keeps the ones it has.
      motion = withPointsOf(motion, before);
      if (before && JSON.stringify(before) === JSON.stringify(motion)) {
        unchanged++;
        continue;
      }
      await writeMotion(path, motion);
      written.push(`${motion.term}/${motion.id}`);
    } catch (err) {
      errors.push(`${c.designation}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

// --- which points handle each yrkande -----------------------------------------------------------

const byReport = new Map(decisions.map((d) => [`${d.rm}:${d.beteckning}`, d]));
const texts = new Map<string, Report | undefined>();
const uncached = new Set<string>();

function report(designation: string): Report | null | undefined {
  const decision = byReport.get(designation);
  if (!decision) return null;
  if (!texts.has(designation)) {
    const path = resolve(outDir, 'riksdag-text', `${decision.dok_id}.xml`);
    const text = existsSync(path) ? parseReportText(readFileSync(path, 'utf8')) : undefined;
    // A copy cached before the decision lacks its points: the same as no copy.
    const punkter = new Set(text?.points.map((p) => p.punkt));
    const found =
      text && decision.points.every((p) => punkter.has(p.punkt)) ? { decision, text } : undefined;
    if (!found) uncached.add(designation);
    texts.set(designation, found);
  }
  return texts.get(designation);
}

let matched = 0;
let answered = 0;
let supported = 0;
let rematched = 0;
for (const term of terms) {
  const dir = resolve(root, 'src/data', term, 'motions');
  if (!existsSync(dir)) continue;
  for (const f of readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()) {
    const path = resolve(dir, f);
    const before = motionSchema.parse(loadJson(path));
    const after = matchMotion(before, report);
    for (const y of after.yrkanden) {
      if (y.chamber === null) continue;
      answered++;
      if (y.points) matched++;
      if (y.points?.some((p) => p.support)) supported++;
    }
    if (JSON.stringify(before) === JSON.stringify(after)) continue;
    rematched++;
    if (!values['dry-run']) await writeMotion(path, after);
  }
}
const share = answered > 0 ? ((100 * matched) / answered).toFixed(1) : '-';
console.log(
  `${rematched} motion files with new points${values['dry-run'] ? ' (not written)' : ''}`,
);
console.log(`yrkanden matched to a point: ${matched} of ${answered} answered (${share} %)`);
console.log(`of which with a vote about the yrkande: ${supported}`);
if (uncached.size > 0) {
  console.log(
    `betänkanden without a current cached text, points kept as they were: ${uncached.size}: ` +
      [...uncached].sort().join(' '),
  );
}

console.log(`${written.length} files written, ${unchanged} unchanged`);
for (const k of kept) console.log(`kept, the response has less: ${k}`);
for (const e of errors) console.error(`error: ${e}`);
const summaryFile = process.env['GITHUB_STEP_SUMMARY'];
if (summaryFile && kept.length + errors.length > 0) {
  appendFileSync(
    summaryFile,
    `### Motions kept or failed\n\n${[...kept, ...errors].map((i) => `- ${i}`).join('\n')}\n\n`,
  );
}
let files = 0;
let bytes = 0;
for (const term of readdirSync(resolve(root, 'src/data'))) {
  const dir = resolve(root, 'src/data', term, 'motions');
  if (!existsSync(dir)) continue;
  for (const f of readdirSync(dir)) {
    files++;
    bytes += statSync(resolve(dir, f)).size;
  }
}
console.log(`motion files: ${files}, ${(bytes / 1e6).toFixed(1)} MB`);
process.exitCode = errors.length > 0 ? 1 : 0;
