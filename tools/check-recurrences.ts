/**
 * Second check of the `same` pairs before the "Lovat förut" card shows them (hemsida-gx7d.5).
 *
 *   node --experimental-strip-types tools/check-recurrences.ts --dry-run    plan and usage so far
 *   node --experimental-strip-types tools/check-recurrences.ts              check, write the card list
 *
 * Reads src/data/promise-threads.json (tools/match-promises.ts) and asks a model one strict yes/no
 * question per `same` pair that has no committed answer for the same text in
 * tools/promised-before-checks.json. --judge claude (default) runs on the local subscription login and
 * refuses ANTHROPIC_API_KEY; `api` is billed and for CI only (--ci-api-billing, --max-cost counted per
 * run); `fake` is offline. Cached in tools/out/recurrence-cache and resumable. Options: --model,
 * --concurrency, --max-cost (USD; claude: list price over the whole cache), --summary-out <f.json>,
 * --root <dir>. Writes src/data/promised-before.json (what the site shows) and the checks file, and
 * lists answers that disagree within a thread. When the cap is reached it writes neither and exits 0.
 * Hand exclusions: tools/promised-before-exclusions.json.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { priceForModel } from './lib/api-billing.ts';
import {
  apiAsk,
  cacheUsage,
  CapReachedError,
  claudeAsk,
  estimateCostUsd,
  fakeAsk,
  newMeter,
  requestKey,
  runRequests,
  type PairIds,
} from './lib/match/model.ts';
import {
  acceptedPairs,
  checkInput,
  checkRequest,
  disagreements,
  pairKey,
  pairsToCheck,
  parseCheck,
  type Check,
  type CheckAnswer,
} from './lib/match/recurrence.ts';
import { loadPromises } from './lib/match/record.ts';
import { writeStepSummary } from './lib/run-budget.ts';

const { values: args } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
    judge: { type: 'string', default: 'claude' },
    'ci-api-billing': { type: 'boolean', default: false },
    model: { type: 'string' },
    concurrency: { type: 'string', default: '3' },
    'max-cost': { type: 'string' },
    'summary-out': { type: 'string' },
    root: { type: 'string' },
  },
});
const root = resolve(args.root ?? resolve(dirname(fileURLToPath(import.meta.url)), '..'));
const judge = args.judge!;
if (!['claude', 'api', 'fake'].includes(judge)) throw new Error(`unknown judge kind: ${judge}`);
const model = args.model ?? (judge === 'api' ? 'claude-opus-5-5' : 'opus');
const json = <T>(path: string, fallback?: T): T =>
  fallback !== undefined && !existsSync(resolve(root, path))
    ? fallback
    : JSON.parse(readFileSync(resolve(root, path), 'utf8'));

const { promises } = loadPromises(root);
const threadPairs = json<{ pairs: (PairIds & { relation: string })[] }>(
  'src/data/promise-threads.json',
).pairs;
const exclusions = json<Record<string, string>>('tools/promised-before-exclusions.json', {});
const previous = json<{ checks: Check[] }>('tools/promised-before-checks.json', { checks: [] });
const committed = new Map(previous.checks.map((c) => [pairKey(c), c]));
const pairs: PairIds[] = pairsToCheck(threadPairs, exclusions);
const items = pairs.map((p) => {
  const [earlier, later] = [promises.get(p.earlier), promises.get(p.later)];
  if (!earlier || !later) throw new Error(`unknown promise in pair ${pairKey(p)}`);
  const request = checkRequest(earlier, later, model);
  const input = checkInput(request);
  const old = committed.get(pairKey(p));
  return { pair: p, request, input, old: old?.input === input ? old : undefined };
});
const asked = items.filter((i) => !i.old);
const cacheDir = resolve(root, 'tools/out/recurrence-cache');
const uncached = asked.filter(
  (i) => !existsSync(resolve(cacheDir, `${requestKey(i.request)}.json`)),
);
const usageLines = () =>
  Object.entries(cacheUsage(cacheDir)).map(
    ([m, u]) => `${m}: ${u.calls} calls, ${u.tokens} tokens, $${u.cost_usd.toFixed(2)} list price`,
  );
console.log(
  `${pairs.length} pairs, ${asked.length} without a committed answer, ${uncached.length} not in the cache`,
);
if (args['dry-run']) {
  console.log(['usage so far:', ...usageLines()].join('\n'));
  process.exit(0);
}

if (judge === 'api' && args['max-cost'] === undefined) {
  throw new Error('--judge api needs --max-cost');
}
const maxCostUsd = Number(args['max-cost'] ?? 10);
if (!(maxCostUsd >= 0)) throw new Error('--max-cost must not be negative');
if (judge === 'api') priceForModel(model);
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

let answers: Array<CheckAnswer | undefined> = [];
if (asked.length) {
  try {
    const result = await runRequests(
      asked.map((i) => i.request),
      parseCheck,
      {
        cacheDir,
        ask:
          judge === 'api'
            ? apiAsk({ flag: args['ci-api-billing']! })
            : judge === 'fake'
              ? fakeAsk()
              : claudeAsk(),
        concurrency: Number(args.concurrency),
        ...(judge === 'claude'
          ? { maxCostUsd }
          : {
              run: {
                maxUsd: maxCostUsd,
                estimateUsd: judge === 'api' ? estimateCostUsd : () => 0,
                meter,
              },
            }),
        log: (l) => console.log(l),
      },
    );
    if (result.skipped) {
      throw new Error(`${result.skipped} requests failed; re-run to retry them`);
    }
    answers = result.answers;
  } catch (err) {
    if (!(err instanceof CapReachedError)) {
      summary('failed');
      throw err;
    }
    console.log(`${err.message}; no file written, a re-run goes on from the cache`);
    summary('budget_exceeded');
    process.exit(0);
  }
}

const fresh = new Map(asked.map((i, k) => [pairKey(i.pair), answers[k]!]));
const checks: Check[] = items.map((i) => {
  const { reason, same } = i.old ?? fresh.get(pairKey(i.pair))!;
  return { ...i.pair, reason, same, input: i.input, model: i.old ? i.old.model : model };
});
const accepted = acceptedPairs(checks);
const write = (path: string, data: unknown) =>
  writeFileSync(resolve(root, path), `${JSON.stringify(data, null, 2)}\n`);
write('src/data/promised-before.json', accepted);
write('tools/promised-before-checks.json', { checks });
summary('complete');
console.log(
  `${checks.filter((c) => c.same).length} accepted, ${checks.filter((c) => !c.same).length} rejected, ` +
    `${Object.keys(accepted).length} cards`,
);
const disagreeing = disagreements(checks, threadPairs);
console.log(`${disagreeing.length} disagreements within a thread`);
for (const d of disagreeing) {
  console.log(
    `rejected ${pairKey(d.rejected)} / accepted ${pairKey(d.accepted)} (linked: ${d.link.relation})`,
  );
}
console.log(usageLines().join('\n'));
