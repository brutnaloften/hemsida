/**
 * The Analys of a decision (hemsida-5l60.15): "Vad beslutet betyder", "Löftena och rösterna" and
 * what the opposition wants instead, into src/data/<term>/decision-texts/<id>.json.
 *
 *   node --experimental-strip-types tools/write-decision-analysis.ts --dry-run       plan only
 *   node --experimental-strip-types tools/write-decision-analysis.ts                 all that need one
 *   node --experimental-strip-types tools/write-decision-analysis.ts --ids <id,...>
 *
 * Takes decisions linked to a promise, and every chamber vote, that have no current Analys
 * (`decisionAnalysisBasis`), newest first. --ids / --ids-file <f.json> take only those; with --stale, also every stored Analys that is
 * out of date (--stale alone: only those). One writing call (--model, Opus) and one check
 * against the whole betänkande and proposition (--check-model, Opus) per decision; a paragraph that fails the code checks or the screen is left
 * out, and an Analys with nothing left is stored empty, so it is not paid for again. The betänkande
 * and proposition text come from --text-dir (tools/out/riksdag-text), fetched when missing; a
 * decision without it is skipped.
 *
 * --judge claude (default) runs on the local subscription login and refuses ANTHROPIC_API_KEY;
 * `api` is billed and for CI only (--ci-api-billing); `fake` is offline (with --offline or a filled
 * cache). --max-cost (USD, default 5) caps what this run spends. Other options: --term, --limit <n>,
 * --force, --concurrency, --offline, --no-write, --report <f.json> (every text, what was left out,
 * tokens and cost per decision), --summary-out, --root.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { priceForModel } from './lib/api-billing.ts';
import { chamberProtocolParagraphs } from './lib/chamber-protocol.ts';
import { loadAnalysisData, selectDecisions } from './lib/decision-analysis/data.ts';
import { decisionMaterial } from './lib/decision-analysis/material.ts';
import { fakeAsk } from './lib/decision-analysis/prompt.ts';
import { writeAnalysisFor, type Send } from './lib/decision-analysis/write.ts';
import { textPath } from './lib/decision-texts/data.ts';
import { writeJsonAtomic } from './lib/json.ts';
import {
  apiAsk,
  CapReachedError,
  claudeAsk,
  estimateCostUsd,
  newMeter,
  requestKey,
  runRequests,
} from './lib/match/model.ts';
import { createTextFetcher } from './lib/riksdag-text.ts';
import { writeStepSummary } from './lib/run-budget.ts';
import { decisionTextSchema, type Decision } from './lib/schema.ts';

const { values: args } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
    term: { type: 'string' },
    ids: { type: 'string' },
    'ids-file': { type: 'string' },
    stale: { type: 'boolean', default: false },
    limit: { type: 'string' },
    force: { type: 'boolean', default: false },
    judge: { type: 'string', default: 'claude' },
    'ci-api-billing': { type: 'boolean', default: false },
    model: { type: 'string', default: 'claude-opus-5-5' },
    'check-model': { type: 'string', default: 'claude-opus-5-5' },
    concurrency: { type: 'string', default: '1' },
    'max-cost': { type: 'string', default: '5' },
    offline: { type: 'boolean', default: false },
    'text-dir': { type: 'string', default: 'tools/out/riksdag-text' },
    'no-write': { type: 'boolean', default: false },
    report: { type: 'string' },
    'summary-out': { type: 'string' },
    root: { type: 'string' },
  },
});
const root = resolve(args.root ?? resolve(dirname(fileURLToPath(import.meta.url)), '..'));
const judge = args.judge!;
if (!['claude', 'api', 'fake'].includes(judge)) throw new Error(`unknown judge kind: ${judge}`);
const models = { write: args.model!, check: args['check-model']! };
const maxCostUsd = Number(args['max-cost']);
if (!(maxCostUsd >= 0)) throw new Error('--max-cost must not be negative');

const data = loadAnalysisData(root);
const listed =
  args.ids !== undefined || args['ids-file'] !== undefined
    ? [
        ...(args.ids?.split(',').filter(Boolean) ?? []),
        ...((args['ids-file']
          ? JSON.parse(readFileSync(args['ids-file'], 'utf8'))
          : []) as string[]),
      ]
    : undefined;
const known = new Set(data.decisions.map((d) => d.id));
for (const id of listed ?? []) if (!known.has(id)) throw new Error(`no decision ${id}`);
const selected = selectDecisions(data, {
  ids: listed,
  stale: args.stale,
  term: args.term,
  force: args.force,
});
const limit = args.limit ? Number(args.limit) : Infinity;
const todo = selected.slice(0, limit);
console.log(
  `${data.decisions.length} decisions, ${data.linked.size} linked to a promise, ` +
    `${selected.length} to write an Analys for, ${todo.length} in this run`,
);
if (args['dry-run']) {
  for (const d of todo) console.log(`  ${d.id}  ${d.title}`);
  process.exit(0);
}

if (judge === 'api') Object.values(models).forEach(priceForModel);
const ask =
  judge === 'api'
    ? apiAsk({ flag: args['ci-api-billing']! })
    : judge === 'fake'
      ? fakeAsk()
      : claudeAsk();
const textDir = resolve(root, args['text-dir']!);
const fetchText = args.offline
  ? async (dokId: string): Promise<string | null> => {
      const file = resolve(textDir, `${dokId}.xml`);
      return existsSync(file) ? readFileSync(file, 'utf8') || null : null;
    }
  : createTextFetcher({ cacheDir: textDir });
// The headline writer's cache, which the pipeline already restores and saves.
const cacheDir = resolve(root, 'tools/out/decision-text-cache');
const meter = newMeter();

interface Outcome {
  id: string;
  title: string;
  tokens: number;
  cost_usd: number;
  analysis?: unknown;
  dropped: string[];
  skipped?: string;
}
const outcomes: Outcome[] = [];
let failed = 0;
let failuresInRow = 0;
let done = 0;

async function handle(d: Decision): Promise<void> {
  const outcome: Outcome = { id: d.id, title: d.title, tokens: 0, cost_usd: 0, dropped: [] };
  const send: Send = async (request, parse) => {
    const { answers } = await runRequests([request], parse, {
      cacheDir,
      ask,
      run: {
        maxUsd: maxCostUsd,
        // The checker reads whole documents, so the reserve goes by the request's own size (the
        // local login reports no price beforehand).
        estimateUsd: judge === 'fake' ? () => 0 : estimateCostUsd,
        meter,
      },
      log: (l) => l.includes('skipped') && console.log(l),
    });
    if (answers[0] === undefined) {
      failed++;
      if (++failuresInRow >= 3) throw new Error('three failed requests in a row');
      return undefined;
    }
    failuresInRow = 0;
    // Also for a cached answer, so that the report says what the decision costs.
    const entry = JSON.parse(
      readFileSync(resolve(cacheDir, `${requestKey(request)}.json`), 'utf8'),
    ) as { tokens: number; cost_usd: number };
    outcome.tokens += entry.tokens;
    outcome.cost_usd += entry.cost_usd;
    return answers[0];
  };

  const material = await decisionMaterial(
    d,
    data.linked.get(d.id) ?? [],
    fetchText,
    data.governing.get(d.term) ?? new Set(),
    (dokId) => chamberProtocolParagraphs(dokId, { root, offline: args.offline }),
  );
  if ('missing' in material) {
    outcome.skipped = `no text for ${material.missing.join(', ')}`;
    outcomes.push(outcome);
    return;
  }
  const attempt = await writeAnalysisFor(material, send, models);
  if (!attempt) return;
  outcome.analysis = attempt.analysis;
  outcome.dropped = attempt.dropped;
  outcomes.push(outcome);
  done++;
  if (args['no-write']) return;
  const path = textPath(root, d);
  mkdirSync(dirname(path), { recursive: true });
  // Read again: the headline writer may have written the file since the run started.
  const before = existsSync(path)
    ? decisionTextSchema.parse(JSON.parse(readFileSync(path, 'utf8')))
    : { id: d.id };
  writeJsonAtomic(path, decisionTextSchema.parse({ ...before, analysis: attempt.analysis }));
}

type Status = 'complete' | 'incomplete' | 'budget_exceeded' | 'failed';
let status: Status = 'failed';
/** Also written after each decision, so a run cut off by a time limit leaves what it spent. */
function writeSummary(current: Status): void {
  if (!args['summary-out']) return;
  writeStepSummary(resolve(args['summary-out']), {
    status: current,
    cost_usd: meter.spentUsd,
    sent: meter.sent,
    cached: meter.cached,
    skipped: failed + outcomes.filter((o) => o.skipped).length,
    total: todo.length,
    remaining: todo.length - done,
  });
}

try {
  let next = 0;
  let stopped = false;
  const worker = async () => {
    while (!stopped && next < todo.length) {
      try {
        await handle(todo[next++]!);
      } catch (err) {
        stopped = true;
        throw err;
      }
      writeSummary('incomplete');
    }
  };
  await Promise.all(Array.from({ length: Number(args.concurrency) }, worker));
  status = done === todo.length ? 'complete' : 'incomplete';
} catch (err) {
  if (!(err instanceof CapReachedError)) throw err;
  status = 'budget_exceeded';
  console.log(err.message);
} finally {
  for (const o of outcomes) {
    console.log(
      `  ${o.id}: ${o.skipped ?? `${o.tokens} tokens, $${o.cost_usd.toFixed(3)}, ${o.dropped.length} left out`}`,
    );
  }
  console.log(
    `${done} written${args['no-write'] ? ' (not saved)' : ''}, ${todo.length - done} not, ` +
      `${failed} failed requests; this run ${meter.sent} calls, ${meter.cached} cached, ` +
      `$${meter.spentUsd.toFixed(3)}`,
  );
  if (args.report) writeJsonAtomic(resolve(args.report), outcomes);
  writeSummary(status);
}
