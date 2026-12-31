/**
 * Match manifesto promises across election years, per party (hemsida-gx7d.4).
 *
 *   node --experimental-strip-types tools/match-promises.ts --dry-run    plan only
 *   node --experimental-strip-types tools/match-promises.ts --measure    Haiku screen recall vs Sonnet on ~100 pairs
 *   node --experimental-strip-types tools/match-promises.ts              screen, confirm, write the data file
 *
 * Code narrows (same party, earlier year, same area plus similar wording), Haiku screens recall-first,
 * Sonnet confirms what it kept. Incremental: only promises that are new or changed since
 * tools/promise-match-record.json are asked about, and earlier answers about the others stand; --full
 * asks about everything. --judge claude (default) runs on the local subscription login and refuses
 * ANTHROPIC_API_KEY; `api` is billed and for CI only (--ci-api-billing, --max-cost required, counted
 * per run); `fake` is offline. Cached in tools/out/match-cache and resumable. Options: --screen-model,
 * --confirm-model, --concurrency, --max-tokens, --max-cost (claude: off by default, counted over the
 * whole cache), --report <f.md>, --out <f.json>, --summary-out <f.json>, --root <dir>. Writes
 * src/data/promise-threads.json (input to tools/check-recurrences.ts), the record and no promise file.
 * When a cap is reached it writes neither and exits 0; a re-run goes on from the cache.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { priceForModel } from './lib/api-billing.ts';
import { buildBlocks, createSimilarity, DEFAULT_BLOCK_OPTIONS } from './lib/match/candidates.ts';
import {
  apiAsk,
  cacheUsage,
  CapReachedError,
  claudeAsk,
  confirmRequest,
  estimateCostUsd,
  fakeAsk,
  newMeter,
  parseConfirm,
  parseScreen,
  runRequests,
  screenRequest,
  type PairIds,
  type RunOptions,
} from './lib/match/model.ts';
import {
  buildRecord,
  keptPairs,
  loadPromises,
  pendingIds,
  RECORD_FILE,
  restrictBlocks,
  type MatchRecord,
} from './lib/match/record.ts';
import { renderReport } from './lib/match/report.ts';
import {
  buildCandidates,
  buildThreads,
  DELIVERED,
  isMatch,
  type ConfirmedPair,
} from './lib/match/threads.ts';
import { writeStepSummary } from './lib/run-budget.ts';

const { values: args } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
    measure: { type: 'boolean', default: false },
    full: { type: 'boolean', default: false },
    judge: { type: 'string', default: 'claude' },
    'ci-api-billing': { type: 'boolean', default: false },
    'screen-model': { type: 'string' },
    'confirm-model': { type: 'string' },
    concurrency: { type: 'string', default: '4' },
    'max-tokens': { type: 'string' },
    'max-cost': { type: 'string' },
    sample: { type: 'string', default: '100' },
    report: { type: 'string' },
    out: { type: 'string' },
    'summary-out': { type: 'string' },
    root: { type: 'string' },
  },
});
const root = resolve(args.root ?? resolve(dirname(fileURLToPath(import.meta.url)), '..'));
const judge = args.judge!;
if (!['claude', 'api', 'fake'].includes(judge)) throw new Error(`unknown judge kind: ${judge}`);
const screenModel = args['screen-model'] ?? (judge === 'api' ? 'claude-haiku-5-5' : 'haiku');
const confirmModel = args['confirm-model'] ?? (judge === 'api' ? 'claude-sonnet-5-5' : 'sonnet');
const maxCost = args['max-cost'] === undefined ? undefined : Number(args['max-cost']);
if (maxCost !== undefined && !(maxCost >= 0)) throw new Error('--max-cost must not be negative');
if (judge === 'api' && !args['dry-run']) {
  if (maxCost === undefined) throw new Error('--judge api needs --max-cost');
  // Fail before any request on a model the cap could not be counted for.
  [screenModel, confirmModel].forEach(priceForModel);
}
const outPath = resolve(args.out ?? resolve(root, 'src/data/promise-threads.json'));
const reportPath = resolve(args.report ?? resolve(root, 'tools/out/match-report.md'));
const recordPath = resolve(root, RECORD_FILE);
const optional = <T>(path: string, fallback: T): T =>
  existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : fallback;

const { promises, agreementVerdicts } = loadPromises(root);
const all = [...promises.values()];
/** Later promises whose citations a reviewer found doubtful, with the reason. */
const overrides = optional<Record<string, string>>(
  resolve(root, 'tools/promise-thread-overrides.json'),
  {},
);
const record = args.full ? {} : optional<MatchRecord>(recordPath, {});
const pending = new Set(pendingIds(promises, record));
const previous = args.full ? [] : optional(outPath, { pairs: [] as ConfirmedPair[] }).pairs;
const kept = keptPairs(previous, promises, pending);
const removed = Object.keys(record).filter((id) => !promises.has(id));

