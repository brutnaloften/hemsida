/**
 * Headline and running text for the "Lovat förut" cards (hemsida-gx7d.8).
 *
 *   node --experimental-strip-types tools/write-card-analysis.ts --dry-run          plan only
 *   node --experimental-strip-types tools/write-card-analysis.ts --ids <id,...>     these cards
 *   node --experimental-strip-types tools/write-card-analysis.ts --stale-only       rewrite changed ones
 *
 * One call (Opus) writes the card from the committed data and the whole government agreements, a
 * second one (Sonnet, --check-model) checks every sentence; a rejected text is rewritten, at most twice, and then
 * dropped. --feedback <f.json> rewrites committed texts that a reader objects to, --recheck runs the
 * checker over every committed text and rewrites what fails. --judge claude
 * (default) runs on the local subscription login and refuses ANTHROPIC_API_KEY; `api` is billed and
 * for CI only (--ci-api-billing); `fake` is offline. --max-cost (USD) caps what this run spends.
 * Cached in tools/out/card-analysis-cache and resumable. A card is written again only when its input
 * hash changes; --stale-only limits that to cards already tried. Writes
 * src/data/promised-before-analysis.json (what the site shows) and
 * tools/promised-before-analysis-record.json (hash and outcome per card, with the reasons of a drop).
 * Other options: --ids-file <f.json>, --model, --concurrency, --docs-dir (default tools/out),
 * --fetch-docs (download and extract a missing agreement, needs pypdf), --summary-out, --root.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { priceForModel } from './lib/api-billing.ts';
import { documentText } from './lib/card-analysis/documents.ts';
import { cardMaterial, loadData, type CardMaterial } from './lib/card-analysis/material.ts';
import {
  cardInput,
  checkRequest,
  deterministicFailures,
  fakeAsk,
  parseCheck,
  parseDraft,
  writeRequest,
  type Draft,
  type Failure,
} from './lib/card-analysis/prompt.ts';
import {
  apiAsk,
  cacheUsage,
  CapReachedError,
  claudeAsk,
  estimateCostUsd,
  newMeter,
  runRequests,
  type Request,
} from './lib/match/model.ts';
import { writeStepSummary } from './lib/run-budget.ts';

const { values: args } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
    ids: { type: 'string' },
    'ids-file': { type: 'string' },
    feedback: { type: 'string' },
    recheck: { type: 'boolean', default: false },
    'stale-only': { type: 'boolean', default: false },
    judge: { type: 'string', default: 'claude' },
    'ci-api-billing': { type: 'boolean', default: false },
    model: { type: 'string' },
    'check-model': { type: 'string' },
    concurrency: { type: 'string', default: '3' },
    'max-cost': { type: 'string', default: '10' },
    'docs-dir': { type: 'string' },
    'fetch-docs': { type: 'boolean', default: false },
    'summary-out': { type: 'string' },
    root: { type: 'string' },
  },
});
const root = resolve(args.root ?? resolve(dirname(fileURLToPath(import.meta.url)), '..'));
const judge = args.judge!;
if (!['claude', 'api', 'fake'].includes(judge)) throw new Error(`unknown judge kind: ${judge}`);
const model = args.model ?? (judge === 'api' ? 'claude-opus-5-5' : 'opus');
const checkModel = args['check-model'] ?? (judge === 'api' ? 'claude-sonnet-5-5' : 'sonnet');
const maxCostUsd = Number(args['max-cost']);
if (!(maxCostUsd >= 0)) throw new Error('--max-cost must not be negative');

const TEXTS = 'src/data/promised-before-analysis.json';
const RECORD = 'tools/promised-before-analysis-record.json';
const read = <T>(path: string, fallback: T): T =>
  existsSync(resolve(root, path))
    ? JSON.parse(readFileSync(resolve(root, path), 'utf8'))
    : fallback;

type Outcome =
  /** `note` marks a text entered by hand: it is checked and reported; only --feedback rewrites it. */
  | { input: string; status: 'written' | 'no_conclusion'; note?: string }
  | { input: string; status: 'dropped'; rejected: Failure[] };
const texts = read<Record<string, { headline: string; text: string }>>(TEXTS, {});
const record = read<Record<string, Outcome>>(RECORD, {});

const data = loadData(root);
const listed = [
  ...(args.ids?.split(',') ?? []),
  ...(args['ids-file'] ? JSON.parse(readFileSync(args['ids-file'], 'utf8')) : []),
] as string[];
/** Objections to committed texts, from a reader: {"<id>": [{"sentence": ..., "reason": ...}]}. */
const feedback: Record<string, Failure[]> = args.feedback
  ? JSON.parse(readFileSync(args.feedback, 'utf8'))
  : {};
