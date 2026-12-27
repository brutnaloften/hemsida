/**
 * Term-end sweep (hemsida-0tp). Default is a DRY RUN: computes what the sweep would do and writes a
 * report, changing no promise file.
 *   node --experimental-strip-types tools/term-end-sweep.ts [--term 2022-2026] [--date YYYY-MM-DD]
 *     [--id-prefix tido-] [--law-scope all-outside|all]
 *     [--out-dir tools/out] [--root <repo>]
 *     [--apply [--base origin/main] [--allow-failure-wording] [--allow-unjudged-laws]]
 *
 * Outside-law check (hemsida-vju3, widened in hemsida-sxt4.29): a legislative promise that would
 * expire must have no unjudged law pair: ordinary (its linked propositions), related (`judge-sfs
 * --related-laws`: its own betänkanden/propositions and sibling promises) or a keyword candidate from
 * `judge-sfs --outside-laws all-outside`. It reads
 * sfs-store, riksdag-store, sfs-text and sfs-judge-runs under --out-dir. The dry run lists such
 * pairs; `--law-scope all` widens the keyword candidates to every law of the term (after a
 * whole-corpus screen with `judge-sfs --outside-laws all`). `--apply` refuses while there are any, or while the check cannot be completed (a missing
 * store, a law in scope without text), unless --allow-unjudged-laws (which never lets through a law
 * judged to deliver the promise, see below).
 *
 * --root overrides the repo root (promise files and the git base ref).
 * --id-prefix limits the whole run (report and --apply) to promises whose id starts with it.
 *
 * Report: tools/out/term-end-sweep-<term>.json and .md (per-promise list + grouped summary).
 * `--apply` (NOT run in the dry-run PR; the user reviews the report first) writes `expired` into the
 * promise files: verdict.history = the history on the base ref (default origin/main) + its previous
 * verdict object, assessedBy ai, reasoning untouched. It refuses while any swept promise has
 * failure-implying reasoning (rewrite those first) unless --allow-failure-wording. File key order
 * is kept; every file is validated before it is written. Rules: docs/data-model.md, "expired".
 * Term-end finalisation (hemsida-7lus) reads <out-dir>/sfs-store/<term>.json to tell an enacted
 * bill from one decided after the term, and <out-dir>/riksdag-text/<dok_id>.xml of the betänkanden on
 * a promise to tell which bills they decided and whether as vilande; without the SFS store no
 * `expire_not_delivered` is proposed, and a bill with no law whose betänkande XML is missing stays
 * open. The outside-law check also refuses a promise with a law judged to deliver it (full, partial
 * or weaker, `tools/sfs-overrides.json` applied) that is not `sfs` evidence on it yet: run
 * `apply-links` with the judging run first. `--apply` refuses on a term that has not ended by
 * --date (`termHasEnded`); the dry run says so in the report.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { termHasEnded, type SfsOverride } from './lib/apply-links.ts';
import { withdrawnPropsSchema } from './lib/withdrawn-props.ts';
import { hasVilandeDecision, isBetDecided, propsHandledBy } from './lib/decided-by.ts';
import { writeJsonAtomic } from './lib/json.ts';
import { promiseSchema } from './lib/schema.ts';
import { issuedDatesOfUndated } from './lib/sfs-law-text.ts';
import type { PromiseRecord } from './lib/schema.ts';
import { loadJson } from './lib/json.ts';
import {
  applySfsPropCorrections,
  sfsPropCorrectionsSchema,
  sfsStoreSchema,
} from './lib/sfs-register.ts';
import { checkOutsideLaws, lawCheckBlocks, lawCheckLines } from './lib/term-end-law-check.ts';
import {
  applyVerdict,
  buildReport,
  classify,
  isExpiring,
  propStatusFrom,
  type BetDecision,
  type SweepContext,
  inKeyOrder,
  renderMarkdown,
  resolveBaseVerdict,
  withIdPrefix,
} from './lib/term-end-sweep.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: {
    term: { type: 'string', default: '2022-2026' },
    'id-prefix': { type: 'string' },
    date: { type: 'string', default: new Date().toISOString().slice(0, 10) },
    root: { type: 'string', default: repoRoot },
    'out-dir': { type: 'string', default: resolve(repoRoot, 'tools/out') },
    apply: { type: 'boolean', default: false },
    base: { type: 'string', default: 'origin/main' },
    'allow-failure-wording': { type: 'boolean', default: false },
    'allow-unjudged-laws': { type: 'boolean', default: false },
    'law-scope': { type: 'string', default: 'all-outside' },
  },
});
const root = resolve(values.root!);
const term = values.term!;
const date = values.date!;
const baseRef = values.base!;
const dir = resolve(root, 'src/data', term, 'promises');
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .sort();
const loaded = files.map((f) => {
  const file = join(dir, f);
  const promise = promiseSchema.parse(JSON.parse(readFileSync(file, 'utf-8'))) as PromiseRecord;
  return { id: promise.id, file, promise };
});
const promises = withIdPrefix(loaded, values['id-prefix']);
const outDir = resolve(values['out-dir']!);
const lawScope = values['law-scope'];
if (lawScope !== 'all-outside' && lawScope !== 'all') {
  throw new Error('--law-scope must be all-outside or all');
}
/**
 * Term-end finalisation needs the SFS store to tell an enacted bill from one decided after the term
 * (hemsida-7lus). Without it, no `expire_not_delivered` is proposed and the run says so.
 */