const sim = createSimilarity(all);
const everyBlock = buildBlocks(all, sim);
const blocks = args.measure ? everyBlock : restrictBlocks(everyBlock, pending);
const screenRequests = blocks.map((b) => screenRequest(b, screenModel));
const cacheDir = resolve(root, 'tools/out/match-cache');
const chars = screenRequests.reduce((s, r) => s + r.instructions.length + r.prompt.length, 0);
console.log(
  `${all.length} manifesto promises, ${pending.size} new or changed, ${removed.length} removed, ` +
    `${blocks.length} screen requests (chunk ${DEFAULT_BLOCK_OPTIONS.chunk}), ` +
    `about ${Math.round(chars / 3 / 1000)}k prompt tokens before call overhead`,
);

const usageLines = () =>
  Object.entries(cacheUsage(cacheDir)).map(
    ([m, u]) => `${m}: ${u.calls} calls, ${u.tokens} tokens, $${u.cost_usd.toFixed(2)} list price`,
  );
const meter = newMeter();
const summary = (status: 'complete' | 'budget_exceeded' | 'failed') => {
  if (!args['summary-out']) return;
  const { sent, cached, spentUsd } = meter;
  writeStepSummary(resolve(args['summary-out']), {
    status,
    cost_usd: spentUsd,
    sent,
    cached,
    skipped: 0,
  });
};
if (args['dry-run']) {
  console.log(['usage so far:', ...usageLines()].join('\n'));
  process.exit(0);
}
if (!args.measure && !pending.size && !removed.length && existsSync(outPath)) {
  console.log('nothing to match; no file written');
  summary('complete');
  process.exit(0);
}

const run: RunOptions = {
  cacheDir,
  ask:
    judge === 'api'
      ? apiAsk({ flag: args['ci-api-billing']! })
      : judge === 'fake'
        ? fakeAsk()
        : claudeAsk(),
  concurrency: Number(args.concurrency),
  maxTokens: args['max-tokens'] ? Number(args['max-tokens']) : undefined,
  // A billed run is capped per run (CI starts from a restored or empty cache), a local one in total.
  ...(judge === 'claude'
    ? { maxCostUsd: maxCost }
    : {
        run: {
          maxUsd: maxCost ?? Infinity,
          estimateUsd: judge === 'api' ? estimateCostUsd : () => 0,
          meter,
        },
      }),
  log: (l) => console.log(l),
};

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const chunk = <T>(list: T[], n: number): T[][] =>
  Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n));

async function screen(indices: number[]): Promise<PairIds[]> {
  const requests = indices.map((i) => screenRequests[i]!);
  // The parser needs the block, so parse after the run; the run only checks the shape.
  const { answers, skipped } = await runRequests(
    requests,
    (o) => (parseScreen(blocks[0]!, o), o),
    run,
  );
  if (skipped) throw new Error(`${skipped} screen requests failed; re-run to retry them`);
  const pairs = new Map<string, PairIds>();
  indices.forEach((i, k) => {
    for (const p of parseScreen(blocks[i]!, answers[k])) pairs.set(`${p.earlier} ${p.later}`, p);
  });
  return [...pairs.values()];
}

async function confirm(pairs: PairIds[]): Promise<ConfirmedPair[]> {
  const sorted = [...pairs].sort((a, b) =>
    `${a.later} ${a.earlier}` < `${b.later} ${b.earlier}` ? -1 : 1,
  );
  const batches = chunk(sorted, 20);
  const requests = batches.map((b) => confirmRequest(b, promises, confirmModel));
  const byRequest = new Map(requests.map((r, i) => [r.prompt, batches[i]!]));
  const { answers, skipped } = await runRequests(requests, (o) => o, run);
  if (skipped) throw new Error(`${skipped} confirm requests failed; re-run to retry them`);
  return requests.flatMap((r, i) => parseConfirm(byRequest.get(r.prompt)!, answers[i]));
}

