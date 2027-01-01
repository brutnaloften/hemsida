/**
 * Write the Analys page sections and the Klart / Återstår lists of promises (bead hemsida-jpgr,
 * docs/design/analys-page.md):
 *
 *   node --experimental-strip-types tools/write-analysis.ts --ids <id,id,...> | --ids-file f.json
 *     [--term 2026-2030] [--sections meaning,perspectives,effects,ideology,progress]
 *     [--model claude-sonnet-5-5] [--screen-model claude-haiku-5-5] [--judge claude|api|fake]
 *     [--ci-api-billing] [--concurrency 3] [--force] [--stale-only] [--dry-run] [--max-cost 10]
 *     [--report tools/out/analysis-report.json] [--summary-out <file>] [--prompts-dir <dir>]
 *     [--root <dir>] [--offline] [--notes-only]
 *     [--text-dir tools/out/riksdag-text] [--sfs-text-dir tools/out/sfs-text] [--source-dir tools/out]
 *     [--doc-text-dir tools/out/document-text] [--allow-missing-text]
 *
 * Runs on the local Claude login by default (the `claude` judge refuses an API key). The `api`
 * judge (with `--ci-api-billing`) is for the incremental CI pipeline (tools/riksdag-incremental.ts),
 * which calls this for the promises a run touched. Input per promise:
 * its source page (`<source-dir>/<source-id>.txt`, form-feed separated pages from
 * tools/extract-pdf-text.ts), its verdict and reasoning, its agreement entries, its budget and
 * statistic evidence and passages from each Riksdag evidence document (cached text, fetched at
 * 1 request/s when missing). A document the open data has no text for (an SOU only published as a
 * PDF on regeringen.se) is read from `<doc-text-dir>/<dok_id>.html`, which
 * tools/import-document-text.ts writes; a promise with an evidence document that has no text at
 * all is skipped as skipped_missing_text and named on stderr, unless --allow-missing-text (the
 * prompt then says "(ingen text)" for it). The progress call gets a shorter selection of passages
 * than the other two and no source page. Three model calls at most: perspectives, the descriptive sections
 * (meaning, effects, ideology) and the progress lists, in the order progress, descriptive sections,
 * perspectives: a call that finds the documents leave the level unchanged (`net_change` "none")
 * carries that into the later calls' prompts and checks. Every answer is checked
 * (tools/lib/analysis/); a failing answer is retried with its problems listed (once for perspectives,
 * twice for the overview and the short progress call). Perspectives
 * and progress are kept or dropped whole; of the descriptive sections only the failing ones are
 * dropped.
 *
 * Fresh perspective sides and effects items that pass the checks go through one more call
 * (--screen-model; tools/lib/analysis/stretch-screen.ts) that reads them against the same material
 * and drops stretched ones: a neighbouring matter, a delivery or shortfall that is none, the
 * writer's own inference. It can only drop, under the schema's pair rules. If that call fails, the
 * stored `analysis` is left as it is and the promise is `failed`, so a later run does it again.
 *
 * Ideology readings that pass the checks go through one more call (--screen-model, default
 * Sonnet; tools/lib/analysis/ideology-screen.ts) that drops stretched readings: a tradition without a
 * direct stake in the promise, or a generic argument (often the negative perspective's) dressed in a
 * tradition's name. It can only drop readings; its cost counts against --max-cost like the others.
 *
 * The progress call is made only for a promise the page can show lists for (hemsida-144y): an
 * `in_progress` or `partially_fulfilled` promise with a decided document (law, Riksdag decision,
 * appropriation) among its evidence. Any other promise gets no call, and a `progress` record it
 * still has is removed. An `in_progress` answer with nothing decided under done is stored as
 * omitted.
 *
 * A tradition left without a reading may get a short note that it is divided (bead hemsida-mu5g;
 * tools/lib/analysis/divided.ts): one call writes the notes (--model), one screens them
 * (--screen-model), and a note the screen drops is written and screened once more. Both are part of the ideology section. --notes-only adds the notes to the
 * current `analysis` a promise already has and changes nothing else.
 *
 * --max-cost (default 10 USD, SDK- or API-reported) is an overall cap per run. Before every model
 * call the run checks that what it has spent plus a conservative estimate of that call (the prompt
 * at 3 characters a token plus the call's full output allowance) stays within the cap; if not, the
 * promise is reported as skipped_budget and nothing is written for it. With --concurrency 1 the cap
 * is never exceeded; with more workers, calls already in flight may finish above it.
 *
 * --summary-out writes { status, cost_usd, sent, cached, skipped, total, remaining }
 * (tools/lib/run-budget.ts) for the pipeline: `failed` when the run itself threw, `incomplete` when a
 * promise failed its checks or its call or was skipped as skipped_missing_text, `budget_exceeded`
 * when one was skipped for the cap, otherwise `complete`. The process exits 1 for any status but `complete`.
 *
 * --root (default: this repo) is where promises, sources, caches and the report are read and
 * written. --offline never fetches document text: a document with no cached text gets no passages
 * (the pipeline's --fake mode).
 *
 * A field whose `basis` matches the promise is skipped unless --force; --stale-only rewrites only
 * fields that exist and are stale (for the incremental pipeline). --dry-run builds the prompts
 * without a model call. Writes `analysis` and `progress` into the promise file and a report with
 * tokens, SDK-reported cost and time per promise. Run `pnpm fmt` afterwards.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { writeJson } from './lib/json.ts';
import { writeStepSummary, type StepSummary } from './lib/run-budget.ts';
import { containsNumber, mergeNetChange, numbersIn, retryPrompt } from './lib/analysis/checks.ts';
import {
  executionAllowed,
  impactPassages,
  isOppositionOnly,
  ownActs,
  renderMaterial,
  searchTerms,
  selectPassages,
  sourceExcerpt,
  type AnalysisContext,
  type DocumentMaterial,
} from './lib/analysis/material.ts';
import {
  applyScreen,
  dropReason,
  DEFAULT_SCREEN_MODEL,
  IDEOLOGY_SCREEN_INSTRUCTIONS,
  ideologyScreenJudge,
  renderScreenPrompt,
  screenProblems,
  unflattenScreen,
} from './lib/analysis/ideology-screen.ts';
import {
  applyDividedScreen,
  askedTraditions,
  renderDividedPrompt,
  renderDividedScreenPrompt,
  DIVIDED_INSTRUCTIONS,
  DIVIDED_SCREEN_INSTRUCTIONS,
  dividedDropReason,
  dividedJudge,
  dividedProblems,
  dividedScreenJudge,
  dividedScreenProblems,
  unreadTraditions,
  toDividedNotes,
  unflattenDivided,
  unflattenDividedScreen,
  withDividedNotes,
  type DividedInput,
} from './lib/analysis/divided.ts';
import {
  applyStretchScreen,
  renderStretchPrompt,
  STRETCH_SCREEN_INSTRUCTIONS,
  stretchDrops,
  stretchItems,
  stretchProblems,
  stretchScreenJudge,
  unflattenStretch,
} from './lib/analysis/stretch-screen.ts';
import {
  overviewJudge,
  overviewProblems,
  OVERVIEW_INSTRUCTIONS,
  renderOverviewPrompt,
  toOverviewSections,
  unflattenOverview,
  type RawOverview,
  type SectionProblem,
} from './lib/analysis/overview.ts';
import {
  absenceWarnings,
  hasStorablePair,
  perspectiveProblems,
  perspectivesJudge,
  PERSPECTIVES_INSTRUCTIONS,
  renderPerspectivesPrompt,
  toPerspectives,
  unflatten,
  type RawPerspectives,
} from './lib/analysis/perspectives.ts';
import {
  progressAllowed,
  progressJudge,
  progressProblems,
  PROGRESS_INSTRUCTIONS,
  renderProgressPrompt,
  toProgress,
  unflattenProgress,
  withOmission,
  withoutSourceCites,
  type RawProgress,
} from './lib/analysis/progress.ts';
import {
  hasVilandeDecision,
  isBetDecided,
  propsHandledBy,
  betDecisionDate,
} from './lib/decided-by.ts';
import {
  annotateParagraphs,
  createTextFetcher,
  parseRiksdagText,
  type Paragraph,
} from './lib/riksdag-text.ts';
import { chamberProtocolParagraphs } from './lib/chamber-protocol.ts';
import {
  agreementName,
  AGREEMENT_OUTCOME_PHRASES,
  analysisSchema,
  IDEOLOGIES,
  isCurrent,
  isRiksdagEvidence,
  progressCiteId,
  promiseSchema,
  sourceSchema,
  evidenceBasis,
  type Analysis,
  type PromiseRecord,
  type RiksdagEvidence,
  type DividedNotes,
} from './lib/schema.ts';
import type { StructuredJudge } from './lib/submission/structured-judge.ts';
import { termDateRange } from './lib/submission/sources.ts';

const SECTIONS = ['meaning', 'perspectives', 'effects', 'ideology', 'progress'] as const;
type Section = (typeof SECTIONS)[number];

const scriptRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: {
    root: { type: 'string' },
    offline: { type: 'boolean', default: false },
    'ci-api-billing': { type: 'boolean', default: false },
    'summary-out': { type: 'string' },
    ids: { type: 'string' },
    'ids-file': { type: 'string' },
    term: { type: 'string', default: '2026-2030' },
    sections: { type: 'string', default: SECTIONS.join(',') },
    model: { type: 'string', default: 'claude-sonnet-5-5' },
    /** The model for the two screens (second, independent checks). */
    'screen-model': { type: 'string', default: DEFAULT_SCREEN_MODEL },
    judge: { type: 'string', default: 'claude' },
    concurrency: { type: 'string', default: '3' },
    force: { type: 'boolean', default: false },
    'stale-only': { type: 'boolean', default: false },
    /** Only add the notes on traditions without a reading to a current analysis. */
    'notes-only': { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    report: { type: 'string', default: 'tools/out/analysis-report.json' },
    'text-dir': { type: 'string', default: 'tools/out/riksdag-text' },
    'sfs-text-dir': { type: 'string', default: 'tools/out/sfs-text' },
    'source-dir': { type: 'string', default: 'tools/out' },
    /** Converted text for documents the open data has none for (tools/import-document-text.ts). */
    'doc-text-dir': { type: 'string', default: 'tools/out/document-text' },
    /** Go on without a document's text instead of skipping the promise. */
    'allow-missing-text': { type: 'boolean', default: false },
    date: { type: 'string' },
    /** Overall cap on SDK-reported cost (USD) for the run: no new promise starts once reached. */
    'max-cost': { type: 'string', default: '10' },
    /** Write each rendered prompt to <dir>/<id>.<call>.txt, to read what the model sees. */
    'prompts-dir': { type: 'string' },
  },
});