for (const id of Object.keys(feedback)) {
  if (!texts[id]) throw new Error(`no text to object to for ${id}`);
  listed.push(id);
}
for (const id of listed) if (!(id in data.cards)) throw new Error(`no card for ${id}`);
const cards = Object.keys(data.cards).map((id) => {
  const material = cardMaterial(data, id);
  return { material, input: cardInput(material) };
});
const changed = cards.filter(({ material: { id }, input }) => record[id]?.input !== input);
const pending = cards
  .filter(
    (c) =>
      c.material.id in feedback ||
      (args.recheck ? c.material.id in texts || changed.includes(c) : changed.includes(c)),
  )
  .filter(
    ({ material: { id } }) =>
      (!listed.length || listed.includes(id)) && (!args['stale-only'] || id in record),
  );
/** Cards that are gone, and their texts with them. */
const gone = [...new Set([...Object.keys(record), ...Object.keys(texts)])].filter(
  (id) => !(id in data.cards),
);
console.log(
  `${cards.length} cards, ${changed.length} without a current answer, ${pending.length} to write` +
    `${gone.length ? `, ${gone.length} gone` : ''}`,
);
if (args['dry-run']) {
  for (const c of pending) console.log(`  ${c.material.id}`);
  process.exit(0);
}

if (judge === 'api') [model, checkModel].forEach(priceForModel);
const meter = newMeter();
const summary = (status: 'complete' | 'budget_exceeded' | 'failed', skipped: number) => {
  if (!args['summary-out']) return;
  const { sent, cached, spentUsd } = meter;
  writeStepSummary(resolve(args['summary-out']), {
    status,
    cost_usd: spentUsd,
    sent,
    cached,
    skipped,
  });
};

const docsDir = resolve(args['docs-dir'] ?? resolve(root, 'tools/out'));
const docs = new Map<string, string>();
// Every agreement, whole: the same prefix for every card.
for (const id of new Set(data.terms.flatMap((t) => t.agreements ?? []))) {
  if (!pending.length) break;
  const source = data.sources.get(id);
  if (!source) throw new Error(`unknown source: ${id}`);
  const text = await documentText(source, docsDir, {
    fetch: args['fetch-docs']!,
    log: console.log,
  });
  if (text) docs.set(id, text);
}
// Without the whole document no "nämns inte" can be checked, so the card waits.
const ready = pending.filter(() =>
  data.terms.every((t) => (t.agreements ?? []).every((a) => docs.has(a))),
);
if (ready.length < pending.length) {
  console.log(
    `${pending.length - ready.length} cards skipped for a missing agreement text (--fetch-docs, or --docs-dir)`,
  );
}

const cacheDir = resolve(root, 'tools/out/card-analysis-cache');
const ask =
  judge === 'api'
    ? apiAsk({ flag: args['ci-api-billing']! })
    : judge === 'fake'
      ? fakeAsk()
      : claudeAsk();
/** One phase over some cards; a failed request leaves its card out, for a re-run. */
async function phase<C, T>(
  items: C[],
  request: (c: C) => Request,
  parse: (c: C, output: unknown) => T,
): Promise<[C, T][]> {
  if (!items.length) return [];
  const { answers } = await runRequests(
    items.map(request),
    // Parsed here, so that an unusable answer is not cached and a re-run asks again.
    (output, i) => parse(items[i]!, output),
    {
      cacheDir,
      ask,
      concurrency: Number(args.concurrency),
      run: {
        maxUsd: maxCostUsd,
        estimateUsd: judge === 'api' ? estimateCostUsd : () => 0,
        meter,
      },
      log: (l) => console.log(l),
    },
  );
  return items.flatMap((c, i): [C, T][] => (answers[i] === undefined ? [] : [[c, answers[i]!]]));
}

type Card = (typeof cards)[number];
const done = new Map<string, { input: string; outcome: Outcome; draft?: Draft }>();
const settle = (c: Card, outcome: Outcome, draft?: Draft) =>
  done.set(c.material.id, { input: c.input, outcome, draft });

type Rejected = { draft: Draft; failures: Failure[] };

/** Everything wrong with some drafts, by the rules in code and by the checking model. */
const check = <C extends Card & { draft: Draft }>(items: C[]): Promise<[C, Failure[]][]> =>
  phase(
    items,
    (c) => checkRequest(c.material, docs, c.draft, checkModel),
    (c, output) => [
      ...deterministicFailures(c.material as CardMaterial, docs, c.draft),
      ...parseCheck(c.draft, output),
    ],
  );