if (args.measure) {
  // A sample of code candidates, the most similar earlier promise of some later ones and lower ranks of
  // others, judged pair by pair by the confirm model: the reference the screen is measured against.
  const later = blocks.flatMap((b) => b.later).sort((a, b) => (hash(a.id) < hash(b.id) ? -1 : 1));
  const n = Number(args.sample);
  const sample: PairIds[] = [];
  for (const l of later) {
    if (sample.length >= n) break;
    const ranked = all
      .filter((p) => p.party === l.party && p.year < l.year)
      .map((p) => [p.id, sim(l.id, p.id)] as const)
      .sort((a, b) => b[1] - a[1]);
    const rank = sample.length % 5 < 3 ? 0 : (sample.length % 5) - 2;
    // Only pairs with some shared wording can be matches at all; the rest would pad the sample.
    if (ranked[rank] && ranked[rank][1] >= 0.15)
      sample.push({ earlier: ranked[rank][0], later: l.id });
  }
  const reference = await confirm(sample);
  const wanted = new Set(sample.map((p) => p.later));
  const indices = blocks.flatMap((b, i) => (b.later.some((l) => wanted.has(l.id)) ? [i] : []));
  const kept = new Set((await screen(indices)).map((p) => `${p.earlier} ${p.later}`));
  const shown = new Set(
    indices.flatMap((i) =>
      blocks[i]!.later.flatMap((l) => blocks[i]!.earlier.map((e) => `${e.id} ${l.id}`)),
    ),
  );
  const positives = reference.filter(isMatch);
  const found = positives.filter((p) => kept.has(`${p.earlier} ${p.later}`));
  const missed = positives.filter((p) => !kept.has(`${p.earlier} ${p.later}`));
  const negatives = reference.filter((p) => !isMatch(p));
  console.log(
    `reference pairs ${reference.length}: ${positives.length} same/variant\n` +
      `code narrowing showed ${positives.filter((p) => shown.has(`${p.earlier} ${p.later}`)).length}/${positives.length}\n` +
      `screen (${screenModel}) kept ${found.length}/${positives.length} matches ` +
      `and ${negatives.filter((p) => kept.has(`${p.earlier} ${p.later}`)).length}/${negatives.length} non-matches`,
  );
  for (const p of missed) {
    console.log(
      `MISSED [${p.relation}, shown=${shown.has(`${p.earlier} ${p.later}`)}] ${p.earlier} -> ${p.later}: ${p.note}`,
    );
  }
  console.log(usageLines().join('\n'));
  process.exit(0);
}

let screened: PairIds[];
let confirmed: ConfirmedPair[];
try {
  screened = await screen(blocks.map((_, i) => i));
  console.log(`screen kept ${screened.length} pairs`);
  confirmed = await confirm(screened);
} catch (err) {
  if (!(err instanceof CapReachedError)) {
    summary('failed');
    throw err;
  }
  console.log(`${err.message}; no file written, a re-run goes on from the cache`);
  summary('budget_exceeded');
  process.exit(0);
}
const matched = [...kept, ...confirmed.filter((p) => p.relation !== 'different')].sort((a, b) =>
  `${a.later} ${a.earlier}` < `${b.later} ${b.earlier}` ? -1 : 1,
);
const threads = buildThreads(matched);
const candidates = buildCandidates(
  threads,
  matched,
  promises,
  (id) => DELIVERED.has(agreementVerdicts.get(id) ?? ''),
  new Set(Object.keys(overrides)),
);
for (const id of Object.keys(overrides)) {
  if (!candidates.some((c) => c.promise === id)) console.log(`override without candidate: ${id}`);
}
const data = {
  models: { screen: screenModel, confirm: confirmModel },
  threads: threads.map((ids) => ({
    party: promises.get(ids[0]!)!.party,
    promises: ids
      .map((id) => ({ id, year: promises.get(id)!.year, verdict: promises.get(id)!.verdict }))
      .sort((a, b) => a.year - b.year || (a.id < b.id ? -1 : 1)),
  })),
  pairs: matched,
  candidates,
};
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, json(data));
mkdirSync(dirname(recordPath), { recursive: true });
writeFileSync(recordPath, json(buildRecord(promises)));
mkdirSync(dirname(reportPath), { recursive: true });
writeFileSync(reportPath, renderReport(data, promises));
summary('complete');
console.log(
  `${matched.length} matched or opposite pairs, ${threads.length} threads, ${candidates.length} candidates ` +
    `(${candidates.filter((c) => c.tier === 'strong').length} strong)`,
);
console.log(usageLines().join('\n'));
