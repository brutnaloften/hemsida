/**
 * Write the angled readings ("Positivt perspektiv" / "Negativt perspektiv") of promises, bead
 * hemsida-feou, docs/design/perspectives.md:
 *
 *   node --experimental-strip-types tools/write-perspectives.ts --ids <id,id,...> | --ids-file f.json
 *     [--term 2026-2030] [--model claude-sonnet-5-5] [--judge claude|fake] [--concurrency 3]
 *     [--force] [--dry-run] [--report tools/out/perspectives-report.json]
 *     [--text-dir tools/out/riksdag-text] [--sfs-text-dir tools/out/sfs-text] [--source-dir tools/out]
 *     [--prompts-dir <dir>]
 *
 * Runs on the local Claude login only (the `claude` judge refuses an API key). Input per promise:
 * its source page (`<source-dir>/<source-id>.txt`, form-feed separated pages from
 * tools/extract-pdf-text.ts), its verdict and reasoning, its agreement entries and passages from
 * each Riksdag evidence document (cached text, fetched at 1 request/s when missing). Every quote is
 * checked verbatim against the cited document's full text; a text that fails a check is retried
 * once with the problems listed, then skipped. A promise whose perspectives are current (same
 * `basis`) is skipped unless --force. Writes `perspectives` into the promise file and a report with
 * tokens, cost and time per promise. Run `pnpm fmt` afterwards.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { writeJson } from './lib/json.ts';
import {
  absenceWarnings,
  executionAllowed,
  hasStorablePair,
  isEmptyAnswer,
  isOppositionOnly,
  ownActs,
  PERSPECTIVES_INSTRUCTIONS,
  perspectiveProblems,
  perspectivesJudge,
  renderPerspectivesPrompt,
  retryPrompt,
  searchTerms,
  selectPassages,
  sourceExcerpt,
  toPerspectives,
  type DocumentMaterial,
  type PerspectivesContext,
  type RawPerspectives,
  type SideProblem,
  unflatten,
} from './lib/perspectives.ts';
import {
  annotateParagraphs,
  createTextFetcher,
  parseRiksdagText,
  type Paragraph,
} from './lib/riksdag-text.ts';
import {
  agreementName,
  AGREEMENT_OUTCOME_PHRASES,
  hasPerspectiveMaterial,
  isRiksdagEvidence,
  perspectivesAreCurrent,
  promiseSchema,
  sourceSchema,
  type PromiseRecord,
  type RiksdagEvidence,
} from './lib/schema.ts';
import { termDateRange } from './lib/submission/sources.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: {
    ids: { type: 'string' },
    'ids-file': { type: 'string' },
    term: { type: 'string', default: '2026-2030' },
    model: { type: 'string', default: 'claude-sonnet-5-5' },
    judge: { type: 'string', default: 'claude' },
    concurrency: { type: 'string', default: '3' },
    force: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    report: { type: 'string', default: 'tools/out/perspectives-report.json' },
    'text-dir': { type: 'string', default: 'tools/out/riksdag-text' },
    'sfs-text-dir': { type: 'string', default: 'tools/out/sfs-text' },
    'source-dir': { type: 'string', default: 'tools/out' },
    date: { type: 'string' },
    /** Write each rendered prompt to <dir>/<id>.txt, to read what the model sees. */
    'prompts-dir': { type: 'string' },
  },
});

const promiseDir = resolve(root, 'src/data', values.term!, 'promises');
const ids: string[] = values.ids
  ? values.ids
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  : values['ids-file']
    ? (JSON.parse(readFileSync(values['ids-file'], 'utf8')) as string[])
    : [];
if (ids.length === 0) {
  console.error('give --ids or --ids-file');
  process.exit(1);
}
const now = new Date();
const today = values.date ?? now.toISOString().slice(0, 10);
const termRunning = termDateRange(values.term!).end.getTime() > now.getTime();
const textDir = resolve(root, values['text-dir']!);
const fetchText = createTextFetcher({ cacheDir: textDir });

function loadSource(id: string) {
  const file = resolve(root, 'src/data/sources', `${id}.json`);
  return existsSync(file) ? sourceSchema.parse(JSON.parse(readFileSync(file, 'utf8'))) : undefined;
}

