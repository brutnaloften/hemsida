/**
 * Match manifesto promises across election years, per party (hemsida-gx7d.4).
 *
 *   node --experimental-strip-types tools/match-promises.ts --dry-run    plan only
 *   node --experimental-strip-types tools/match-promises.ts --measure    Haiku screen recall vs Sonnet on ~100 pairs
 *   node --experimental-strip-types tools/match-promises.ts              screen, confirm, write the data file
 *
 * Code narrows (same party, earlier year, same area plus similar wording), Haiku screens recall-first,
 * Sonnet confirms what it kept. Runs on the local subscription login; refuses ANTHROPIC_API_KEY. Cached
 * in tools/out/match-cache and resumable. Options: --screen-model, --confirm-model, --concurrency,
 * --max-tokens, --max-cost (both caps off by default, counted over the whole cache), --report <f.md>,
 * --out <f.json>. Writes src/data/promise-threads.json (input to tools/check-recurrences.ts) and no promise file.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  buildBlocks,
  createSimilarity,
  DEFAULT_BLOCK_OPTIONS,
  type ManifestoPromise,
} from './lib/match/candidates.ts';
import {
  cacheUsage,
  claudeAsk,
  confirmRequest,
  parseConfirm,
  parseScreen,
  runRequests,
  screenRequest,
  type PairIds,
  type RunOptions,
} from './lib/match/model.ts';
import { renderReport } from './lib/match/report.ts';
import {
  buildCandidates,
  buildThreads,
  DELIVERED,
  isMatch,
  type ConfirmedPair,
} from './lib/match/threads.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values: args } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
    measure: { type: 'boolean', default: false },
    'screen-model': { type: 'string', default: 'haiku' },
    'confirm-model': { type: 'string', default: 'sonnet' },
    concurrency: { type: 'string', default: '4' },
    'max-tokens': { type: 'string' },
    'max-cost': { type: 'string' },
    sample: { type: 'string', default: '100' },
    report: { type: 'string', default: resolve(root, 'tools/out/match-report.md') },
    out: { type: 'string', default: resolve(root, 'src/data/promise-threads.json') },
  },
});

const promises = new Map<string, ManifestoPromise>();
const agreementVerdicts = new Map<string, string>();
const dataDir = resolve(root, 'src/data');
for (const term of readdirSync(dataDir).filter((t) => /^\d{4}-\d{4}$/.test(t))) {
  const dir = resolve(dataDir, term, 'promises');
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const p = JSON.parse(readFileSync(resolve(dir, f), 'utf8'));
    const year = /^valmanifest-(\d{4})-/.exec(p.source.id)?.[1];
    if (!year) {
      agreementVerdicts.set(p.id, p.verdict.value);
      continue;
    }
    promises.set(p.id, {
      id: p.id,
      term,
      year: Number(year),
      party: p.parties[0],
      area: p.area,
      type: p.type,
      title: p.title,
      description: p.description,
      keywords: p.keywords ?? [],
      verdict: p.verdict.value,
      negative: p.negative === true,
      agreementPromises: p.evidence.flatMap((e: { kind: string; promises?: string[] }) =>
        e.kind === 'agreement' ? (e.promises ?? []) : [],
      ),
    });
  }
}

const all = [...promises.values()];
/** Later promises whose citations a reviewer found doubtful, with the reason. */
const overrides: Record<string, string> = JSON.parse(
  readFileSync(resolve(root, 'tools/promise-thread-overrides.json'), 'utf8'),
);
const sim = createSimilarity(all);
const blocks = buildBlocks(all, sim);
const screenRequests = blocks.map((b) => screenRequest(b, args['screen-model']));
const cacheDir = resolve(root, 'tools/out/match-cache');
const chars = screenRequests.reduce((s, r) => s + r.instructions.length + r.prompt.length, 0);
console.log(
  `${all.length} manifesto promises, ${blocks.length} screen requests (chunk ${DEFAULT_BLOCK_OPTIONS.chunk}), ` +
    `about ${Math.round(chars / 3 / 1000)}k prompt tokens before call overhead`,
);

const usageLines = () =>
  Object.entries(cacheUsage(cacheDir)).map(
    ([m, u]) => `${m}: ${u.calls} calls, ${u.tokens} tokens, $${u.cost_usd.toFixed(2)} list price`,
  );
if (args['dry-run']) {
  console.log(['usage so far:', ...usageLines()].join('\n'));
  process.exit(0);
}

const run: RunOptions = {
  cacheDir,
  ask: claudeAsk(),
  concurrency: Number(args.concurrency),
  maxTokens: args['max-tokens'] ? Number(args['max-tokens']) : undefined,
  maxCostUsd: args['max-cost'] ? Number(args['max-cost']) : undefined,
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
  const requests = batches.map((b) => confirmRequest(b, promises, args['confirm-model']));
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
      `screen (${args['screen-model']}) kept ${found.length}/${positives.length} matches ` +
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

const screened = await screen(blocks.map((_, i) => i));
console.log(`screen kept ${screened.length} pairs`);
const confirmed = await confirm(screened);
const matched = confirmed.filter((p) => p.relation !== 'different');
const threads = buildThreads(confirmed);
const candidates = buildCandidates(
  threads,
  confirmed,
  promises,
  (id) => DELIVERED.has(agreementVerdicts.get(id) ?? ''),
  new Set(Object.keys(overrides)),
);
for (const id of Object.keys(overrides)) {
  if (!candidates.some((c) => c.promise === id)) console.log(`override without candidate: ${id}`);
}
const data = {
  models: { screen: args['screen-model'], confirm: args['confirm-model'] },
  threads: threads.map((ids) => ({
    party: promises.get(ids[0]!)!.party,
    promises: ids
      .map((id) => ({ id, year: promises.get(id)!.year, verdict: promises.get(id)!.verdict }))
      .sort((a, b) => a.year - b.year || (a.id < b.id ? -1 : 1)),
  })),
  pairs: matched,
  candidates,
};
writeFileSync(args.out, `${JSON.stringify(data, null, 2)}\n`);
mkdirSync(dirname(args.report), { recursive: true });
writeFileSync(args.report, renderReport(data, promises));
console.log(
  `${matched.length} matched or opposite pairs, ${threads.length} threads, ${candidates.length} candidates ` +
    `(${candidates.filter((c) => c.tier === 'strong').length} strong)`,
);
console.log(usageLines().join('\n'));
