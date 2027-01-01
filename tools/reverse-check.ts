/**
 * Reverse check (hemsida-5l60.19): do the contested decisions with no linked promise really have
 * none? For each bill with a recorded vote on its main point and no linked promise, a link judge
 * reads the betänkande against the `--per` closest promises of its term (tools/lib/reverse-check.ts,
 * rankPromises: rare keywords and title words, free), apply-links writes what it finds with the
 * normal rules, write-reasoning words the changed promises, and the decisions still without a
 * promise are recorded with the date in src/data/<term>/decisions-checked-unlinked.json. A recorded
 * decision is not checked again; an entry whose decision has got a promise is dropped.
 *
 *   node --experimental-strip-types tools/reverse-check.ts --dry-run      candidates and estimate
 *   node --experimental-strip-types tools/reverse-check.ts                judge, apply, record
 *   node --experimental-strip-types tools/reverse-check.ts --prune        only drop linked entries
 *
 * Options: --term <t,t> (default: every term), --ids <decision,...> (check these, recorded or not),
 * --also <promise>::<decision>[,...] (judge these pairs too), --per <n> (8), --max-decisions <n>,
 * --judge claude (default, the local subscription login) | api (billed, CI only, with
 * --ci-api-billing and an explicit --max-cost) | fake, --max-cost <usd> (10; covers the judge and
 * the reasoning), --today, --base-ref (origin/main), --root, --out-dir (<root>/tools/out),
 * --summary-out, --time-limit <ms> (each child tool is stopped before this runs out, so that none
 * outlives a caller that stops this one). Needs the betänkande text in <out-dir>/riksdag-text and the term's store for
 * apply-links; a decision without text is listed and left unchecked.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadDecisionData } from './lib/decision-texts/data.ts';
import { loadJson, writeJson, writeJsonAtomic } from './lib/json.ts';
import { parseLinkConfig } from './lib/link/config.ts';
import { loadLinkInputs } from './lib/link/inputs.ts';
import { judgeFor } from './lib/link/judge.ts';
import { executeLinkRun } from './lib/link/run.ts';
import {
  checkedPath,
  contestedUnlinked,
  loadChecked,
  pruneChecked,
  rankPromises,
  updateChecked,
  type RankPromise,
} from './lib/reverse-check.ts';
import { stepSummarySchema, writeStepSummary, type StepSummary } from './lib/run-budget.ts';
import { rejectedCandidatesFileSchema, rejectedKey, rejectedKeys } from '../src/schema/rejected.ts';
import type { Decision } from '../src/schema/decision.ts';
import type { CheckedUnlinked } from '../src/schema/decisions-checked.ts';

const scriptRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: {
    term: { type: 'string' },
    ids: { type: 'string' },
    also: { type: 'string' },
    per: { type: 'string', default: '8' },
    'max-decisions': { type: 'string' },
    judge: { type: 'string', default: 'claude' },
    'ci-api-billing': { type: 'boolean', default: false },
    'max-cost': { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    prune: { type: 'boolean', default: false },
    today: { type: 'string', default: new Date().toISOString().slice(0, 10) },
    'base-ref': { type: 'string', default: 'origin/main' },
    root: { type: 'string' },
    'out-dir': { type: 'string' },
    'summary-out': { type: 'string' },
    'time-limit': { type: 'string' },
  },
});
const root = resolve(values.root ?? scriptRoot);
const outDir = resolve(values['out-dir'] ?? resolve(root, 'tools/out'));
const judgeKind = values.judge!;
if (!['claude', 'api', 'fake'].includes(judgeKind)) throw new Error(`unknown judge: ${judgeKind}`);
const ciApiBilling = values['ci-api-billing']!;
if (ciApiBilling && values['max-cost'] === undefined) {
  throw new Error('--ci-api-billing requires an explicit --max-cost');
}
const maxCostUsd = Number(values['max-cost'] ?? '10');
if (!(maxCostUsd > 0)) throw new Error('--max-cost must be a positive number');
const per = Number(values.per);
if (!Number.isInteger(per) || per < 1) throw new Error('--per must be a positive integer');
const maxDecisions =
  values['max-decisions'] === undefined ? Infinity : Number(values['max-decisions']);
if (!(maxDecisions >= 1)) throw new Error('--max-decisions must be a positive integer');
const today = values.today!;
// A child is stopped this long before --time-limit, leaving time to write the records.
const CHILD_MARGIN_MS = 30_000;
const deadline =
  values['time-limit'] === undefined
    ? undefined
    : Date.now() + Number(values['time-limit']) - CHILD_MARGIN_MS;

const report: StepSummary = { status: 'complete', cost_usd: 0, sent: 0, cached: 0, skipped: 0 };
const writeSummary = (): void => {
  if (values['summary-out']) writeStepSummary(resolve(values['summary-out']), report);
};

interface PromiseFile extends RankPromise {
  description: string;
  type: string;
  source?: { quote?: string };
  evidence: { dok_id?: string }[];
}
const readPromises = (term: string): PromiseFile[] => {
  const dir = resolve(root, 'src/data', term, 'promises');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => loadJson(resolve(dir, f)) as PromiseFile);
};

function tool(script: string, args: string[]): void {
  console.error(`$ node tools/${script} ${args.join(' ')}`);
  execFileSync(
    'node',
    ['--experimental-strip-types', resolve(scriptRoot, 'tools', script), ...args],
    {
      cwd: scriptRoot,
      stdio: 'inherit',
      timeout: deadline === undefined ? undefined : Math.max(1, deadline - Date.now()),
    },
  );
}

interface Pair {
  decision: string;
  dok_id: string;
  promise_id: string;
}

const rejectedPairs = (term: string): Set<string> => {
  const path = resolve(root, 'src/data', term, 'rejected-candidates.json');
  return existsSync(path)
    ? rejectedKeys(rejectedCandidatesFileSchema.parse(loadJson(path)))
    : new Set();
};

/** Judges one term's pairs, applies what was found and records the rest. */
async function checkTerm(
  term: string,
  pairs: Pair[],
  titles: ReadonlyMap<string, Decision>,
  promises: ReadonlyMap<string, PromiseFile>,
): Promise<void> {
  const name = `reverse-check-${term}-${today}-${process.env.GITHUB_RUN_ID ?? 'local'}`;
  const workDir = resolve(outDir, 'reverse-check');
  mkdirSync(workDir, { recursive: true });
  const pairsPath = resolve(workDir, `${name}-pairs.json`);
  writeJson(pairsPath, {
    term,
    seed: 0,
    pairs: pairs.map((p) => {
      const promise = promises.get(p.promise_id)!;
      const doc = titles.get(p.decision)!;
      return {
        id: `${p.promise_id}::${p.dok_id}`,
        promise_id: p.promise_id,
        promise_title: promise.title,
        promise_text: promise.description,
        promise_quote: promise.source?.quote ?? '',
        document_id: p.dok_id,
        document_title: doc.title,
        document_type: 'bet',
        snippet: 'reverse check of a contested decision with no linked promise',
        url: `https://data.riksdagen.se/dokument/${p.dok_id}.html`,
        search_score: 1,
        label: null,
      };
    }),
  });
  const template = loadJson(
    resolve(scriptRoot, `tools/link-configs/ci-incremental-${term}-v1.json`),
  ) as Record<string, unknown> & { judge: { model: string } };
  const config = parseLinkConfig({
    ...template,
    name,
    judge: {
      kind: judgeKind,
      model: judgeKind === 'fake' ? 'fake' : template.judge.model,
    },
    inputs: {
      promises: { term, id_prefix: '' },
      pairs: { kind: 'eval-pairs', pairs_file: pairsPath },
    },
  });
  const inputs = loadLinkInputs(config, root, resolve(outDir, 'riksdag-text'), {
    promisesRoot: root,
  });
  const runsDir = resolve(outDir, 'link-runs');
  const outcome = await executeLinkRun({
    config,
    inputs,
    judge: judgeFor(config.judge.kind, config.judge.model, values['dry-run']!, process.env, {
      ciApiBilling,
    }),
    cacheDir: resolve(outDir, 'link-cache'),
    runsDir,
    dryRun: values['dry-run'],
    maxCostUsd: Math.max(0.000001, maxCostUsd - report.cost_usd),
    concurrency: 2,
    log: (l) => console.error(l),
  });
  const summary = outcome.summary;
  if (!summary) return;
  report.cost_usd += summary.cost_usd;
  report.sent += summary.sent;
  report.cached += summary.cached;
  report.skipped += summary.skipped;
  if (summary.status !== 'complete') report.status = summary.status;

  const results = (
    loadJson(resolve(runsDir, name, 'results.json')) as {
      results: {
        promise_id: string;
        document_id: string;
        proposed: boolean;
        judgement: { label: string; confidence: string };
      }[];
    }
  ).results;
  const judged = new Set(results.map((r) => `${r.promise_id}::${r.document_id}`));
  // What apply-links takes: the proposals, and a contradiction above low confidence.
  const rejected = rejectedPairs(term);
  const found = results.filter(
    (r) =>
      !rejected.has(rejectedKey(r.promise_id, r.document_id)) &&
      (r.proposed || (r.judgement.label === 'contradicts' && r.judgement.confidence !== 'low')),
  );
  for (const r of found) {
    console.log(`found: ${r.judgement.label} ${r.promise_id} ${r.document_id}`);
  }

  if (found.length > 0) {
    const touchedPath = resolve(workDir, `${name}-touched.json`);
    rmSync(touchedPath, { force: true });
    // With the SFS step, or apply-links keeps every delivered legislative verdict as it is and
    // adds nothing to it. No new law is judged here, so the SFS run is empty.
    const store = resolve(outDir, 'sfs-store', `${term}.json`);
    const noLaws = resolve(workDir, `${name}-no-sfs.json`);
    writeJson(noLaws, { results: [] });
    // CI's riksdag store only holds the run's own window, so the betänkanden are passed along.
    const docsPath = resolve(workDir, `${name}-docs.json`);
    writeJson(
      docsPath,
      [...titles.values()].map((d) => ({
        dok_id: d.dok_id,
        doktyp: 'bet',
        rm: d.rm,
        beteckning: d.beteckning,
        titel: d.title,
        datum: d.published,
        url: `https://data.riksdagen.se/dokument/${d.dok_id}.html`,
      })),
    );
    tool('apply-links.ts', [
      '--root',
      root,
      '--run',
      name,
      '--term',
      term,
      '--today',
      today,
      '--base-ref',
      judgeKind === 'fake' ? 'HEAD' : values['base-ref']!,
      '--incremental',
      '--extra-docs',
      docsPath,
      '--touched-out',
      touchedPath,
      ...(existsSync(store)
        ? [
            '--sfs-store',
            store,
            '--sfs-run',
            noLaws,
            '--sfs-overrides',
            resolve(scriptRoot, 'tools/sfs-overrides.json'),
          ]
        : []),
    ]);
    const touched = existsSync(touchedPath) ? (loadJson(touchedPath) as string[]) : [];
    if (touched.length > 0) writeReasoning(term, name, workDir, touched);
  }

  const { linked } = loadDecisionData(root);
  const foundKeys = new Set(found.map((r) => `${r.promise_id}::${r.document_id}`));
  const byDecision = Map.groupBy(pairs, (p) => p.decision);
  const entries: CheckedUnlinked = [];
  for (const [id, list] of byDecision) {
    // A pair the judge never answered leaves the decision unchecked, for a later run.
    if (list.some((p) => !judged.has(`${p.promise_id}::${p.dok_id}`))) continue;
    const related = list
      .filter((p) => foundKeys.has(`${p.promise_id}::${p.dok_id}`))
      .map((p) => p.promise_id)
      .sort();
    entries.push({
      id,
      checked: today,
      promises: list.map((p) => p.promise_id).sort(),
      ...(related.length ? { related } : {}),
    });
  }
  const record = updateChecked(loadChecked(root, term), entries, linked);
  if (record.length > 0 || existsSync(checkedPath(root, term))) {
    writeJsonAtomic(checkedPath(root, term), record);
  }
}

