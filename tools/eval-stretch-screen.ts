/**
 * Runs the real stretch screen (tools/lib/analysis/stretch-screen.ts) over the labelled perspective
 * sides and effects items of PR #603 (tools/stretch-screen-eval/pr603.json.gz) and counts what it
 * keeps (hemsida-lhcx). Labels: `remove` (the reviewer blocked on it, or the bead names it),
 * `minor` (a smaller stretch), `keep` (not faulted). Cases are split in `tune` (the first review
 * half, used while writing the screen's instructions) and `held` (the rest).
 *
 *   node --experimental-strip-types tools/eval-stretch-screen.ts [--judge claude|fake]
 *     [--model M] [--split tune|held] [--max-cost <usd>] [--concurrency N] [--out <report.json>]
 *
 * `claude` uses the local subscription login.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { DEFAULT_SCREEN_MODEL } from './lib/analysis/ideology-screen.ts';
import {
  applyStretchScreen,
  renderStretchPrompt,
  STRETCH_SCREEN_INSTRUCTIONS,
  stretchDropReason,
  stretchItems,
  stretchProblems,
  stretchScreenJudge,
  unflattenStretch,
  type StretchInput,
  type StretchKey,
} from './lib/analysis/stretch-screen.ts';

type Label = 'remove' | 'minor' | 'keep';
type Case = StretchInput & {
  id: string;
  split: 'tune' | 'held';
  material: string;
  labels: Partial<Record<StretchKey, Label>>;
};

const toolsDir = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: {
    judge: { type: 'string', default: 'claude' },
    model: { type: 'string', default: DEFAULT_SCREEN_MODEL },
    split: { type: 'string' },
    'max-cost': { type: 'string', default: '4' },
    concurrency: { type: 'string', default: '4' },
    out: { type: 'string' },
  },
});
const maxCost = Number(values['max-cost']);
if (!Number.isFinite(maxCost) || maxCost <= 0) throw new Error('--max-cost must be positive');

const all = (
  JSON.parse(
    gunzipSync(readFileSync(resolve(toolsDir, 'stretch-screen-eval/pr603.json.gz'))).toString(),
  ) as { cases: Case[] }
).cases;
const cases = all.filter((c) => !values.split || c.split === values.split);
const judge = stretchScreenJudge.createJudge(values.judge!, values.model!);

let spent = 0;
interface Row {
  id: string;
  split: string;
  key: string;
  label: Label;
  /** The screen's own verdict. */
  kept: boolean;
  /** Still shown after the pair rules (a promise side falls with its partner). */
  shown: boolean;
  why?: string;
}
const rows: Row[] = [];
const queue = [...cases];
const skipped: string[] = [];

async function worker(): Promise<void> {
  for (let c = queue.shift(); c !== undefined; c = queue.shift()) {
    if (spent >= maxCost) {
      skipped.push(c.id);
      continue;
    }
    const prompt = renderStretchPrompt(c.material, c);
    let raw;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const res = await judge.judge({
        instructions: STRETCH_SCREEN_INSTRUCTIONS,
        context: { prompt },
      });
      spent += res.cost_usd ?? 0;
      raw = unflattenStretch(res.output);
      if (stretchProblems(raw, c).length === 0) break;
    }
    const left = stretchItems(applyStretchScreen(c, raw!));
    const leftTexts = new Set(Object.values(left).map((t) => t.split('\n')[0]));
    for (const [key, text] of Object.entries(stretchItems(c)) as [StretchKey, string][]) {
      const why = stretchDropReason(raw![key]);
      rows.push({
        id: c.id,
        split: c.split,
        key,
        label: c.labels[key]!,
        kept: why === undefined,
        shown: leftTexts.has(text.split('\n')[0]),
        why,
      });
    }
  }
}
await Promise.all(Array.from({ length: Number(values.concurrency) }, worker));
rows.sort((a, b) => `${a.id} ${a.key}`.localeCompare(`${b.id} ${b.key}`));

for (const r of rows) {
  if ((r.label === 'keep') !== r.shown) {
    console.log(
      `${r.shown ? 'WRONGLY KEPT' : 'lost'} [${r.label}/${r.split}] ${r.id} ${r.key} ${r.why ?? '(with its pair)'}`,
    );
  }
}
const count = (of: Row[]) =>
  Object.fromEntries(
    (['remove', 'minor', 'keep'] as const).map((l) => {
      const m = of.filter((r) => r.label === l);
      return [l, `${m.filter((r) => r.shown).length} shown of ${m.length}`];
    }),
  );
const summary = Object.fromEntries(
  ['tune', 'held'].map((s) => [s, count(rows.filter((r) => r.split === s))]),
);
console.log(JSON.stringify({ model: values.model, ...summary, cost_usd: spent, skipped }));
if (values.out) {
  mkdirSync(dirname(resolve(values.out)), { recursive: true });
  writeFileSync(values.out, `${JSON.stringify({ summary, cost_usd: spent, rows }, null, 2)}\n`);
}
