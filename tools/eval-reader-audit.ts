/**
 * Runs the first-time reader audit (tools/lib/reader-audit.ts) on the exam and control pages of
 * tools/reader-audit-eval/cases.json and prints each page's findings next to its grading keys,
 * for grading by hand (hemsida-arm7). Each build named in cases.json must be built first:
 *
 *   git worktree add --detach <builds-dir>/<name> <ref> && (cd <builds-dir>/<name> &&
 *     pnpm install --frozen-lockfile --ignore-scripts && pnpm build)
 *
 *   node --experimental-strip-types tools/eval-reader-audit.ts --builds-dir <dir>
 *     [--set exam,control,tuning] [--runs 1] [--judge claude|fake] [--model M] [--max-cost 8]
 *     [--concurrency 3] [--out report.json] [--text-out report.txt]
 *
 * `--builds-dir` holds one directory per build name with its `dist/`; the name `head` may instead
 * be given as `--head-dist dist`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  auditPages,
  DEFAULT_READER_MODEL,
  readerJudge,
  readPages,
  renderReport,
  type AuditTarget,
} from './lib/reader-audit.ts';

interface Cases {
  builds: Record<string, { ref: string; visit_date: string }>;
  exam: { case: string; build: string; id: string; keys: { key: string; must_flag: string }[] }[];
  control: { build: string; ids: string[] };
  tuning: { build: string; ids: string[] };
}

const toolsDir = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: {
    'builds-dir': { type: 'string' },
    'head-dist': { type: 'string' },
    set: { type: 'string', default: 'exam,control' },
    runs: { type: 'string', default: '1' },
    judge: { type: 'string', default: 'claude' },
    model: { type: 'string', default: DEFAULT_READER_MODEL },
    'max-cost': { type: 'string', default: '8' },
    concurrency: { type: 'string', default: '3' },
    out: { type: 'string' },
    'text-out': { type: 'string' },
  },
});
const cases = JSON.parse(
  readFileSync(resolve(toolsDir, 'reader-audit-eval/cases.json'), 'utf8'),
) as Cases;
const distFor = (build: string): string => {
  if (build === 'head' && values['head-dist']) return values['head-dist'];
  if (!values['builds-dir']) throw new Error(`--builds-dir is needed for build ${build}`);
  return join(values['builds-dir'], build, 'dist');
};

const sets = new Set(values.set!.split(','));
const runs = Number(values.runs);
const targets: AuditTarget[] = [];
const keysFor = new Map<string, string[]>();
for (let run = 1; run <= runs; run++) {
  const suffix = runs > 1 ? `#${run}` : '';
  const add = (setName: string, label: string, build: string, id: string, keys: string[]) => {
    const key = `${setName}/${label}${suffix}`;
    keysFor.set(key, keys);
    targets.push({
      key,
      pages: readPages(distFor(build), id),
      visitDate: cases.builds[build]!.visit_date,
    });
  };
  if (sets.has('exam')) {
    for (const c of cases.exam) {
      add(
        'exam',
        c.case,
        c.build,
        c.id,
        c.keys.map((k) => `${k.key}: ${k.must_flag}`),
      );
    }
  }
  for (const setName of ['control', 'tuning'] as const) {
    if (!sets.has(setName)) continue;
    for (const id of cases[setName].ids) add(setName, id, cases[setName].build, id, []);
  }
}

const judge = readerJudge.createJudge(values.judge!, values.model!);
const { rows, spent } = await auditPages(targets, judge, {
  maxCost: Number(values['max-cost']),
  concurrency: Number(values.concurrency),
  log: (s) => console.error(s),
});
const text = rows
  .map((r) => {
    const keys = keysFor.get(r.key) ?? [];
    const block = renderReport([r]);
    return keys.length
      ? block.replace('\n', `\nKEYS:\n${keys.map((k) => `  * ${k}`).join('\n')}\n`)
      : block;
  })
  .join('\n');
const pages = rows.filter((r) => !r.skipped && !r.error);
const summary = {
  model: values.model,
  judge: values.judge,
  pages: rows.length,
  judged: pages.length,
  spent_usd: spent,
  usd_per_page: pages.length ? spent / pages.length : 0,
  findings: pages.reduce((s, r) => s + r.findings.length, 0),
  quotes_not_on_page: pages.reduce(
    (s, r) => s + r.findings.filter((f) => !f.quote_found).length,
    0,
  ),
};
if (values.out) writeFileSync(values.out, JSON.stringify({ summary, rows }, null, 2) + '\n');
if (values['text-out']) writeFileSync(values['text-out'], text);
else console.log(text);
console.error(JSON.stringify(summary));