function sweepContext(): SweepContext | undefined {
  const sfsPath = resolve(outDir, 'sfs-store', `${term}.json`);
  if (!existsSync(sfsPath)) {
    console.warn(`no ${sfsPath}: term-end finalisation (expire_not_delivered) skipped`);
    return undefined;
  }
  const store = sfsStoreSchema.parse(loadJson(sfsPath));
  const correctionsFile = resolve(root, 'tools/sfs-prop-corrections.json');
  const corrections = existsSync(correctionsFile)
    ? sfsPropCorrectionsSchema.parse(loadJson(correctionsFile))
    : {};
  const withdrawnFile = resolve(root, 'tools/withdrawn-props.json');
  const textDir = resolve(outDir, 'riksdag-text');
  if (!existsSync(textDir)) {
    console.warn(`no ${textDir}: bills with no law are left open (no deciding betänkande known)`);
  }
  const decisions = new Map<string, BetDecision | undefined>();
  const betDecision = (dokId: string): BetDecision | undefined => {
    if (!decisions.has(dokId)) {
      const file = resolve(textDir, `${dokId}.xml`);
      const xml = existsSync(file) ? readFileSync(file, 'utf-8') : undefined;
      decisions.set(
        dokId,
        xml === undefined
          ? undefined
          : {
              props: propsHandledBy(xml),
              decided: isBetDecided(xml),
              vilande: hasVilandeDecision(xml),
            },
      );
    }
    return decisions.get(dokId);
  };
  // An undated law issued within the term counts as enacted (hemsida-29jr): its issue date comes
  // from its cached text (fetch-sfs-text).
  const sfsTextDir = resolve(outDir, 'sfs-text');
  const issued = issuedDatesOfUndated(store.laws, (key) => {
    const file = resolve(sfsTextDir, `${key}.txt`);
    return existsSync(file) ? readFileSync(file, 'utf-8') : null;
  });
  const laws = Object.fromEntries(
    Object.entries(store.laws).map(([key, law]) => [
      key,
      issued[key] ? { ...law, issued: issued[key] } : law,
    ]),
  );
  return {
    propStatus: propStatusFrom(
      { laws, byProp: applySfsPropCorrections(store, corrections) },
      term,
      termHasEnded(term as PromiseRecord['term'], date),
    ),
    betDecision,
    withdrawn: new Set(
      existsSync(withdrawnFile)
        ? Object.keys(withdrawnPropsSchema.parse(loadJson(withdrawnFile)))
        : [],
    ),
  };
}
const ended = termHasEnded(term as PromiseRecord['term'], date);
if (!ended) {
  console.warn(
    `${term} has not ended on ${date}: this is a preview only, --apply refuses (pass --date to sweep as of a later day)`,
  );
}
const ctx = sweepContext();
const overridesFile = resolve(root, 'tools/sfs-overrides.json');
const sfsOverrides = existsSync(overridesFile)
  ? (loadJson(overridesFile) as Record<string, SfsOverride>)
  : {};

/** The check over the legislative promises among the ones the sweep would expire. */
const lawCheckOf = (ids: readonly string[]) =>
  checkOutsideLaws({
    term,
    outDir,
    // Every promise of the term decides which propositions are linked, not only the swept ones.
    promises: loaded.map((x) => x.promise),
    expiring: new Set(ids),
    lawScope,
    overrides: sfsOverrides,
  });