async function documentParagraphs(e: RiksdagEvidence): Promise<Paragraph[]> {
  if (e.kind === 'sfs') {
    const file = resolve(root, values['sfs-text-dir']!, `${e.dok_id}.txt`);
    const raw = existsSync(file) ? readFileSync(file, 'utf8') : ((await fetchText(e.dok_id)) ?? '');
    return raw
      .split(/(?<=[.:])\s+(?=\d+ (?:kap\.|§))|\n\s*\n/)
      .map((text, index) => ({
        text: text.replace(/\s+/g, ' ').trim(),
        heading: false,
        index,
        section: '',
        anslag: null,
        speaker: { kind: 'other' as const, parties: [], label: 'Lagtexten' },
      }))
      .filter((p) => p.text.length > 0);
  }
  const raw = await fetchText(e.dok_id);
  return raw ? annotateParagraphs(parseRiksdagText(raw), e.kind) : [];
}

async function buildContext(p: PromiseRecord): Promise<PerspectivesContext> {
  const terms = searchTerms(p);
  const documents: DocumentMaterial[] = [];
  const riksdag = p.evidence.filter(isRiksdagEvidence);
  const withParas: {
    kind: string;
    designation: string;
    relevance: string;
    paragraphs: Paragraph[];
  }[] = [];
  // Fewer documents get more room each; the whole input stays around 40 000 characters.
  const perDoc = Math.max(5000, Math.min(14000, Math.floor(36000 / Math.max(1, riksdag.length))));
  for (const e of riksdag) {
    const paras = await documentParagraphs(e);
    withParas.push({
      kind: e.kind,
      designation: e.designation,
      relevance: e.relevance,
      paragraphs: paras,
    });
    documents.push({
      id: e.dok_id,
      label: e.designation,
      fullText: paras.map((x) => x.text).join('\n'),
      passages: selectPassages(paras, terms, perDoc),
    });
  }
  const src = loadSource(p.source.id);
  const srcFile = resolve(root, values['source-dir']!, `${p.source.id}.txt`);
  const pages = existsSync(srcFile) ? readFileSync(srcFile, 'utf8').split('\f') : [];
  const agreementNotes = p.evidence.flatMap((e) => {
    if (e.kind !== 'agreement') return [];
    const a = loadSource(e.source);
    const name = a ? agreementName(a) : e.source;
    return [
      `${AGREEMENT_OUTCOME_PHRASES[e.outcome]} ${name} (${e.date}).${e.note ? ` ${e.note}` : ''}`,
    ];
  });
  return {
    promise: p,
    termRunning,
    ...(src && pages.length > 0
      ? {
          source: {
            id: src.id,
            title: src.title,
            pages,
            excerpt: sourceExcerpt(pages, p.source.page),
          },
        }
      : {}),
    agreementNotes,
    documents,
    ...(isOppositionOnly(p) ? { opposition: { acts: ownActs(p, withParas) } } : {}),
  };
}

interface ItemReport {
  id: string;
  status:
    | 'written'
    | 'nothing_to_say'
    | 'skipped_current'
    | 'skipped_no_material'
    | 'failed'
    | 'dry_run';
  attempts: number;
  tokens: number;
  cost_usd?: number;
  duration_ms: number;
  prompt_chars?: number;
  problems: SideProblem[];
  warnings: SideProblem[];
  notes?: string;
  error?: string;
}

const judge = perspectivesJudge.judgeFor(values.judge!, values.model!, values['dry-run']!);

