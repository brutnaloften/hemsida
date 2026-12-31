/**
 * Second check of the `same` pairs before the "Lovat förut" card shows them (hemsida-gx7d.5).
 *
 *   node --experimental-strip-types tools/check-recurrences.ts --dry-run    plan and usage so far
 *   node --experimental-strip-types tools/check-recurrences.ts              check, write the card list
 *
 * Reads src/data/promise-threads.json (tools/match-promises.ts) and asks a model one strict yes/no
 * question per `same` pair. Runs on the local subscription login; refuses ANTHROPIC_API_KEY. Cached in
 * tools/out/recurrence-cache and resumable. Options: --model, --concurrency, --max-cost (USD list
 * price, counted over the whole cache). Writes src/data/promised-before.json (what the site shows) and
 * tools/promised-before-checks.json (every answer). Hand exclusions: tools/promised-before-exclusions.json.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { cacheUsage, claudeAsk, requestKey, runRequests, type PairIds } from './lib/match/model.ts';
import {
  acceptedPairs,
  checkRequest,
  pairKey,
  pairsToCheck,
  parseCheck,
  type Check,
  type CheckedPromise,
} from './lib/match/recurrence.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values: args } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
    model: { type: 'string', default: 'opus' },
    concurrency: { type: 'string', default: '3' },
    'max-cost': { type: 'string', default: '10' },
  },
});
const json = (path: string) => JSON.parse(readFileSync(resolve(root, path), 'utf8'));

const promises = new Map<string, CheckedPromise>();
const dataDir = resolve(root, 'src/data');
for (const term of readdirSync(dataDir).filter((t) => /^\d{4}-\d{4}$/.test(t))) {
  const dir = resolve(dataDir, term, 'promises');
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const p = JSON.parse(readFileSync(resolve(dir, f), 'utf8'));
    const year = /^valmanifest-(\d{4})-/.exec(p.source.id)?.[1];
    if (!year) continue;
    promises.set(p.id, {
      id: p.id,
      year: Number(year),
      party: p.parties[0],
      title: p.title,
      description: p.description,
      quote: p.source.quote ?? '',
    });
  }
}

const exclusions: Record<string, string> = json('tools/promised-before-exclusions.json');
const pairs: PairIds[] = pairsToCheck(json('src/data/promise-threads.json').pairs, exclusions);
const requests = pairs.map((p) => {
  const [earlier, later] = [promises.get(p.earlier), promises.get(p.later)];
  if (!earlier || !later) throw new Error(`unknown promise in pair ${pairKey(p)}`);
  return checkRequest(earlier, later, args.model);
});
const cacheDir = resolve(root, 'tools/out/recurrence-cache');
const uncached = requests.filter((r) => !existsSync(resolve(cacheDir, `${requestKey(r)}.json`)));
const usageLines = () =>
  Object.entries(cacheUsage(cacheDir)).map(
    ([m, u]) => `${m}: ${u.calls} calls, ${u.tokens} tokens, $${u.cost_usd.toFixed(2)} list price`,
  );
console.log(`${pairs.length} pairs to check, ${uncached.length} not in the cache`);
if (args['dry-run']) {
  console.log(['usage so far:', ...usageLines()].join('\n'));
  process.exit(0);
}

const maxCostUsd = Number(args['max-cost']);
if (!(maxCostUsd > 0)) throw new Error('--max-cost must be a positive number');
const { answers, skipped } = await runRequests(requests, parseCheck, {
  cacheDir,
  ask: claudeAsk(),
  concurrency: Number(args.concurrency),
  maxCostUsd,
  log: (l) => console.log(l),
});
if (skipped) throw new Error(`${skipped} requests failed; re-run to retry them`);

const checks: Check[] = pairs.map((p, i) => ({ ...p, ...answers[i]! }));
const accepted = acceptedPairs(checks);
const write = (path: string, data: unknown) =>
  writeFileSync(resolve(root, path), `${JSON.stringify(data, null, 2)}\n`);
write('src/data/promised-before.json', accepted);
write('tools/promised-before-checks.json', { model: args.model, checks });
console.log(
  `${checks.filter((c) => c.same).length} accepted, ${checks.filter((c) => !c.same).length} rejected, ` +
    `${Object.keys(accepted).length} cards`,
);
console.log(usageLines().join('\n'));
