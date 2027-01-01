/**
 * Headlines for decisions, in present and past tense (hemsida-5l60.11).
 *
 *   node --experimental-strip-types tools/write-decision-texts.ts --dry-run     plan only
 *   node --experimental-strip-types tools/write-decision-texts.ts               all that need one
 *   node --experimental-strip-types tools/write-decision-texts.ts --ids <id,...>
 *
 * Writes `headline` into src/data/<term>/decision-texts/<id>.json for the decisions linked to a
 * promise, and those with a stored text, that have none written from their current facts
 * (`decisionTextBasis`), newest decision first. The weekly pipeline runs it with `--limit`. The answer is
 * checked in code (tools/lib/decision-texts/checks.ts) and then by a second model (--check-model,
 * Sonnet: does the decision support it?); a refused one is asked for once more and then left
 * without a headline, as is one whose check fails or does not fit under the cap. --judge claude (default) runs on the local subscription login and refuses
 * ANTHROPIC_API_KEY; `api` is billed and for CI only (--ci-api-billing); `fake` is offline.
 * --max-cost (USD, default 10) caps what this run spends. Answers are cached in
 * tools/out/decision-text-cache, so a run resumes. Other options: --term, --ids-file <f.json>,
 * --limit <n> (decisions a call is spent on, or written), --force (ignore current texts), --feedback <f.json> (write these again, each with a
 * reader's objection), --model, --concurrency, --no-write,
 * --report <f.json> (every answer and refusal), --summary-out, --root.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { priceForModel } from './lib/api-billing.ts';
import { loadDecisionData, textPath } from './lib/decision-texts/data.ts';
import { fakeAsk } from './lib/decision-texts/prompt.ts';
import { checkedHeadline, type Attempt, type Send } from './lib/decision-texts/write.ts';
import { writeJsonAtomic } from './lib/json.ts';
import {
  apiAsk,
  cacheUsage,
  CapReachedError,
  claudeAsk,
  estimateCostUsd,
  newMeter,
  runRequests,
} from './lib/match/model.ts';
import { writeStepSummary } from './lib/run-budget.ts';
import { decisionTextBasis, decisionTextSchema, type Decision } from './lib/schema.ts';

const { values: args } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
    term: { type: 'string' },
    ids: { type: 'string' },
    'ids-file': { type: 'string' },
    limit: { type: 'string' },
    force: { type: 'boolean', default: false },
    feedback: { type: 'string' },
    judge: { type: 'string', default: 'claude' },
    'ci-api-billing': { type: 'boolean', default: false },
    model: { type: 'string' },
    'check-model': { type: 'string' },
    concurrency: { type: 'string', default: '3' },
    'max-cost': { type: 'string', default: '10' },
    'no-write': { type: 'boolean', default: false },
    report: { type: 'string' },
    'summary-out': { type: 'string' },
    root: { type: 'string' },
  },
});
const root = resolve(args.root ?? resolve(dirname(fileURLToPath(import.meta.url)), '..'));
const judge = args.judge!;
if (!['claude', 'api', 'fake'].includes(judge)) throw new Error(`unknown judge kind: ${judge}`);
const model = args.model ?? (judge === 'api' ? 'claude-sonnet-5-5' : 'sonnet');
const checkModel = args['check-model'] ?? (judge === 'api' ? 'claude-sonnet-5-5' : 'sonnet');
const maxCostUsd = Number(args['max-cost']);
if (!(maxCostUsd >= 0)) throw new Error('--max-cost must not be negative');

const { decisions, linked, texts } = loadDecisionData(root);
const listed = [
  ...(args.ids?.split(',') ?? []),
  ...((args['ids-file'] ? JSON.parse(readFileSync(args['ids-file'], 'utf8')) : []) as string[]),
];
const known = new Set(decisions.map((d) => d.id));
/** A reader's objections to committed headlines: {"<id>": "<reason>"}. Those are written again. */
const feedback: Record<string, string> = args.feedback
  ? JSON.parse(readFileSync(args.feedback, 'utf8'))
  : {};
for (const id of Object.keys(feedback)) {
  if (!texts.get(id)?.headline) throw new Error(`no headline to object to for ${id}`);
  listed.push(id);
}
for (const id of listed) if (!known.has(id)) throw new Error(`no decision ${id}`);
const selected = decisions
  // A vote without a betänkande has a fixed title that already says what it is about.
  .filter(
    (d) =>
      !d.chamber_vote &&
      (listed.length ? listed.includes(d.id) : linked.has(d.id) || texts.has(d.id)) &&
      (!args.term || d.term === args.term),
  )
  // Newest first, so that `--limit` and the cost cap leave the oldest for later.
  .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