async function run(id: string): Promise<ItemReport> {
  const file = resolve(promiseDir, `${id}.json`);
  const rawJson = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  const p = promiseSchema.parse(rawJson);
  const base: ItemReport = {
    id,
    status: 'failed',
    attempts: 0,
    tokens: 0,
    duration_ms: 0,
    problems: [],
    warnings: [],
  };
  if (!hasPerspectiveMaterial(p)) return { ...base, status: 'skipped_no_material' };
  if (!values.force && perspectivesAreCurrent(p)) return { ...base, status: 'skipped_current' };
  const started = Date.now();
  const ctx = await buildContext(p);
  const prompt = renderPerspectivesPrompt(ctx);
  if (values['prompts-dir']) {
    mkdirSync(values['prompts-dir'], { recursive: true });
    writeFileSync(resolve(values['prompts-dir'], `${id}.txt`), prompt);
  }
  if (values['dry-run']) {
    return {
      ...base,
      status: 'dry_run',
      prompt_chars: prompt.length + PERSPECTIVES_INSTRUCTIONS.length,
    };
  }
  let tokens = 0;
  let cost: number | undefined = 0;
  let problems: SideProblem[] = [];
  let output: RawPerspectives | undefined;
  let attempts = 0;
  try {
    for (attempts = 1; attempts <= 2; attempts++) {
      const res = await judge.judge({
        instructions: PERSPECTIVES_INSTRUCTIONS,
        context: { prompt: attempts === 1 ? prompt : retryPrompt(prompt, problems) },
      });
      tokens += res.tokens;
      cost = cost === undefined || res.cost_usd === undefined ? undefined : cost + res.cost_usd;
      output = unflatten(res.output);
      if (isEmptyAnswer(output)) break;
      problems = perspectiveProblems(output, ctx);
      if (problems.length === 0) break;
      console.error(
        `${id}: attempt ${attempts}: ${problems.map((x) => `${x.side}: ${x.problem}`).join('; ')}`,
      );
    }
  } catch (err) {
    return {
      ...base,
      attempts,
      tokens,
      ...(cost === undefined ? {} : { cost_usd: cost }),
      duration_ms: Date.now() - started,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  const report: ItemReport = {
    ...base,
    attempts: Math.min(attempts, 2),
    tokens,
    ...(cost === undefined ? {} : { cost_usd: cost }),
    duration_ms: Date.now() - started,
    prompt_chars: prompt.length + PERSPECTIVES_INSTRUCTIONS.length,
    problems,
    warnings: output ? absenceWarnings(output) : [],
    ...(output ? { notes: output.notes } : {}),
  };
  if (!output || problems.length > 0) return report;
  const allowed = executionAllowed(ctx);
  const nothing = !hasStorablePair(output, allowed);
  if (nothing) {
    // A rerun that finds nothing removes texts written earlier, so nothing stale stays in the file.
    if ('perspectives' in rawJson) {
      delete rawJson.perspectives;
      writeFileSync(file, `${JSON.stringify(rawJson, null, 2)}\n`);
    }
    return { ...report, status: 'nothing_to_say' };
  }
  rawJson.perspectives = toPerspectives(output, p, {
    model: values.model!,
    date: today,
    execution: allowed,
  });
  promiseSchema.parse(rawJson);
  writeFileSync(file, `${JSON.stringify(rawJson, null, 2)}\n`);
  return { ...report, status: 'written' };
}

const reports: ItemReport[] = [];
const queue = [...ids];
const workers = Array.from({ length: Math.max(1, Number(values.concurrency)) }, async () => {
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    const r = await run(id);
    reports.push(r);
    console.log(
      `${r.status.padEnd(20)} ${id} attempts=${r.attempts} tokens=${r.tokens} cost=${r.cost_usd?.toFixed(3) ?? '-'} ${(r.duration_ms / 1000).toFixed(0)}s${r.error ? ` error=${r.error}` : ''}`,
    );
  }
});
const t0 = Date.now();
await Promise.all(workers);
const done = reports.filter((r) => r.attempts > 0);
const summary = {
  run: { date: today, model: values.model, judge: values.judge, term: values.term, termRunning },
  wall_ms: Date.now() - t0,
  totals: {
    promises: reports.length,
    written: reports.filter((r) => r.status === 'written').length,
    failed: reports.filter((r) => r.status === 'failed').length,
    nothing_to_say: reports.filter((r) => r.status === 'nothing_to_say').length,
    tokens: done.reduce((s, r) => s + r.tokens, 0),
    cost_usd: done.reduce((s, r) => s + (r.cost_usd ?? 0), 0),
    model_ms: done.reduce((s, r) => s + r.duration_ms, 0),
  },
  items: reports.sort((a, b) => a.id.localeCompare(b.id)),
};
writeJson(resolve(root, values.report!), summary);
console.log(JSON.stringify(summary.totals));