const root = values.root ? resolve(values.root) : scriptRoot;
const sections = new Set(values.sections!.split(',').map((s) => s.trim()) as Section[]);
for (const s of sections) {
  if (!SECTIONS.includes(s)) {
    console.error(`unknown section ${s}; expected ${SECTIONS.join(', ')}`);
    process.exit(1);
  }
}
const maxCost = Number(values['max-cost']);
if (!Number.isFinite(maxCost) || maxCost <= 0) {
  console.error('--max-cost must be a positive number of USD');
  process.exit(1);
}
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
// From --date when given, so a run pinned to a date (the pipeline, a test) agrees with it.
const termRunning =
  termDateRange(values.term!).end.getTime() > new Date(`${today}T00:00:00Z`).getTime();
const textDir = resolve(root, values['text-dir']!);
const fetchText = values.offline
  ? async (dokId: string): Promise<string | null> => {
      const file = resolve(textDir, `${dokId}.xml`);
      return existsSync(file) ? readFileSync(file, 'utf8') || null : null;
    }
  : createTextFetcher({ cacheDir: textDir });

function loadSource(id: string) {
  const file = resolve(root, 'src/data/sources', `${id}.json`);
  return existsSync(file) ? sourceSchema.parse(JSON.parse(readFileSync(file, 'utf8'))) : undefined;
}