/** Words the promises apply-links changed; what it cannot finish joins the term's pending list. */
function writeReasoning(term: string, run: string, workDir: string, touched: string[]): void {
  const idsPath = resolve(workDir, `${run}-reasoning-ids.json`);
  const skippedPath = resolve(workDir, `${run}-reasoning-skipped.json`);
  const summaryPath = resolve(workDir, `${run}-reasoning-summary.json`);
  writeJson(idsPath, touched);
  // Pending before the call: if it is stopped or this process dies, the next run words them.
  const pendingPath = resolve(root, 'src/data', term, 'reasoning-pending.json');
  const existed = existsSync(pendingPath);
  const before = existed ? (loadJson(pendingPath) as string[]) : [];
  writeJson(pendingPath, [...new Set([...before, ...touched])].sort());
  rmSync(skippedPath, { force: true });
  rmSync(summaryPath, { force: true });
  const left = maxCostUsd - report.cost_usd;
  let pending = touched;
  if (left > 0) {
    try {
      tool('write-reasoning.ts', [
        '--root',
        root,
        '--run',
        run,
        '--term',
        term,
        '--ids-file',
        idsPath,
        '--judge',
        judgeKind,
        ...(ciApiBilling ? ['--ci-api-billing'] : []),
        '--max-cost',
        String(left),
        '--summary-out',
        summaryPath,
        '--skipped-out',
        skippedPath,
      ]);
    } catch (err) {
      console.error(`write-reasoning: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (existsSync(skippedPath)) pending = loadJson(skippedPath) as string[];
    if (existsSync(summaryPath)) {
      const s = stepSummarySchema.parse(JSON.parse(readFileSync(summaryPath, 'utf8')));
      report.cost_usd += s.cost_usd;
      if (s.status !== 'complete') report.status = 'incomplete';
    }
  }
  if (pending.length > 0) report.status = 'incomplete';
  const worded = new Set(touched.filter((id) => !pending.includes(id)));
  const after = [...new Set([...before.filter((id) => !worded.has(id)), ...pending])].sort();
  if (after.length === 0 && !existed) rmSync(pendingPath);
  else writeJson(pendingPath, after);
}

async function main(): Promise<void> {
  const { decisions, linked } = loadDecisionData(root);
  if (values.prune) {
    for (const path of pruneChecked(root, linked)) console.log(`pruned ${path}`);
    return;
  }
  const terms = new Set(values.term?.split(',') ?? decisions.map((d) => d.term));
  const recorded = new Set([...terms].flatMap((t) => loadChecked(root, t).map((e) => e.id)));
  const ids = values.ids?.split(',');
  const also = (values.also?.split(',') ?? []).map((pair) => {
    const [promise_id, decision] = pair.split('::') as [string, string];
    return { promise_id, decision };
  });
  const text = (dokId: string): boolean =>
    existsSync(resolve(outDir, 'riksdag-text', `${dokId}.xml`));
  const open = contestedUnlinked(decisions, linked, terms).filter((d) =>
    ids ? ids.includes(d.id) : !recorded.has(d.id),
  );
  for (const d of open.filter((x) => !text(x.dok_id))) {
    console.error(`no cached text for ${d.id} (${d.dok_id}); left unchecked`);
  }
  const targets = open.filter((d) => text(d.dok_id)).slice(0, maxDecisions);
  console.log(
    `${open.length} contested decision(s) with no linked promise to check, ${targets.length} now.`,
  );

  for (const term of [...new Set(targets.map((d) => d.term))].sort()) {
    const all = readPromises(term);
    const promises = new Map(all.map((p) => [p.id, p]));
    const ofTerm = targets.filter((d) => d.term === term);
    const skip = new Set(
      all.flatMap((p) =>
        (p.evidence ?? []).flatMap((e) => (e.dok_id ? [`${p.id}::${e.dok_id}`] : [])),
      ),
    );
    const ranked = rankPromises(
      ofTerm,
      decisions.filter((d) => d.term === term),
      // A budget promise is never given Riksdag evidence (apply-links), so it takes no place.
      all.filter((p) => p.type !== 'budget'),
      { per, skip },
    );
    const pairs: Pair[] = ofTerm.flatMap((d) => {
      const own = also.filter((a) => a.decision === d.id).map((a) => a.promise_id);
      for (const id of own) if (!promises.has(id)) throw new Error(`no promise ${id}`);
      // An --also pair takes one of the places, never an extra one.
      return [...new Set([...own, ...ranked.get(d.id)!])]
        .slice(0, Math.max(per, own.length))
        .map((promise_id) => ({
          decision: d.id,
          dok_id: d.dok_id,
          promise_id,
        }));
    });
    for (const d of ofTerm) {
      console.log(
        `${d.id} ${d.title}: ${pairs
          .filter((p) => p.decision === d.id)
          .map((p) => p.promise_id)
          .join(' ')}`,
      );
    }
    const titles = new Map(ofTerm.map((d) => [d.id, d]));
    if (pairs.length > 0) await checkTerm(term, pairs, titles, promises);
    if (report.status === 'budget_exceeded') break;
  }
}

try {
  await main();
} catch (err) {
  report.status = 'failed';
  throw err;
} finally {
  writeSummary();
}
