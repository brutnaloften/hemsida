/**
 * Runs the real ideology screen (tools/lib/analysis/ideology-screen.ts) over the labelled readings
 * of PR #603 (tools/ideology-screen-eval/pr603.json) and counts what it keeps (hemsida-1xlm).
 * Labels: `remove` (the reviewer blocked on it), `minor` (generic, dropped as well), `keep`.
 *
 *   node --experimental-strip-types tools/eval-ideology-screen.ts [--judge claude|fake]
 *     [--model M] [--max-cost <usd>] [--concurrency N] [--out <report.json>]
 *
 * `claude` uses the local subscription login.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  DEFAULT_SCREEN_MODEL,
  dropReason,
  IDEOLOGY_SCREEN_INSTRUCTIONS,
  ideologyScreenJudge,
  renderScreenPrompt,
  screenProblems,
  unflattenScreen,
  type ScreenInput,
} from './lib/analysis/ideology-screen.ts';
import { IDEOLOGIES } from './lib/schema.ts';

type Label = 'remove' | 'minor' | 'keep';
type Case = ScreenInput & { id: string; labels: Record<string, Label> };

const toolsDir = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: {
    judge: { type: 'string', default: 'claude' },
    model: { type: 'string', default: DEFAULT_SCREEN_MODEL },
    'max-cost': { type: 'string', default: '2' },
    concurrency: { type: 'string', default: '4' },
    out: { type: 'string' },
  },
});
const maxCost = Number(values['max-cost']);
if (!Number.isFinite(maxCost) || maxCost <= 0) throw new Error('--max-cost must be positive');

const { cases } = JSON.parse(
  readFileSync(resolve(toolsDir, 'ideology-screen-eval/pr603.json'), 'utf8'),
) as { cases: Case[] };
const judge = ideologyScreenJudge.createJudge(values.judge!, values.model!);

let spent = 0;
const rows: { id: string; tradition: string; label: Label; kept: boolean; why?: string }[] = [];
const queue = [...cases];
const skipped: string[] = [];

async function worker(): Promise<void> {
  for (let c = queue.shift(); c; c = queue.shift()) {
    if (spent >= maxCost) {
      skipped.push(c.id);
      continue;
    }
    const prompt = renderScreenPrompt(c);
    let raw;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const res = await judge.judge({
        instructions: IDEOLOGY_SCREEN_INSTRUCTIONS,
        context: { prompt },
      });
      spent += res.cost_usd ?? 0;
      raw = unflattenScreen(res.output);
      if (screenProblems(raw, c.ideology).length === 0) break;
    }
    for (const k of IDEOLOGIES) {
      const text = c.ideology[k];
      if (text === undefined) continue;
      const why = dropReason(text, raw![k]);
      rows.push({ id: c.id, tradition: k, label: c.labels[k]!, kept: why === undefined, why });
    }
  }
}
await Promise.all(Array.from({ length: Number(values.concurrency) }, worker));
rows.sort((a, b) => `${a.id} ${a.tradition}`.localeCompare(`${b.id} ${b.tradition}`));

for (const r of rows) {
  if ((r.label === 'keep') !== r.kept) {
    console.log(
      `${r.kept ? 'WRONGLY KEPT' : 'lost'} [${r.label}] ${r.id} ${r.tradition} ${r.why ?? ''}`,
    );
  }
}
const summary = Object.fromEntries(
  (['remove', 'minor', 'keep'] as const).map((l) => {
    const of = rows.filter((r) => r.label === l);
    return [l, `${of.filter((r) => r.kept).length} kept of ${of.length}`];
  }),
);
console.log(JSON.stringify({ model: values.model, ...summary, cost_usd: spent, skipped }));
if (values.out) {
  mkdirSync(dirname(resolve(values.out)), { recursive: true });
  writeFileSync(values.out, `${JSON.stringify({ summary, cost_usd: spent, rows }, null, 2)}\n`);
}