/** Under this many characters of body text a document counts as having no text. */
const MIN_TEXT_CHARS = 100;

/** The converted text of a document the open data has none for, if one has been imported. */
function localDocumentText(dokId: string): string | null {
  const file = resolve(root, values['doc-text-dir']!, `${dokId}.html`);
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
}

const textChars = (paras: readonly Paragraph[]) => paras.reduce((n, p) => n + p.text.length, 0);

async function documentParagraphs(e: RiksdagEvidence): Promise<Paragraph[]> {
  // A chamber vote's document is the whole day's protocol: only the item the vote was held under.
  if (e.kind === 'vote') {
    const lines = await chamberProtocolParagraphs(e.dok_id, { root, offline: values.offline });
    const html = (lines ?? []).map(
      (l) => `<p>${l.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`,
    );
    return annotateParagraphs(parseRiksdagText(html.join('\n')), e.kind);
  }
  if (e.kind === 'sfs') {
    const file = resolve(root, values['sfs-text-dir']!, `${e.dok_id}.txt`);
    const raw = existsSync(file) ? readFileSync(file, 'utf8') : ((await fetchText(e.dok_id)) ?? '');
    if (raw.trim() === '') {
      const local = localDocumentText(e.dok_id);
      if (local) {
        return annotateParagraphs(parseRiksdagText(local), 'other').map((p) => ({
          ...p,
          speaker: { kind: 'other' as const, parties: [], label: 'Lagtexten' },
        }));
      }
    }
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
  const paras = raw ? annotateParagraphs(parseRiksdagText(raw), e.kind) : [];
  if (textChars(paras) >= MIN_TEXT_CHARS) return paras;
  // data.riksdagen.se has no text (404) or an empty one: an imported conversion, if there is one.
  const local = localDocumentText(e.dok_id);
  return local ? annotateParagraphs(parseRiksdagText(local), e.kind) : paras;
}

const fmtMn = (n: number) => `${Math.round(n).toLocaleString('sv-SE')} mn kr`;

async function buildContext(
  p: PromiseRecord,
): Promise<{ ctx: AnalysisContext; missingText: string[] }> {
  const terms = searchTerms(p);
  const missingText: string[] = [];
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
  // The progress call gets about a quarter of that (hemsida-agri): the passages that match best.
  const perDocBrief = Math.max(
    1500,
    Math.min(4000, Math.floor(10000 / Math.max(1, riksdag.length))),
  );
  for (const e of riksdag) {
    const paras = await documentParagraphs(e);
    if (textChars(paras) < MIN_TEXT_CHARS) missingText.push(`${e.dok_id} (${e.designation})`);
    withParas.push({
      kind: e.kind,
      designation: e.designation,
      relevance: e.relevance,
      paragraphs: paras,
    });
    const impact =
      e.kind === 'prop' || e.kind === 'sou' || e.kind === 'ds' ? impactPassages(paras, terms) : '';
    const xml = e.kind === 'bet' ? await fetchText(e.dok_id) : null;
    const decided = xml ? betDecisionDate(xml) : undefined;
    documents.push({
      id: e.dok_id,
      kind: e.kind,
      label: e.designation,
      ...(decided ? { decided } : {}),
      // The header line too, so a text may give the law's or document's own designation and dates.
      fullText: [
        [e.designation, e.title, e.date, decided].filter(Boolean).join(' '),
        ...paras.map((x) => x.text),
      ].join('\n'),
      passages: selectPassages(paras, terms, perDoc),
      brief: selectPassages(paras, terms, perDocBrief),
      ...(impact ? { impact } : {}),
    });
  }
  for (const e of p.evidence) {
    const id = progressCiteId(e);
    if (id === undefined || isRiksdagEvidence(e)) continue;
    const text =
      e.kind === 'budget'
        ? `Anslaget ${e.anslag.kod} ${e.anslag.namn}: ${fmtMn(e.amounts.before)} ${e.years.from}, ${fmtMn(e.amounts.after)} ${e.years.to} (${e.tier === 'outcome' ? 'utfall' : 'anvisat'}, löpande priser). Täcker ${e.relevance === 'full' ? 'hela' : 'en del av'} löftet.${e.note ? ` ${e.note}` : ''}`
        : e.kind === 'statistic'
          ? `Statistikserien ${e.series}: ${e.baseline.v} (${e.baseline.period}), ${e.latest.v} (${e.latest.period}). Täcker ${e.relevance === 'full' ? 'hela' : 'en del av'} löftet.${e.note ? ` ${e.note}` : ''}`
          : '';
    if (text) {
      documents.push({ id, kind: e.kind, label: id, fullText: text, passages: text });
    }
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
  // Which betänkanden decided a linked proposition (hemsida-144y): read from the cached XML, which
  // records the propositions a betänkande handles, the chamber decision and a vilande adoption. A
  // betänkande without XML decides nothing here.
  const betDecisions = new Map<string, { props: string[]; decided: boolean }>();
  for (const e of riksdag) {
    if (e.kind !== 'bet') continue;
    const xml = await fetchText(e.dok_id);
    betDecisions.set(e.dok_id, {
      props: xml ? propsHandledBy(xml) : [],
      decided: xml ? isBetDecided(xml) && !hasVilandeDecision(xml) : false,
    });
  }
  const betDecides = (betId: string, props: readonly string[]) => {
    const d = betDecisions.get(betId);
    return d !== undefined && d.decided && d.props.some((x) => props.includes(x));
  };
  const ctx: AnalysisContext = {
    promise: p,
    termRunning,
    betDecides,
    ...(src ? { promiseDate: src.date } : {}),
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
  return { ctx, missingText };
}

interface CallReport {
  call:
    | 'perspectives'
    | 'overview'
    | 'progress'
    | 'stretch_screen'
    | 'ideology_screen'
    | 'divided'
    | 'divided_screen';
  status: 'ok' | 'empty' | 'failed' | 'dry_run';
  attempts: number;
  tokens: number;
  cost_usd?: number;
  prompt_chars: number;
  problems: string[];
  warnings: string[];
  notes?: string;
  error?: string;
}

interface ItemReport {
  id: string;
  status:
    | 'written'
    | 'nothing_to_say'
    | 'skipped_current'
    | 'skipped_no_material'
    | 'skipped_budget'
    | 'skipped_missing_text'
    | 'failed'
    | 'dry_run';
  analysis: 'written' | 'removed' | 'kept' | 'none';
  progress: 'written' | 'omitted' | 'removed' | 'kept' | 'none';
  sections: string[];
  tokens: number;
  cost_usd: number;
  duration_ms: number;
  calls: CallReport[];
  /** Evidence documents without any text (`skipped_missing_text`, or warned with --allow-missing-text). */
  missing_text?: string[];
}

const judgeOpts = [
  values.judge!,
  values.model!,
  values['dry-run']!,
  process.env,
  { ciApiBilling: values['ci-api-billing']! },
] as const;
const factories = {
  perspectives: perspectivesJudge,
  overview: overviewJudge,
  progress: progressJudge,
  stretch_screen: stretchScreenJudge,
  ideology_screen: ideologyScreenJudge,
  divided: dividedJudge,
  divided_screen: dividedScreenJudge,
};
const judges = {
  perspectives: perspectivesJudge.judgeFor(...judgeOpts),
  overview: overviewJudge.judgeFor(...judgeOpts),
  progress: progressJudge.judgeFor(...judgeOpts),
  screen: ideologyScreenJudge.judgeFor(
    values.judge!,
    values['screen-model']!,
    values['dry-run']!,
    process.env,
    { ciApiBilling: values['ci-api-billing']! },
  ),
  divided: dividedJudge.judgeFor(...judgeOpts),
  dividedScreen: dividedScreenJudge.judgeFor(
    values.judge!,
    values['screen-model']!,
    values['dry-run']!,
    process.env,
    { ciApiBilling: values['ci-api-billing']! },
  ),
  stretch: stretchScreenJudge.judgeFor(
    values.judge!,
    values['screen-model']!,
    values['dry-run']!,
    process.env,
    { ciApiBilling: values['ci-api-billing']! },
  ),
};

/** Thrown before a model call that the run's --max-cost cannot afford; the promise is skipped. */
class BudgetStop extends Error {}
/** Spent so far in this run, and per promise, from the cost each call reports. */
let spentUsd = 0;
const spentById = new Map<string, number>();

/**
 * Conservative cost of one call: the prompt at 3 characters a token plus the call's full output
 * allowance, at the model's price. An unpriced model (none of the defaults) counts as free.
 */
function estimateCallUsd(call: CallReport['call'], instructions: string, prompt: string): number {
  try {
    const model = call.endsWith('_screen') ? values['screen-model']! : values.model!;
    return factories[call].estimateCostUsd(instructions, { prompt }, model);
  } catch {
    return 0;
  }
}

/**
 * One checked model call, retried once with the problems listed. `problemsOf` returns readable
 * problems; `keepPartial` (overview) accepts an answer with problems after the retry, so that
 * clean sections can still be kept.
 */
async function checkedCall<T>(
  call: CallReport['call'],
  id: string,
  judge: StructuredJudge<{ prompt: string }, Record<string, string>>,
  instructions: string,
  prompt: string,
  parse: (flat: Record<string, string>) => T,
  problemsOf: (raw: T) => string[],
  empty: (raw: T) => boolean,
  maxAttempts = 2,
): Promise<{ report: CallReport; output?: T }> {
  const report: CallReport = {
    call,
    status: 'failed',
    attempts: 0,
    tokens: 0,
    cost_usd: 0,
    prompt_chars: prompt.length + instructions.length,
    problems: [],
    warnings: [],
  };
  if (values['prompts-dir']) {
    mkdirSync(values['prompts-dir'], { recursive: true });
    writeFileSync(resolve(values['prompts-dir'], `${id}.${call}.txt`), prompt);
  }
  if (values['dry-run']) return { report: { ...report, status: 'dry_run' } };
  let output: T | undefined;
  let problems: string[] = [];
  try {
    for (report.attempts = 1; report.attempts <= maxAttempts; report.attempts++) {
      const sent = report.attempts === 1 ? prompt : retryPrompt(prompt, problems);
      if (spentUsd + estimateCallUsd(call, instructions, sent) > maxCost) throw new BudgetStop();
      const res = await judge.judge({
        instructions,
        context: { prompt: sent },
      });
      spentUsd += res.cost_usd ?? 0;
      spentById.set(id, (spentById.get(id) ?? 0) + (res.cost_usd ?? 0));
      report.tokens += res.tokens;
      report.cost_usd =
        report.cost_usd === undefined || res.cost_usd === undefined
          ? undefined
          : report.cost_usd + res.cost_usd;
      output = parse(res.output);
      if (empty(output)) {
        problems = [];
        break;
      }
      problems = problemsOf(output);
      if (problems.length === 0) break;
      console.error(`${id}: ${call} attempt ${report.attempts}: ${problems.join('; ')}`);
    }
  } catch (err) {
    if (err instanceof BudgetStop) throw err;
    // A response that broke the output schema is still billed (StructuredJudgeError.cost_usd).
    const billed = (err as { cost_usd?: unknown }).cost_usd;
    if (typeof billed === 'number' && Number.isFinite(billed) && billed > 0) {
      spentUsd += billed;
      spentById.set(id, (spentById.get(id) ?? 0) + billed);
      report.cost_usd = (report.cost_usd ?? 0) + billed;
    }
    report.error = err instanceof Error ? err.message : String(err);
    return { report };
  }
  report.attempts = Math.min(report.attempts, maxAttempts);
  report.problems = problems;
  report.status = output && empty(output) ? 'empty' : problems.length === 0 ? 'ok' : 'failed';
  return { report, output };
}

function writeFile(file: string, json: Record<string, unknown>): void {
  promiseSchema.parse(json);
  writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
}

/** The readings whose figures are all in the texts that stay on the page, or undefined. */
function withFiguresOnPage(
  ideology: NonNullable<Analysis['ideology']>,
  page: Partial<Analysis>,
): Analysis['ideology'] {
  const text = [
    page.meaning?.text ?? '',
    ...(page.meaning?.affected?.map((a) => a.text) ?? []),
    ...(page.effects?.figures.flatMap((f) => [f.value, f.text]) ?? []),
    ...(page.effects?.notes ?? []),
  ].join('\n');
  const kept = IDEOLOGIES.filter(
    (k) =>
      ideology[k] !== undefined && numbersIn(ideology[k]).every((n) => containsNumber(text, n)),
  );
  if (kept.length === 0) return undefined;
  return { by: ideology.by, ...Object.fromEntries(kept.map((k) => [k, ideology[k]])) };
}

/** One round: the notes written for `askedTraditions(input)`, then screened. */
async function dividedRound(id: string, input: DividedInput, calls: CallReport[]) {
  const none = { notes: {} as DividedNotes, dropped: {} as NonNullable<DividedInput['dropped']> };
  const asked = askedTraditions(input);
  if (asked.length === 0) return none;
  const written = await checkedCall(
    'divided',
    id,
    judges.divided,
    DIVIDED_INSTRUCTIONS,
    renderDividedPrompt(input),
    unflattenDivided,
    (raw) => dividedProblems(raw, asked).map((x) => `${x.tradition}: ${x.problem}`),
    () => false,
  );
  calls.push(written.report);
  if (!written.output || written.report.error !== undefined) return none;
  written.report.notes = written.output.notes;
  // A note that still fails its checks is left out; the others stand.
  if (written.report.status === 'failed') written.report.status = 'ok';
  const notes = toDividedNotes(written.output, asked);
  if (Object.keys(notes).length === 0) return none;
  const screened = await checkedCall(
    'divided_screen',
    id,
    judges.dividedScreen,
    DIVIDED_SCREEN_INSTRUCTIONS,
    renderDividedScreenPrompt(input, notes),
    unflattenDividedScreen,
    (raw) => dividedScreenProblems(raw, notes),
    () => false,
  );
  calls.push(screened.report);
  if (!screened.output || screened.report.error !== undefined) return none;
  const dropped: NonNullable<DividedInput['dropped']> = {};
  for (const k of IDEOLOGIES) {
    const note = notes[k];
    const reason = note ? dividedDropReason(screened.output[k]) : undefined;
    if (reason !== undefined) dropped[k] = { text: note!, reason };
  }
  screened.report.warnings = Object.entries(dropped).map(
    ([k, d]) => `dropped ${k} ("${d.text}"): ${d.reason}`,
  );
  return { notes: applyDividedScreen(notes, screened.output), dropped };
}

/**
 * The notes on divided traditions among those `input.ideology` has no reading for (hemsida-mu5g). A dropped note
 * gets one rewrite; a tradition still without an accepted note has none. Empty when a call fails:
 * silence over an unscreened claim.
 */
async function dividedNotes(id: string, input: DividedInput, calls: CallReport[]) {
  const first = await dividedRound(id, input, calls);
  if (Object.keys(first.dropped).length === 0) return first.notes;
  const second = await dividedRound(id, { ...input, dropped: first.dropped }, calls);
  return { ...first.notes, ...second.notes };
}

const dividedInput = (
  p: PromiseRecord,
  analysis: Partial<Analysis>,
  rejected: DividedInput['rejected'],
): DividedInput => ({
  title: p.title,
  description: p.description,
  meaning: analysis.meaning?.text,
  affected: analysis.meaning?.affected?.map((a) => `${a.group}: ${a.text}`),
  ideology: analysis.ideology,
  rejected,
});

/** --notes-only: the notes on a current analysis, everything else left as it is. */
async function runNotesOnly(
  file: string,
  rawJson: Record<string, unknown>,
  p: PromiseRecord,
  base: ItemReport,
): Promise<ItemReport> {
  const analysis = p.analysis;
  if (!analysis?.meaning || !isCurrent(p, analysis)) {
    return { ...base, status: 'skipped_no_material' };
  }
  if (analysis.ideology?.divided && !values.force) return { ...base, status: 'skipped_current' };
  const started = Date.now();
  const calls: CallReport[] = [];
  const notes = await dividedNotes(p.id, dividedInput(p, analysis, []), calls);
  const report: ItemReport = {
    ...base,
    calls,
    analysis: 'kept',
    tokens: calls.reduce((s, c) => s + c.tokens, 0),
    cost_usd: calls.reduce((s, c) => s + (c.cost_usd ?? 0), 0),
    duration_ms: Date.now() - started,
  };
  if (values['dry-run']) return { ...report, status: 'dry_run' };
  if (calls.some((c) => c.error !== undefined)) return report;
  const ideology = withDividedNotes(analysis.ideology, notes);
  // With --force a run that finds no note also removes the old ones.
  if (Object.keys(notes).length === 0 && !analysis.ideology?.divided) {
    return { ...report, status: 'nothing_to_say' };
  }
  const { ideology: _old, ...rest } = analysis;
  rawJson.analysis = analysisSchema.parse({
    ...rest,
    model: analysis.model ?? values.model,
    ...(ideology ? { ideology } : {}),
  });
  writeFile(file, rawJson);
  return { ...report, status: 'written', analysis: 'written', sections: ['ideology'] };
}

async function run(id: string): Promise<ItemReport> {
  const file = resolve(promiseDir, `${id}.json`);
  const rawJson = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  const p = promiseSchema.parse(rawJson);
  const base: ItemReport = {
    id,
    status: 'failed',
    analysis: 'none',
    progress: 'none',
    sections: [],
    tokens: 0,
    cost_usd: 0,
    duration_ms: 0,
    calls: [],
  };
  if (!p.evidence.some(isRiksdagEvidence)) return { ...base, status: 'skipped_no_material' };
  if (values['notes-only']) return runNotesOnly(file, rawJson, p, base);
  const want = (field: 'analysis' | 'progress') => {
    const existing = p[field];
    if (values['stale-only']) return existing !== undefined && !isCurrent(p, existing);
    return values.force || !isCurrent(p, existing);
  };
  const wantAnalysis =
    want('analysis') &&
    ['meaning', 'perspectives', 'effects', 'ideology'].some((s) => sections.has(s as Section));
  // A stored record is checked against the decided-part rule (hemsida-144y) on any run that covers
  // progress, current or not: one the page can never show is removed without a model call.
  const progressDue = want('progress') && sections.has('progress');
  const recheckProgress = sections.has('progress') && p.progress !== undefined && !progressDue;
  const wantProgress = progressDue || recheckProgress;
  if (!wantAnalysis && !wantProgress) return { ...base, status: 'skipped_current' };

  const started = Date.now();
  const { ctx, missingText } = await buildContext(p);
  if (!wantAnalysis && !progressDue && progressAllowed(ctx)) {
    return { ...base, status: 'skipped_current' };
  }
  if (missingText.length > 0 && (wantAnalysis || progressDue)) {
    const how =
      'fetch a law with tools/fetch-sfs-text.ts, import any other document with tools/import-document-text.ts <pdf or url> <dok_id>, or pass --allow-missing-text';
    if (!values['allow-missing-text']) {
      console.error(`${id}: no text for ${missingText.join(', ')}; skipped (${how})`);
      return { ...base, status: 'skipped_missing_text', missing_text: missingText };
    }
    console.error(`${id}: no text for ${missingText.join(', ')}; going on without it`);
  }
  const calls: CallReport[] = [];

  let progressOut: RawProgress | undefined;
  if (progressDue && progressAllowed(ctx)) {
    const r = await checkedCall(
      'progress',
      id,
      judges.progress,
      PROGRESS_INSTRUCTIONS,
      renderProgressPrompt(ctx),
      // Lists that would only repeat the reasoning or the promise are left out on purpose.
      (flat) => withOmission(withoutSourceCites(unflattenProgress(flat), ctx), ctx),
      (raw) => progressProblems(raw, ctx).map((x) => `${x.where}: ${x.problem}`),
      () => false,
      // One short call: a third attempt is cheap, and the lists are the promise page's answer.
      3,
    );
    if (r.output) r.report.notes = r.output.notes;
    calls.push(r.report);
    if (r.report.status === 'ok') progressOut = r.output;
    // Its starting point carries into the analysis calls' prompts and checks.
    if (r.output) ctx.netChange = mergeNetChange(ctx.netChange, r.output.net_change);
  }

  let overviewOut: { raw: RawOverview; problems: SectionProblem[] } | undefined;
  const overviewSections = ['meaning', 'effects', 'ideology'].filter((s) =>
    sections.has(s as Section),
  );
  if (wantAnalysis && overviewSections.length > 0) {
    let lastProblems: SectionProblem[] = [];
    const r = await checkedCall(
      'overview',
      id,
      judges.overview,
      OVERVIEW_INSTRUCTIONS,
      renderOverviewPrompt(ctx),
      unflattenOverview,
      (raw) => {
        lastProblems = overviewProblems(raw, ctx).filter((x) => sections.has(x.section));
        return lastProblems.map((x) => `${x.section}: ${x.problem}`);
      },
      (raw) =>
        raw.meaning.text === '' &&
        raw.effects.doc === '' &&
        Object.values(raw.ideology).every((t) => t === ''),
      // A third attempt: the starting-point rule often needs two rounds of rewording.
      3,
    );
    if (r.output) r.report.notes = r.output.notes;
    if (r.output) ctx.netChange = mergeNetChange(ctx.netChange, r.output.net_change);
    calls.push(r.report);
    if (r.output && r.report.error === undefined) {
      overviewOut = { raw: r.output, problems: lastProblems };
      // Partly usable: the clean sections are kept.
      if (r.report.status === 'failed') r.report.status = 'ok';
    }
  }

  let perspectivesOut: RawPerspectives | undefined;
  if (wantAnalysis && sections.has('perspectives')) {
    const r = await checkedCall(
      'perspectives',
      id,
      judges.perspectives,
      PERSPECTIVES_INSTRUCTIONS,
      renderPerspectivesPrompt(ctx),
      unflatten,
      (raw) => perspectiveProblems(raw, ctx).map((x) => `${x.side}: ${x.problem}`),
      // Unchecked: an answer that breaks the pair rules is retried, not thrown on (toPerspectives parses).
      (raw) => !hasStorablePair(raw, executionAllowed(ctx)),
    );
    if (r.output)
      r.report.warnings = absenceWarnings(r.output).map((w) => `${w.side}: ${w.problem}`);
    if (r.output) r.report.notes = r.output.notes;
    calls.push(r.report);
    if (r.report.status === 'ok') perspectivesOut = r.output;
  }

  const report: ItemReport = {
    ...base,
    ...(missingText.length > 0 ? { missing_text: missingText } : {}),
    calls,
    tokens: calls.reduce((s, c) => s + c.tokens, 0),
    cost_usd: calls.reduce((s, c) => s + (c.cost_usd ?? 0), 0),
    duration_ms: Date.now() - started,
  };
  if (values['dry-run']) return { ...report, status: 'dry_run' };
  if (calls.some((c) => c.error !== undefined)) return report;

  /** A failed stretch screen leaves the stored analysis as it is, so a later run writes it. */
  let unscreened = false;
  if (wantAnalysis) {
    const previous = p.analysis && isCurrent(p, p.analysis) ? p.analysis : undefined;
    const kept = <K extends 'meaning' | 'perspectives' | 'effects' | 'ideology'>(s: K) =>
      sections.has(s) ? undefined : previous?.[s];
    const fresh = overviewOut ? toOverviewSections(overviewOut.raw, overviewOut.problems) : {};
    const perspectives = perspectivesOut
      ? toPerspectives(perspectivesOut, { execution: executionAllowed(ctx) })
      : undefined;
    const candidate: Partial<Analysis> = {
      meaning: sections.has('meaning') ? fresh.meaning : kept('meaning'),
      perspectives: sections.has('perspectives') ? perspectives : kept('perspectives'),
      effects: sections.has('effects') ? fresh.effects : kept('effects'),
      ideology: sections.has('ideology') ? fresh.ideology : kept('ideology'),
    };
    // The second check on fresh perspective sides and effects items (hemsida-lhcx): it only drops.
    const fresh2 = {
      perspectives: sections.has('perspectives') ? candidate.perspectives : undefined,
      effects: sections.has('effects') ? candidate.effects : undefined,
    };
    if (Object.keys(stretchItems(fresh2)).length > 0) {
      const r = await checkedCall(
        'stretch_screen',
        id,
        judges.stretch,
        STRETCH_SCREEN_INSTRUCTIONS,
        renderStretchPrompt(renderMaterial(ctx, { impact: fresh2.effects !== undefined }), fresh2),
        unflattenStretch,
        (raw) => stretchProblems(raw, fresh2),
        () => false,
      );
      if (r.output) {
        r.report.notes = r.output.notes;
        r.report.warnings = stretchDrops(r.output, fresh2);
      }
      calls.push(r.report);
      report.tokens += r.report.tokens;
      report.cost_usd += r.report.cost_usd ?? 0;
      if (r.report.error !== undefined || !r.output) {
        unscreened = true;
      } else {
        // An item without a clear verdict after the retry is dropped with the rest.
        const screened = applyStretchScreen(fresh2, r.output);
        if (fresh2.perspectives) candidate.perspectives = screened.perspectives;
        if (fresh2.effects) candidate.effects = screened.effects;
        // A reading may not use a figure that is no longer on the page.
        if (fresh2.effects && candidate.ideology) {
          candidate.ideology = withFiguresOnPage(candidate.ideology, candidate);
        }
      }
    }
    // The second check on fresh ideology readings, after perspectives so it can spot recycling.
    if (!unscreened && sections.has('ideology') && candidate.ideology) {
      const ideology = candidate.ideology;
      const r = await checkedCall(
        'ideology_screen',
        id,
        judges.screen,
        IDEOLOGY_SCREEN_INSTRUCTIONS,
        renderScreenPrompt({
          title: p.title,
          description: p.description,
          meaning: candidate.meaning?.text,
          affected: candidate.meaning?.affected?.map((a) => `${a.group}: ${a.text}`),
          effects: candidate.effects,
          perspectives: candidate.perspectives,
          ideology,
        }),
        unflattenScreen,
        (raw) => screenProblems(raw, ideology),
        () => false,
      );
      if (r.output) {
        r.report.notes = r.output.notes;
        r.report.warnings = IDEOLOGIES.flatMap((k) => {
          const text = ideology[k];
          const why = text === undefined ? undefined : dropReason(text, r.output![k]);
          return why === undefined ? [] : [`dropped ${k}: ${why}`];
        });
      }
      calls.push(r.report);
      report.tokens += r.report.tokens;
      report.cost_usd += r.report.cost_usd ?? 0;
      // A screen that failed (transport or schema error) drops only the fresh readings: silence
      // over a possibly stretched reading, while the other sections already paid for are kept.
      // Otherwise only a clear "keep" on the last attempt keeps a reading; an unclear verdict
      // after the retry drops that reading alone.
      if (r.report.error !== undefined) {
        r.report.warnings.push('screen failed; ideology readings dropped');
        candidate.ideology = undefined;
      } else {
        candidate.ideology = r.output ? applyScreen(ideology, r.output) : undefined;
      }
    }
    // Notes on divided traditions among those left without a reading (hemsida-mu5g).
    if (!unscreened && sections.has('ideology') && overviewOut && candidate.meaning) {
      const attempted = overviewOut.raw.ideology;
      const rejected = unreadTraditions(candidate.ideology).filter((k) => attempted[k] !== '');
      const before = calls.length;
      const notes = await dividedNotes(id, dividedInput(p, candidate, rejected), calls);
      for (const c of calls.slice(before)) {
        report.tokens += c.tokens;
        report.cost_usd += c.cost_usd ?? 0;
      }
      candidate.ideology = withDividedNotes(candidate.ideology, notes);
    }
    const present = Object.entries(candidate).filter(([, v]) => v !== undefined);
    if (unscreened) {
      report.analysis = p.analysis ? 'kept' : 'none';
    } else if (candidate.meaning || candidate.perspectives) {
      rawJson.analysis = analysisSchema.parse({
        basis: evidenceBasis(p),
        date: today,
        model: values.model,
        ...Object.fromEntries(present),
      });
      report.analysis = 'written';
      report.sections = present.map(([k]) => k);
    } else if ('analysis' in rawJson) {
      // A rerun that finds nothing removes texts written earlier, so nothing stale stays in the file.
      delete rawJson.analysis;
      report.analysis = 'removed';
    }
  } else if (p.analysis) {
    report.analysis = 'kept';
  }

  if (wantProgress) {
    if (progressOut) {
      // An omitted record is current too, so reruns and the pipeline leave it until evidence changes.
      rawJson.progress = toProgress(progressOut, p, { model: values.model!, date: today });
      report.progress = progressOut.omit ? 'omitted' : 'written';
      report.sections.push(progressOut.omit ? 'progress(omitted)' : 'progress');
    } else if ('progress' in rawJson && !progressAllowed(ctx)) {
      delete rawJson.progress;
      report.progress = 'removed';
    } else if (p.progress) {
      report.progress = 'kept';
    }
  } else if (p.progress) {
    report.progress = 'kept';
  }

  const failed = calls.some((c) => c.status === 'failed');
  if (
    report.analysis === 'written' ||
    report.progress === 'written' ||
    report.progress === 'omitted' ||
    report.analysis === 'removed' ||
    report.progress === 'removed'
  ) {
    writeFile(file, rawJson);
  }
  report.status = unscreened
    ? 'failed'
    : report.analysis === 'written' ||
        report.progress === 'written' ||
        report.progress === 'omitted'
      ? 'written'
      : failed
        ? 'failed'
        : 'nothing_to_say';
  return report;
}

const reports: ItemReport[] = [];
const queue = [...ids];
const workers = Array.from({ length: Math.max(1, Number(values.concurrency)) }, async () => {
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    let r: ItemReport;
    const skippedBudget = (): ItemReport => ({
      id,
      status: 'skipped_budget',
      analysis: 'none',
      progress: 'none',
      sections: [],
      tokens: 0,
      cost_usd: spentById.get(id) ?? 0,
      duration_ms: 0,
      calls: [],
    });
    if (spentUsd >= maxCost) {
      reports.push(skippedBudget());
      console.log(
        `${'skipped_budget'.padEnd(20)} ${id} (spent ${spentUsd.toFixed(2)} of ${maxCost})`,
      );
      continue;
    }
    try {
      r = await run(id);
    } catch (err) {
      if (err instanceof BudgetStop) {
        reports.push(skippedBudget());
        console.log(
          `${'skipped_budget'.padEnd(20)} ${id} (spent ${spentUsd.toFixed(2)} of ${maxCost})`,
        );
        continue;
      }
      r = {
        id,
        status: 'failed',
        analysis: 'none',
        progress: 'none',
        sections: [],
        tokens: 0,
        cost_usd: spentById.get(id) ?? 0,
        duration_ms: 0,
        calls: [],
      };
      console.error(`${id}: ${err instanceof Error ? err.message : String(err)}`);
    }
    reports.push(r);
    console.log(
      `${r.status.padEnd(20)} ${id} sections=${r.sections.join(',') || '-'} tokens=${r.tokens} cost=${r.cost_usd.toFixed(3)} ${(r.duration_ms / 1000).toFixed(0)}s`,
    );
  }
});
/** The --summary-out status (tools/lib/run-budget.ts): see the header comment. */
function stepStatus(items: readonly ItemReport[]): StepSummary['status'] {
  // A promise skipped for evidence without text is left undone, not done: `incomplete`, so a CI run
  // reports it instead of passing it off as complete.
  if (items.some((r) => r.status === 'failed' || r.status === 'skipped_missing_text'))
    return 'incomplete';
  if (items.some((r) => r.status === 'skipped_budget')) return 'budget_exceeded';
  return 'complete';
}

function stepSummary(status: StepSummary['status']): StepSummary {
  const left = reports.filter(
    (r) =>
      r.status === 'failed' || r.status === 'skipped_budget' || r.status === 'skipped_missing_text',
  );
  return {
    status,
    cost_usd: spentUsd,
    sent: reports.filter((r) => r.calls.some((c) => c.status !== 'dry_run' && c.attempts > 0))
      .length,
    cached: 0,
    skipped: reports.filter((r) => r.status.startsWith('skipped')).length,
    total: ids.length,
    remaining: status === 'failed' ? ids.length - (reports.length - left.length) : left.length,
  };
}

const t0 = Date.now();
let status: StepSummary['status'] = 'failed';
try {
  await Promise.all(workers);
  const summary = {
    run: {
      date: today,
      model: values.model,
      judge: values.judge,
      term: values.term,
      termRunning,
      sections: [...sections],
    },
    wall_ms: Date.now() - t0,
    totals: {
      promises: reports.length,
      written: reports.filter((r) => r.status === 'written').length,
      failed: reports.filter((r) => r.status === 'failed').length,
      nothing_to_say: reports.filter((r) => r.status === 'nothing_to_say').length,
      skipped: reports.filter((r) => r.status.startsWith('skipped')).length,
      skipped_missing_text: reports.filter((r) => r.status === 'skipped_missing_text').length,
      tokens: reports.reduce((s, r) => s + r.tokens, 0),
      cost_usd: spentUsd,
    },
    items: reports.sort((a, b) => a.id.localeCompare(b.id)),
  };
  writeJson(resolve(root, values.report!), summary);
  console.log(JSON.stringify(summary.totals));
  const missing = reports.filter((r) => r.status === 'skipped_missing_text');
  if (missing.length > 0) {
    console.error(
      `${missing.length} promise(s) skipped for evidence without text: ${missing.map((r) => `${r.id} [${r.missing_text?.join(', ')}]`).join('; ')}`,
    );
  }
  status = stepStatus(reports);
} finally {
  if (values['summary-out']) writeStepSummary(resolve(values['summary-out']), stepSummary(status));
}
if (status !== 'complete') process.exit(1);
