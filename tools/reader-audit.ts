/**
 * First-time reader audit (hemsida-arm7): a model reads built promise pages (and their Analys
 * pages) as a visitor who knows nothing and reports what would make a reader stop. An experiment,
 * not wired into CI.
 *
 *   node --experimental-strip-types tools/reader-audit.ts --dist dist
 *     (--ids <id,...> | --sample <n> [--seed <s>] [--exclude <id,...>])
 *     [--visit-date YYYY-MM-DD] [--judge claude|fake] [--model M] [--max-cost 8]
 *     [--concurrency 3] [--out report.json] [--text-out report.txt]
 *
 * Build the site first (`pnpm build`). `claude` uses the local subscription login and refuses to
 * run with ANTHROPIC_API_KEY set. `--max-cost` is an overall cap, checked before every call.
 */
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  auditPages,
  DEFAULT_READER_MODEL,
  readerJudge,
  readPages,
  renderReport,
} from './lib/reader-audit.ts';

const { values } = parseArgs({
  options: {
    dist: { type: 'string', default: 'dist' },
    ids: { type: 'string' },
    sample: { type: 'string' },
    seed: { type: 'string', default: '1' },
    exclude: { type: 'string' },
    'visit-date': { type: 'string', default: new Date().toISOString().slice(0, 10) },
    judge: { type: 'string', default: 'claude' },
    model: { type: 'string', default: DEFAULT_READER_MODEL },
    'max-cost': { type: 'string', default: '8' },
    concurrency: { type: 'string', default: '3' },
    out: { type: 'string' },
    'text-out': { type: 'string' },
  },
});
const maxCost = Number(values['max-cost']);
if (!Number.isFinite(maxCost) || maxCost <= 0) throw new Error('--max-cost must be positive');

/** Deterministic sample: a seeded shuffle (mulberry32) of the sorted ids. */
function sample(ids: string[], n: number, seed: number): string[] {
  let a = seed >>> 0;
  const rand = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const xs = [...ids].sort();
  for (let i = xs.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [xs[i], xs[j]] = [xs[j]!, xs[i]!];
  }
  return xs.slice(0, n);
}

let ids: string[];
if (values.ids) ids = values.ids.split(',').filter(Boolean);
else if (values.sample) {
  const exclude = new Set((values.exclude ?? '').split(',').filter(Boolean));
  const all = readdirSync(join(values.dist!, 'lofte'), { withFileTypes: true })
    .filter((d) => d.isDirectory() && !exclude.has(d.name))
    .map((d) => d.name);
  ids = sample(all, Number(values.sample), Number(values.seed));
} else throw new Error('give --ids or --sample');

const judge = readerJudge.createJudge(values.judge!, values.model!);
const targets = ids.map((id) => ({
  pages: readPages(values.dist!, id),
  visitDate: values['visit-date']!,
}));
const { rows, spent } = await auditPages(targets, judge, {
  maxCost,
  concurrency: Number(values.concurrency),
  log: (s) => console.error(s),
});
const report = { model: values.model, judge: values.judge, spent_usd: spent, rows };
if (values.out) writeFileSync(values.out, JSON.stringify(report, null, 2) + '\n');
const text = renderReport(rows);
if (values['text-out']) writeFileSync(values['text-out'], text);
else console.log(text);
console.error(`${rows.length} page(s), spent $${spent.toFixed(2)} of $${maxCost}`);