const stale = selected.filter(
  (d) =>
    args.force || d.id in feedback || texts.get(d.id)?.headline?.basis !== decisionTextBasis(d),
);
const limit = args.limit ? Number(args.limit) : Infinity;
console.log(
  `${decisions.length} decisions, ${linked.size} linked to a promise, ${selected.length} selected, ` +
    `${stale.length} without a current headline, ${Math.min(limit, stale.length)} to write`,
);
if (args['dry-run']) {
  for (const d of stale.slice(0, limit)) console.log(`  ${d.id}  ${d.title}`);
  process.exit(0);
}

if (judge === 'api') [model, checkModel].forEach(priceForModel);
const ask =
  judge === 'api'
    ? apiAsk({ flag: args['ci-api-billing']! })
    : judge === 'fake'
      ? fakeAsk()
      : claudeAsk();
const cacheDir = resolve(root, 'tools/out/decision-text-cache');
const meter = newMeter();

type Outcome = Attempt & { id: string; title: string };
const outcomes = new Map<string, Outcome>();
let skipped = 0;
/** Decisions that count against `--limit`: all but those refused again from the cache alone. */
let used = 0;
let failuresInRow = 0;

const send: Send = async (request, parse) => {
  const { answers } = await runRequests([request], parse, {
    cacheDir,
    ask,
    run: { maxUsd: maxCostUsd, estimateUsd: judge === 'api' ? estimateCostUsd : () => 0, meter },
    // Not the progress line of a single request.
    log: (l) => l.includes('skipped') && console.log(l),
  });
  if (answers[0] === undefined) {
    skipped++;
    if (++failuresInRow >= 3) throw new Error('three failed requests in a row');
  } else failuresInRow = 0;
  return answers[0];
};

async function handle(d: Decision): Promise<void> {
  const reason = feedback[d.id];
  const before = meter.sent;
  // Counted before the calls, so that concurrent workers do not pass the limit.
  used++;
  const attempt = await checkedHeadline(
    d,
    send,
    { write: model, check: checkModel },
    reason ? { headline: texts.get(d.id)!.headline!, reasons: [reason] } : undefined,
  );
  if (!attempt) return;
  outcomes.set(d.id, { id: d.id, title: d.title, ...attempt });
  if (attempt.reasons.length > 0 && meter.sent === before) used--;
  if (attempt.reasons.length > 0 || args['no-write']) return;
  const path = textPath(root, d);
  mkdirSync(dirname(path), { recursive: true });
  writeJsonAtomic(
    path,
    decisionTextSchema.parse({
      ...texts.get(d.id),
      id: d.id,
      headline: { ...attempt.headline, basis: decisionTextBasis(d), model },
    }),
  );
}

type Status = 'complete' | 'incomplete' | 'budget_exceeded' | 'failed';
let status: Status = 'failed';
/** Also written after each decision, so a run cut off by a time limit leaves what it spent. */
function writeSummary(current: Status): void {
  if (!args['summary-out']) return;
  const total = Math.min(limit, stale.length);
  writeStepSummary(resolve(args['summary-out']), {
    status: current,
    cost_usd: meter.spentUsd,
    sent: meter.sent,
    cached: meter.cached,
    skipped,
    total,
    remaining: Math.max(0, total - outcomes.size),
  });
}

try {
  let next = 0;
  let stopped = false;
  const worker = async () => {
    while (!stopped && next < stale.length && used < limit) {
      try {
        await handle(stale[next++]!);
      } catch (err) {
        stopped = true;
        throw err;
      }
      writeSummary('incomplete');
    }
  };
  await Promise.all(Array.from({ length: Number(args.concurrency) }, worker));
  status = skipped > 0 ? 'incomplete' : 'complete';
} catch (err) {
  if (!(err instanceof CapReachedError)) throw err;
  status = 'budget_exceeded';
  console.log(err.message);
} finally {
  const all = [...outcomes.values()];
  const dropped = all.filter((o) => o.reasons.length > 0);
  console.log(
    `${all.length - dropped.length} written${args['no-write'] ? ' (not saved)' : ''}, ` +
      `${all.filter((o) => o.retried).length} retried, ${dropped.length} left without a headline, ` +
      `${skipped} failed requests; this run ${meter.sent} calls, ${meter.cached} cached, ` +
      `$${meter.spentUsd.toFixed(3)}`,
  );
  for (const o of dropped) console.log(`  refused ${o.id}: ${o.reasons.join('; ')}`);
  if (dropped.length > 0 && process.env.GITHUB_ACTIONS) {
    console.log(
      `::warning::${dropped.length} decision headline(s) refused: ${dropped.map((o) => o.id).join(', ')}`,
    );
  }
  for (const [m, u] of Object.entries(cacheUsage(cacheDir))) {
    console.log(
      `cache total ${m}: ${u.calls} calls, ${u.tokens} tokens, $${u.cost_usd.toFixed(3)}`,
    );
  }
  if (args.report) writeJsonAtomic(resolve(args.report), all);
  writeSummary(status);
}
