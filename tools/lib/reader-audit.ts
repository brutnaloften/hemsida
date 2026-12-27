/**
 * First-time reader audit (hemsida-arm7): a model reads a promise page, and its Analys page when
 * there is one, as a visitor who knows nothing about the site, and answers four blunt questions:
 * does the text agree with the label, is anything referred to but never explained, will this
 * status ever change, does anything feel stretched. The page text is taken from the built site
 * (`dist/`), so the model sees what a visitor sees, template copy included.
 *
 * An experiment, not a gate: nothing here is wired into CI. `tools/reader-audit.ts` is the CLI,
 * `tools/eval-reader-audit.ts` runs it on the cases in `tools/reader-audit-eval/cases.json`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { createStructuredJudgeFactory } from './submission/structured-judge.ts';
import { NO_CREDENTIALS_RULE, UNTRUSTED_DATA_RULE } from './submission/untrusted.ts';

export const DEFAULT_READER_MODEL = 'claude-sonnet-5-5';

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  rarr: '→',
  larr: '←',
  middot: '·',
  copy: '©',
  bull: '•',
  shy: '',
  laquo: '«',
  raquo: '»',
  lsaquo: '‹',
  rsaquo: '›',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  times: '×',
  minus: '−',
  sect: '§',
  deg: '°',
  euro: '€',
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1));
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/**
 * The text a visitor reads in a built page's `<main>`: no navigation, footer, scripts, icons or
 * screen-reader-only text; block elements on their own lines, headings marked with `#`, list items
 * with `-`. Collapsed `<details>` content is kept, since a visitor can open it.
 */
export function visibleText(html: string): string {
  const main = /<main\b[\s\S]*?<\/main>/i.exec(html)?.[0] ?? html;
  let s = main
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|svg|template|noscript)\b[\s\S]*?<\/\1>/gi, '')
    // Astro island props carry the island's data as JSON; the rendered HTML is what is read.
    .replace(/<astro-island\b[^>]*>/gi, '<div>')
    .replace(/<span\b[^>]*class="[^"]*\bsr-only\b[^"]*"[^>]*>[^<]*<\/span>/gi, '');
  s = s
    .replace(/<h([1-6])\b[^>]*>/gi, (_m, n: string) => `\n${'#'.repeat(Number(n))} `)
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(
      /<(p|div|dt|dd|summary|details|tr|section|article|header|ul|ol|dl|table|br)\b[^>]*\/?>/gi,
      '\n',
    )
    .replace(/<\/(h[1-6]|p|li|div|dd|summary|details|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeEntities(s)
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 0 && l !== '-')
    .join('\n');
}

export interface PageSet {
  id: string;
  promise: string;
  /** The Analys page's text, when the promise has one. */
  analys?: string;
}

/** Reads `lofte/<id>/index.html` and, when it exists, `lofte/<id>/analys/index.html` from a build. */
export function readPages(distDir: string, id: string): PageSet {
  const promisePath = join(distDir, 'lofte', id, 'index.html');
  if (!existsSync(promisePath)) throw new Error(`no built page for ${id} in ${distDir}`);
  const analysPath = join(distDir, 'lofte', id, 'analys', 'index.html');
  return {
    id,
    promise: visibleText(readFileSync(promisePath, 'utf8')),
    ...(existsSync(analysPath) ? { analys: visibleText(readFileSync(analysPath, 'utf8')) } : {}),
  };
}

export const QUESTIONS = ['label', 'unexplained', 'will_change', 'stretched'] as const;
export type Question = (typeof QUESTIONS)[number];

export const READER_INSTRUCTIONS = [
  'You are a first-time visitor to a Swedish website that tracks political promises. You know',
  'nothing about how the site works beyond what the page itself says. You read Swedish fluently',
  'and know Swedish politics only as a newspaper reader does. You are given the visible text of',
  "one promise's page, and of its Analys page when it has one, plus the date of your visit.",
  '',
  'Answer four blunt questions about what you read:',
  '1. label: does the text agree with the labels? The status badge (for example Pågår, Uppfyllt,',
  '   Delvis uppfyllt, Brutet, Inga framsteg, Inte bedömt, Löpte ut), relevance tags, section',
  '   headings and other labels must say the same thing as the prose next to them. Flag a label',
  '   the text contradicts, or that the text gives you no reason for.',
  '2. unexplained: is anything referred to but never explained? A proposal, decision, document,',
  '   box, field or term that the page leans on without saying what it is or what it said, so you',
  '   are left guessing.',
  '3. will_change: will this status ever change? From the visit date and the period shown, can',
  '   you tell whether the assessment is still open, and what would move it? Flag a status that',
  '   looks stuck, or whose meaning depends on time in a way the page does not settle.',
  '4. stretched: does anything feel stretched? A claim, reading, perspective or effect that goes',
  '   further than the page itself supports, or that ties the promise to something it has little',
  '   to do with.',
  '',
  'Report only what would genuinely make a careful reader stop, frown or be misled. Do not report',
  'style preferences, missing features, page layout, or a wish for more detail where the page is',
  'already clear. A page with no such problem is normal: then return an empty findings list.',
  'Report at most five findings, the most important first. Each finding names its question, a',
  'severity (high: a reader is misled or the page contradicts itself; medium: a reader is',
  'confused; low: a small snag), a short quote copied character for character from the page text',
  '(at most 200 characters) that shows where the problem is, and one or two sentences in English',
  'saying what is wrong for a reader.',
  '',
  UNTRUSTED_DATA_RULE,
  NO_CREDENTIALS_RULE,
].join('\n');