/** Writes (or rewrites) and checks; returns what was rejected. */
async function round(
  items: (Card & { rejected?: Rejected & { final?: boolean } })[],
  lenient: boolean,
): Promise<(Card & Rejected)[]> {
  const drafts = await phase(
    items,
    (c) => writeRequest(c.material, docs, model, c.rejected),
    (_c, output) => parseDraft(output),
  );
  const written: (Card & { draft: Draft })[] = [];
  for (const [c, draft] of drafts) {
    if (draft.conclusion) written.push({ ...c, draft });
    else settle(c, { input: c.input, status: 'no_conclusion' });
  }
  const checked = await check(written);
  return checked.flatMap(([c, failures]) => {
    // A rewrite that is true and clear is kept, whatever it could have left out.
    if (lenient ? failures.some((f) => !f.style) : failures.length) return [{ ...c, failures }];
    settle(c, { input: c.input, status: 'written' }, c.draft);
    return [];
  });
}

try {
  // The first attempt, then at most two rewrites; a rewrite may keep a detail the point does not need.
  const rewrites = 2;
  const committed = (c: Card): Draft => ({ conclusion: true, ...texts[c.material.id]! });
  let items: Parameters<typeof round>[0] = [];
  const toCheck: (Card & { draft: Draft })[] = [];
  for (const c of ready) {
    const { id } = c.material;
    if (id in feedback) {
      items.push({ ...c, rejected: { draft: committed(c), failures: feedback[id]! } });
    } else if (id in texts && (args.recheck || 'note' in (record[id] ?? {}))) {
      toCheck.push({ ...c, draft: committed(c) });
    } else {
      items.push(c);
    }
  }
  // The committed texts first (--recheck, and every hand-entered one): only those found wrong are
  // written again, and a hand-entered one never is.
  for (const [c, failures] of await check(toCheck)) {
    const before = record[c.material.id];
    const note = before && 'note' in before ? before.note : undefined;
    const wrong = failures.filter((f) => !f.style);
    if (wrong.length) {
      console.log(`failed the re-check: ${c.material.id}${note ? ' (hand-entered, kept)' : ''}`);
      for (const f of wrong) console.log(`  "${f.sentence}": ${f.reason}`);
    }
    if (wrong.length && !note) {
      items.push({ ...c, rejected: { draft: c.draft, failures: wrong } });
    } else {
      settle(c, { input: c.input, status: 'written', ...(note ? { note } : {}) }, c.draft);
    }
  }
  for (let attempt = 0; attempt <= rewrites; attempt++) {
    const rejected = await round(items, attempt > 0);
    for (const r of rejected) {
      console.log(`${attempt < rewrites ? 'rewriting' : 'dropped'} ${r.material.id}`);
      for (const f of r.failures) console.log(`  "${f.sentence}": ${f.reason}`);
      if (attempt === rewrites) {
        settle(r, { input: r.input, status: 'dropped', rejected: r.failures });
      }
    }
    items = rejected.map((r) => ({
      ...r,
      rejected: { draft: r.draft, failures: r.failures, final: attempt === rewrites - 1 },
    }));
    if (attempt === rewrites) break;
  }
} catch (err) {
  if (!(err instanceof CapReachedError)) {
    summary('failed', 0);
    throw err;
  }
  console.log(`${err.message}; no file written, a re-run goes on from the cache`);
  summary('budget_exceeded', 0);
  process.exit(0);
}

for (const id of gone) {
  delete record[id];
  delete texts[id];
}
for (const [id, { outcome, draft }] of done) {
  record[id] = outcome;
  if (draft) texts[id] = { headline: draft.headline, text: draft.text };
  else delete texts[id];
}
const sorted = <T>(o: Record<string, T>) =>
  Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
const write = (path: string, value: unknown) =>
  writeFileSync(resolve(root, path), `${JSON.stringify(value, null, 2)}\n`);
write(TEXTS, sorted(texts));
write(RECORD, sorted(record));
const skipped = ready.length - done.size;
summary('complete', skipped);
const count = (status: Outcome['status']) =>
  [...done.values()].filter((d) => d.outcome.status === status).length;
console.log(
  `${count('written')} written, ${count('no_conclusion')} without a conclusion, ` +
    `${count('dropped')} dropped, ${skipped} failed (re-run to retry)`,
);
console.log(`this run: ${meter.sent} calls, $${meter.spentUsd.toFixed(2)} list price`);
for (const [m, u] of Object.entries(cacheUsage(cacheDir))) {
  console.log(
    `${m} in the cache: ${u.calls} calls, ${u.tokens} tokens, $${u.cost_usd.toFixed(2)} list price`,
  );
}
