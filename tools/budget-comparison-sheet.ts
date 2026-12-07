/**
 * Year-over-year budget comparison sheet (hemsida-4np.15).
 *   node --experimental-strip-types tools/budget-comparison-sheet.ts [--term 2022-2026]
 *     [--id-prefix tido-] [--only <promise-id>] [--store <riksdag-store.json>]
 *     [--cache tools/out/riksdag-text] [--out tools/out] [--dry-run]
 *
 * For every linked bet/prop budget evidence (utgiftsområde) on a promise, finds the prior-year
 * counterpart (same organ+title, previous riksmöte, inside the term/store) and reports:
 *   - `linked`: the counterpart is already evidence on the promise (the normal case, since
 *     ingestion is chronological) -- compares the two documents' own `figures` (fetching and
 *     extracting them from the full text when a document has none yet).
 *   - `gap`: the counterpart exists in the store but was never linked (the candidate search can
 *     miss a budget bet, e.g. HC01SoU1 for tido-nationell-forlossningsplan) -- proposes it as a
 *     new evidence entry with its own figures, for a human/model to add in the same PR.
 *   - `first_in_term`: no earlier in-term riksmöte exists -- falls back to the promise's own
 *     existing ESV baseline (`kind: "budget"` evidence), if any.
 * Writes tools/out/budget-comparison-<term>.{json,md}. Never edits a promise file, never sets a
 * verdict: this is a read-only sheet for later use (docs/data-model.md "Evidence figures and the
 * three tiers"; see also `bd recall budget-intention-evidence-design`).
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  esvBaselines,
  figuresFromPassages,
  isFigureBearingEvidence,
  lookupPriorYear,
  matchFigures,
  proposeEvidence,
  type ComparisonMatch,
  type EsvBaseline,
  type ProposedEvidence,
} from './lib/budget-comparison.ts';
import { deriveTerms, distinctiveTerms, findPassages, type StoreDoc } from './lib/eval-brief.ts';
import { writeJsonAtomic } from './lib/json.ts';
import { defaultStorePath, loadStore } from './lib/riksdag-ingest.ts';
import { annotateParagraphs, createTextFetcher, parseRiksdagText } from './lib/riksdag-text.ts';
import { promiseSchema } from './lib/schema.ts';
import type { Evidence, EvidenceFigure, PromiseRecord } from './lib/schema.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: {
    term: { type: 'string', default: '2022-2026' },
    'id-prefix': { type: 'string' },
    only: { type: 'string' },
    store: { type: 'string' },
    cache: { type: 'string', default: resolve(root, 'tools/out/riksdag-text') },
    out: { type: 'string', default: resolve(root, 'tools/out') },
    'dry-run': { type: 'boolean', default: false },
  },
});
const term = values.term!;
const dryRun = values['dry-run']!;
const storePath = values.store ? resolve(values.store) : defaultStorePath(root, term);

const promisesDir = resolve(root, 'src/data', term, 'promises');
let files = readdirSync(promisesDir)
  .filter((f) => f.endsWith('.json'))
  .sort();
if (values['id-prefix']) files = files.filter((f) => f.startsWith(values['id-prefix']!));
const promises = files
  .map((f) => promiseSchema.parse(JSON.parse(readFileSync(resolve(promisesDir, f), 'utf-8'))))
  .filter((p) => !values.only || p.id === values.only) as PromiseRecord[];

const store = loadStore(storePath, term);
const documents = store.documents as unknown as Record<string, StoreDoc>;

interface DocRef {
  dok_id: string;
  title: string;
  rm: string;
  date: string;
}

type CaseResult =
  | { status: 'first_in_term'; baselines: EsvBaseline[]; currentFigures: EvidenceFigure[] }
  | { status: 'not_in_store'; reason: string }
  | {
      status: 'linked';
      prior: DocRef;
      currentFigures: EvidenceFigure[];
      priorFigures: EvidenceFigure[];
      matches: ComparisonMatch[];
    }
  | {
      status: 'gap';
      prior: DocRef;
      currentFigures: EvidenceFigure[];
      proposed: ProposedEvidence;
      matches: ComparisonMatch[];
    };

interface SheetCase {
  promise_id: string;
  promise_title: string;
  current: DocRef;
  result: CaseResult;
}

function toRef(d: Pick<StoreDoc, 'dok_id' | 'titel' | 'rm' | 'datum'>): DocRef {
  return { dok_id: d.dok_id, title: d.titel, rm: d.rm, date: d.datum };
}

async function main(): Promise<void> {
  const fetchText = createTextFetcher({ cacheDir: resolve(values.cache!) });
  const paragraphCache = new Map<string, ReturnType<typeof annotateParagraphs> | null>();
  async function paragraphsOf(dokId: string, doktyp: string) {
    if (paragraphCache.has(dokId)) return paragraphCache.get(dokId)!;
    const raw = dryRun ? null : await fetchText(dokId);
    const ps = raw === null ? null : annotateParagraphs(parseRiksdagText(raw), doktyp);
    paragraphCache.set(dokId, ps);
    return ps;
  }

  const cases: SheetCase[] = [];
  for (const promise of promises) {
    const dokIds = new Set(promise.evidence.filter(isFigureBearingEvidence).map((e) => e.dok_id));
    const terms = deriveTerms({
      id: promise.id,
      title: promise.title,
      keywords: promise.keywords,
      quote: promise.description,
    });
    const distinctive = distinctiveTerms({
      id: promise.id,
      title: promise.title,
      keywords: promise.keywords,
      quote: promise.description,
    });

    for (const e of promise.evidence) {
      if (!isFigureBearingEvidence(e)) continue;
      const doc = documents[e.dok_id];
      if (!doc) {
        cases.push({
          promise_id: promise.id,
          promise_title: promise.title,
          current: { dok_id: e.dok_id, title: e.title, rm: '', date: e.date },
          result: { status: 'not_in_store', reason: `${e.dok_id} is not in the ${term} store` },
        });
        continue;
      }
      const status = lookupPriorYear(doc, documents, dokIds);
      if (status.status === 'not_applicable') continue; // not a budget bet/prop; out of scope
      const current = toRef(doc);

      async function figuresOf(
        d: StoreDoc,
        existing: Evidence | undefined,
      ): Promise<EvidenceFigure[]> {
        if (existing && isFigureBearingEvidence(existing) && existing.figures?.length) {
          return existing.figures;
        }
        const paragraphs = await paragraphsOf(d.dok_id, d.doktyp);
        if (!paragraphs) return [];
        return figuresFromPassages(findPassages(paragraphs, terms, 6, distinctive));
      }

      if (status.status === 'first_in_term') {
        const currentFigures = await figuresOf(doc, e);
        cases.push({
          promise_id: promise.id,
          promise_title: promise.title,
          current,
          result: { status: 'first_in_term', baselines: esvBaselines(promise), currentFigures },
        });
        continue;
      }

      const priorRef = toRef(status.prior);
      const currentFigures = await figuresOf(doc, e);

      if (status.status === 'linked') {
        const priorEvidence = promise.evidence.find(
          (ev) => isFigureBearingEvidence(ev) && ev.dok_id === status.prior.dok_id,
        );
        const priorFigures = await figuresOf(status.prior, priorEvidence);
        cases.push({
          promise_id: promise.id,
          promise_title: promise.title,
          current,
          result: {
            status: 'linked',
            prior: priorRef,
            currentFigures,
            priorFigures,
            matches: matchFigures(currentFigures, priorFigures),
          },
        });
      } else {
        const priorFigures = await figuresOf(status.prior, undefined);
        cases.push({
          promise_id: promise.id,
          promise_title: promise.title,
          current,
          result: {
            status: 'gap',
            prior: priorRef,
            currentFigures,
            proposed: proposeEvidence(status.prior, priorFigures),
            matches: matchFigures(currentFigures, priorFigures),
          },
        });
      }
    }
  }

  const counts = {
    total: cases.length,
    linked: cases.filter((c) => c.result.status === 'linked').length,
    gap: cases.filter((c) => c.result.status === 'gap').length,
    first_in_term: cases.filter((c) => c.result.status === 'first_in_term').length,
    not_in_store: cases.filter((c) => c.result.status === 'not_in_store').length,
  };
  console.log(`${term}: ${counts.total} linked budget bet/prop entries checked`);
  console.log(`  linked (prior year already evidence):  ${counts.linked}`);
  console.log(`  gap (prior year not linked, proposed):  ${counts.gap}`);
  console.log(`  first in-term year (ESV baseline):      ${counts.first_in_term}`);
  console.log(`  not in the store:                       ${counts.not_in_store}`);

  if (dryRun) {
    console.log('--dry-run: no full text fetched, nothing written');
    return;
  }

  const outDir = resolve(values.out!);
  mkdirSync(outDir, { recursive: true });
  const report = { term, generated_at: new Date().toISOString(), counts, cases };
  writeJsonAtomic(resolve(outDir, `budget-comparison-${term}.json`), report);
  writeFileSync(resolve(outDir, `budget-comparison-${term}.md`), renderMarkdown(report));
  console.log(`report: ${resolve(outDir, `budget-comparison-${term}.md`)}`);
}

function formatMnKr(n: number): string {
  return n.toLocaleString('sv-SE');
}

function renderMatch(m: ComparisonMatch): string {
  return (
    `  - ${m.current.year}: ${formatMnKr(m.current.amount)} mn kr vs ${m.prior.year}: ` +
    `${formatMnKr(m.prior.amount)} mn kr (Δ ${formatMnKr(m.deltaMnKr)} mn kr` +
    `${m.deltaPercent !== null ? `, ${m.deltaPercent.toFixed(1)}%` : ''}, year gap ${m.yearGap})\n` +
    `    current: "${m.current.quote}"\n` +
    `    prior:   "${m.prior.quote}"`
  );
}

function renderMarkdown(report: {
  term: string;
  generated_at: string;
  counts: Record<string, number>;
  cases: SheetCase[];
}): string {
  const lines: string[] = [
    `# Budget comparison sheet — ${report.term}`,
    '',
    `Generated ${report.generated_at}. Facts only, no verdict; never written back to a promise file.`,
    '',
    `- linked: ${report.counts.linked}`,
    `- gap (proposed evidence): ${report.counts.gap}`,
    `- first in-term year: ${report.counts.first_in_term}`,
    `- not in store: ${report.counts.not_in_store}`,
    '',
  ];
  for (const c of report.cases) {
    lines.push(`## ${c.promise_id}: ${c.current.title} (${c.current.dok_id})`, '');
    const r = c.result;
    if (r.status === 'not_in_store') {
      lines.push(r.reason, '');
      continue;
    }
    if (r.status === 'first_in_term') {
      lines.push('First in-term year: no earlier in-term riksmöte in the store.');
      if (r.baselines.length === 0) {
        lines.push('No existing ESV baseline (`kind: "budget"`) evidence on this promise yet.');
      } else {
        for (const b of r.baselines) {
          lines.push(
            `- ESV baseline ${b.anslag}: ${formatMnKr(b.amounts.before)} -> ${formatMnKr(b.amounts.after)} mn kr ` +
              `(${b.years.from}->${b.years.to}, tier ${b.tier ?? 'none'})`,
          );
        }
      }
      if (r.currentFigures.length === 0) {
        lines.push('No amount figures found in this document to compare against the baseline(s).');
      } else {
        lines.push('', "This document's own figures (compare against the ESV baseline(s) above):");
        for (const f of r.currentFigures) {
          lines.push(`  - ${f.year}: ${formatMnKr(f.amount)} mn kr -- "${f.quote}"`);
        }
      }
      lines.push('');
      continue;
    }
    lines.push(`Prior-year counterpart: ${r.prior.title} (${r.prior.dok_id}, rm ${r.prior.rm})`);
    if (r.status === 'gap') {
      lines.push(
        '**Gap**: not linked as evidence on this promise yet. Proposed evidence entry (review before adding):',
        '',
        '```json',
        JSON.stringify(r.proposed, null, 2),
        '```',
        '',
      );
    } else {
      lines.push('Already linked as evidence on this promise.', '');
    }
    if (r.matches.length === 0) {
      lines.push('No amount figures found on either document to compare.');
    } else {
      lines.push('Candidate figure pairs (closest parsed years first):');
      for (const m of r.matches) lines.push(renderMatch(m));
    }
    lines.push('');
  }
  return lines.join('\n');
}

await main();