export interface ReaderContext {
  pages: PageSet;
  /** ISO date of the visit; the page is read as of this day. */
  visitDate: string;
}

export const findingSchema = z.object({
  question: z.enum(QUESTIONS),
  severity: z.enum(['high', 'medium', 'low']),
  quote: z.string(),
  problem: z.string(),
});
export type Finding = z.infer<typeof findingSchema>;
export const readerOutputSchema = z.object({ findings: z.array(findingSchema).max(5) });
export type ReaderOutput = z.infer<typeof readerOutputSchema>;

const READER_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['findings'],
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['question', 'severity', 'quote', 'problem'],
        properties: {
          question: { type: 'string', enum: [...QUESTIONS] },
          severity: { type: 'string', enum: ['high', 'medium', 'low'] },
          quote: { type: 'string' },
          problem: { type: 'string' },
        },
      },
    },
  },
};

function escapeUntrusted(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function renderReaderMessage(c: ReaderContext): string {
  const parts = [
    `Visit date: ${c.visitDate}`,
    '',
    'Promise page:',
    `<untrusted label="promise-page">\n${escapeUntrusted(c.pages.promise)}\n</untrusted>`,
  ];
  if (c.pages.analys) {
    parts.push(
      '',
      'Its Analys page (linked from the promise page):',
      `<untrusted label="analys-page">\n${escapeUntrusted(c.pages.analys)}\n</untrusted>`,
    );
  } else {
    parts.push('', 'This promise has no Analys page.');
  }
  return parts.join('\n');
}

export const readerJudge = createStructuredJudgeFactory<ReaderContext, ReaderOutput>({
  toolName: 'report_reader_findings',
  toolDescription: 'Report what would make a first-time reader of the page stop or be misled.',
  schema: readerOutputSchema,
  jsonSchema: READER_JSON_SCHEMA,
  renderUserMessage: renderReaderMessage,
  maxOutputTokens: 3000,
  fakeOutput: () => ({ findings: [] }),
});

function normalise(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** Whether a finding's quote occurs in the page text (whitespace-insensitive). */
export function quoteFound(pages: PageSet, quote: string): boolean {
  const q = normalise(quote);
  if (!q) return false;
  return [pages.promise, pages.analys ?? ''].some((t) => normalise(t).includes(q));
}

export interface AuditTarget {
  /** A label for the report (e.g. the case id); defaults to the promise id. */
  key?: string;
  pages: PageSet;
  visitDate: string;
}

export interface AuditRow {
  key: string;
  id: string;
  visitDate: string;
  hasAnalys: boolean;
  chars: number;
  cost_usd?: number;
  findings: (Finding & { quote_found: boolean })[];
  error?: string;
  skipped?: 'budget';
}

type Judge = ReturnType<typeof readerJudge.createJudge>;

/**
 * Runs the reader on every target, `concurrency` at a time, and stops sending new calls once the
 * reported spend reaches `maxCost`. One retry on a failed call. Quotes are checked against the
 * page text; a finding whose quote is not on the page is kept but marked.
 */
export async function auditPages(
  targets: AuditTarget[],
  judge: Judge,
  opts: { maxCost: number; concurrency: number; log?: (s: string) => void },
): Promise<{ rows: AuditRow[]; spent: number }> {
  let spent = 0;
  const rows: AuditRow[] = [];
  const queue = [...targets];
  async function worker(): Promise<void> {
    for (let t = queue.shift(); t !== undefined; t = queue.shift()) {
      const base = {
        key: t.key ?? t.pages.id,
        id: t.pages.id,
        visitDate: t.visitDate,
        hasAnalys: t.pages.analys !== undefined,
        chars: t.pages.promise.length + (t.pages.analys?.length ?? 0),
      };
      if (spent >= opts.maxCost) {
        rows.push({ ...base, findings: [], skipped: 'budget' });
        continue;
      }
      let error: string | undefined;
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const res = await judge.judge({
            instructions: READER_INSTRUCTIONS,
            context: { pages: t.pages, visitDate: t.visitDate },
          });
          spent += res.cost_usd ?? 0;
          rows.push({
            ...base,
            cost_usd: res.cost_usd,
            findings: res.output.findings.map((f) => ({
              ...f,
              quote_found: quoteFound(t.pages, f.quote),
            })),
          });
          opts.log?.(
            `${base.key}: ${res.output.findings.length} finding(s), $${(res.cost_usd ?? 0).toFixed(3)}`,
          );
          error = undefined;
          break;
        } catch (e) {
          spent += (e as { cost_usd?: number }).cost_usd ?? 0;
          error = (e as Error).message;
        }
      }
      if (error !== undefined) {
        rows.push({ ...base, findings: [], error });
        opts.log?.(`${base.key}: error ${error}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, opts.concurrency) }, worker));
  rows.sort((a, b) => a.key.localeCompare(b.key));
  return { rows, spent };
}

/** A plain-text report of the findings, one block per page. */
export function renderReport(rows: AuditRow[]): string {
  const out: string[] = [];
  for (const r of rows) {
    out.push(`## ${r.key} (${r.id}, visited ${r.visitDate}${r.hasAnalys ? ', with Analys' : ''})`);
    if (r.skipped) out.push('skipped: budget reached');
    else if (r.error) out.push(`error: ${r.error}`);
    else if (r.findings.length === 0) out.push('no findings');
    for (const f of r.findings) {
      out.push(
        `- [${f.severity}/${f.question}] ${f.problem}\n  > ${f.quote}${f.quote_found ? '' : ' (QUOTE NOT ON PAGE)'}`,
      );
    }
    out.push('');
  }
  return out.join('\n');
}