if (!values.apply) {
  const report = buildReport(
    term,
    promises.map((x) => x.promise),
    date,
    undefined,
    ctx,
  );
  report.termEnded = ended;
  report.lawCheck = lawCheckOf(report.items.filter((i) => isExpiring(i.action)).map((i) => i.id));
  mkdirSync(outDir, { recursive: true });
  writeJsonAtomic(join(outDir, `term-end-sweep-${term}.json`), report);
  writeFileSync(join(outDir, `term-end-sweep-${term}.md`), renderMarkdown(report));
  console.log(`[dry-run] ${term}: ${report.total} promises`);
  console.log(`  unassessed -> expired:                   ${report.counts.expire}`);
  console.log(`  in_progress, dir/sou/ds only -> expired: ${report.counts.expireInquiryOnly}`);
  console.log(`  in_progress, not delivered -> expired:   ${report.counts.expireNotDelivered}`);
  console.log(`  in_progress, rule check (partial/full):  ${report.counts.ruleCheck}`);
  for (const [g, c] of Object.entries(report.ruleCheckGroups)) console.log(`    ${g}: ${c}`);
  console.log(`  in_progress, keep, needs a decision:     ${report.counts.keepNeedsDecision}`);
  for (const [g, c] of Object.entries(report.keepGroups)) console.log(`    ${g}: ${c}`);
  console.log(`  failure-implying reasoning (expired):    ${report.counts.failureImplying}`);
  console.log(`  unfulfilled candidates:                  ${report.counts.unfulfilledCandidates}`);
  for (const line of lawCheckLines(report.lawCheck)) console.log(`  ${line}`);
  console.log(`report: ${join(outDir, `term-end-sweep-${term}.md`)}`);
  process.exit(0);
}

if (!ended) {
  console.error(`refusing to apply: ${term} has not ended on ${date} (termHasEnded)`);
  process.exit(1);
}

/** The file as on the base ref; null only when it does not exist there. Other failures throw. */
function baseText(file: string): string | null {
  const rel = file.slice(root.length + 1);
  const res = spawnSync('git', ['show', `${baseRef}:${rel}`], {
    cwd: root,
    encoding: 'utf-8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status === 0) return res.stdout;
  if (/exists on disk, but not in|does not exist in/.test(res.stderr)) return null;
  throw new Error(`git show ${baseRef}:${rel} failed: ${res.stderr}`);
}

const swept = promises
  .map(({ file, promise }) => ({ file, promise, item: classify(promise, ctx) }))
  .filter((x) => x.item && isExpiring(x.item.action));
const flagged = swept.filter((x) => x.item!.failureImplying);
if (flagged.length > 0 && !values['allow-failure-wording']) {
  console.error(
    `refusing to apply: ${flagged.length} expired promises have failure-implying reasoning (rewrite them first, see the report, or pass --allow-failure-wording):`,
  );
  for (const x of flagged) console.error(`  ${x.promise.id}`);
  process.exit(1);
}

const lawCheck = lawCheckOf(swept.map((x) => x.promise.id));
// A law judged to deliver a promise is never overridden by a flag: apply it first, or set the pair
// to none in tools/sfs-overrides.json with a reason.
if (lawCheck.delivering.length > 0) {
  console.error(
    'refusing to apply: laws judged to deliver promises that would expire are not applied (run apply-links with the judging run, or set the pair in tools/sfs-overrides.json):',
  );
  for (const line of lawCheckLines(lawCheck)) console.error(`  ${line}`);
  process.exit(1);
}
if (lawCheckBlocks(lawCheck)) {
  const allowed = values['allow-unjudged-laws'];
  console.error(
    allowed
      ? 'applying despite the outside-law check (--allow-unjudged-laws):'
      : 'refusing to apply: the outside-law check did not pass (judge the pairs with judge-sfs --outside-laws all-outside or --related-laws, run apply-links with the judging runs, or pass --allow-unjudged-laws):',
  );
  for (const line of lawCheckLines(lawCheck)) console.error(`  ${line}`);
  if (!allowed) process.exit(1);
}

let written = 0;
for (const { file, promise, item } of swept) {
  const verdict = applyVerdict(
    resolveBaseVerdict(baseText(file), promise.verdict, console.warn, promise.id),
    promise.verdict,
    item!,
    date,
    values['allow-failure-wording'],
  );
  if (!verdict) continue;
  // Edit the raw JSON in place so the key order of the file is kept (no reordering noise).
  const raw = JSON.parse(readFileSync(file, 'utf-8'));
  raw.verdict = inKeyOrder(raw.verdict, verdict);
  promiseSchema.parse(raw);
  writeJsonAtomic(file, raw);
  written++;
}
console.log(
  `applied: ${written} promise files set to expired against ${baseRef} (run pnpm fmt, then review the diff)`,
);
