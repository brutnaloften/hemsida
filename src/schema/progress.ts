/**
 * Klart / Återstår / Motverkar: short, cited lists of what a promise's documents show is done, what
 * part of the promise they do not deliver, and what works against it (bead hemsida-jpgr,
 * docs/design/analys-page.md, "Promise page: the verdict box with Klart / Återstår").
 *
 * An optional top-level field of a promise file. A promise without it (every file written before
 * this field existed, and every older term) is valid unchanged and looks as it does today; no
 * backfill. The lists are measured with the starting-point rule (docs/data-model.md): a proposal
 * that changes nothing from where things stood when the promise was made goes under `remaining`,
 * never `done`.
 *
 * `omitted: true` records a deliberate decision to show no lists (hemsida-agri): they would only
 * repeat the verdict reasoning or restate the promise, for instance a promise with a single part
 * and nothing done. The lists are then empty, the site shows the verdict box without them, and the
 * record is current like any other, so a rerun or the pipeline does not write the lists again
 * until the evidence changes. Optional, so every file written before it is valid unchanged.
 *
 * The stored lines never carry time words ("ännu", "än så länge"); the site's heading carries the
 * time (Återstår while the term runs, Inte genomfört after), so a line stays true when the term
 * ends.
 */
import { z } from 'zod';
import { BASIS_PATTERN } from './basis.ts';
import { authorSchema } from './perspectives.ts';

/** Whole-word alternation; `\b` is ASCII-only, so it misses "ännu". */
const words = (alternatives: string) =>
  new RegExp(String.raw`(?<![\p{L}\d])(?:${alternatives})(?![\p{L}\d])`, 'iu');

/** Words that tie a line to the moment it was written. */
export const PROGRESS_TIME_WORDS = words(
  String.raw`ännu|än så länge|hittills|fortfarande|inte hunnit|hunnit|i nuläget|just nu|för tillfället|återstår`,
);
/** Judging adjectives a plain statement does without. */
export const PROGRESS_JUDGEMENT_WORDS = words(
  String.raw`bara|endast|enbart|äntligen|tyvärr|lyckligtvis|glädjande|beklagligt`,
);

export const progressLineSchema = z
  .object({
    text: z
      .string()
      .min(20)
      .max(220)
      .refine((t) => !PROGRESS_TIME_WORDS.test(t), {
        message: 'a progress line carries no time words (the heading carries the time)',
      })
      .refine((t) => !PROGRESS_JUDGEMENT_WORDS.test(t), {
        message: 'a progress line is a plain statement without judging words (bara, endast, ...)',
      }),
    /** Evidence the line rests on, as `progressCiteId` gives it. */
    cites: z.array(z.string().min(1)).default([]),
  })
  .strict();

const lines = z.array(progressLineSchema).max(4).default([]);

export const progressSchema = z
  .object({
    basis: z.string().regex(BASIS_PATTERN, 'expected a 16-character hex fingerprint'),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD'),
    by: authorSchema,
    model: z.string().min(1).optional(),
    done: lines,
    remaining: lines,
    against: lines,
    /** No lists on purpose: they would only repeat the reasoning or the promise. */
    omitted: z.literal(true).optional(),
  })
  .strict()
  .refine(
    (p) =>
      !p.omitted || (p.done.length === 0 && p.remaining.length === 0 && p.against.length === 0),
    { path: ['omitted'], message: 'omitted progress has no lines' },
  )
  .refine((p) => p.by !== 'ai' || p.model !== undefined, {
    path: ['model'],
    message: 'model is required when the lists are written by a model',
  });

export type ProgressLine = z.infer<typeof progressLineSchema>;
export type Progress = z.infer<typeof progressSchema>;

/** The evidence fields `progressCiteId` and the checks read; structural, to avoid importing promise.ts. */
export interface CitableEvidence {
  kind: string;
  dok_id?: string;
  relevance?: string;
  anslag?: { kod: string };
  series?: string;
}

/**
 * The id a progress line cites an evidence entry by: a Riksdag document's `dok_id`, `budget:<kod>`
 * for budget evidence, `statistic:<series>` for a statistic. Agreement entries are not citable.
 */
export function progressCiteId(e: CitableEvidence): string | undefined {
  if (e.kind === 'agreement') return undefined;
  if (e.kind === 'budget') return e.anslag ? `budget:${e.anslag.kod}` : undefined;
  if (e.kind === 'statistic') return e.series ? `statistic:${e.series}` : undefined;
  return e.dok_id;
}

/** Verdicts with no lists: nothing has been judged, so there is nothing to list. */
const NO_PROGRESS = new Set(['unassessed', 'no_evidence', 'not_assessable']);

/** The evidence fields the decided-part rule reads; structural, like `CitableEvidence`. */
export interface DecidableEvidence extends CitableEvidence {
  date?: string;
  tier?: string;
}

/** Verdicts whose promise page shows the lists at all (hemsida-144y). */
export const LIST_VERDICTS: ReadonlySet<string> = new Set(['partially_fulfilled', 'in_progress']);

/**
 * A line text that describes a proposal rather than a decision ("Utskottet föreslår ...",
 * "Regeringen föreslog ..."). Such a line is never Klart, whatever it cites (hemsida-144y).
 */
export const PROPOSAL_TEXT = /\bföresl(?:år|og|agit|ås|ogs|agits)\b/i;

export interface DecidedOptions {
  /** When the promise was made (YYYY-MM-DD): a document dated before it is not a decided part. */
  promiseDate?: string;
  /**
   * Whether a betänkande decided one of the given linked propositions, with a recorded chamber
   * decision that is not vilande (`tools/lib/decided-by.ts`). The tools pass it from the cached
   * document XML; without it (the site, which has no XML) a betänkande counts when the promise has
   * a linked `full`/`partial` proposition.
   */
  betDecides?: (betDokId: string, propDokIds: readonly string[]) => boolean;
}

const delivers = (e: DecidableEvidence) => e.relevance === 'full' || e.relevance === 'partial';

/**
 * The cite ids of the evidence entries that deliver a decided part of the promise (owner rule,
 * hemsida-144y): an issued law (`sfs`), a budget entry with a tier (an untiered entry never
 * qualifies a verdict, so it decides nothing either), or a betänkande that decided a linked
 * proposition. A betänkande alone only rejects motions (docs/data-model.md), and one adopted as
 * vilande leaves the decision to the next Riksdag, so neither is a decided part. All with relevance
 * `full`/`partial` and dated on or after the promise. A directive, an inquiry, a proposal, a
 * motion or a skrivelse is never a decided part.
 */
export function decidedCiteIds(
  evidence: readonly DecidableEvidence[],
  { promiseDate, betDecides }: DecidedOptions = {},
): Set<string> {
  const early = (e: DecidableEvidence) =>
    promiseDate !== undefined && e.date !== undefined && e.date < promiseDate;
  const props = evidence.flatMap((e) =>
    e.kind === 'prop' && delivers(e) && e.dok_id ? [e.dok_id] : [],
  );
  const out = new Set<string>();
  for (const e of evidence) {
    const id = progressCiteId(e);
    if (id === undefined || !delivers(e) || early(e)) continue;
    const decided =
      e.kind === 'sfs' ||
      (e.kind === 'budget' && e.tier !== undefined) ||
      (e.kind === 'bet' && props.length > 0 && (betDecides === undefined || betDecides(id, props)));
    if (decided) out.add(id);
  }
  return out;
}

/** Cite ids of motions: a motion is never Klart, so a line citing one is not shown under it. */
export function motionIds(evidence: readonly DecidableEvidence[]): Set<string> {
  return new Set(evidence.flatMap((e) => (e.kind === 'mot' && e.dok_id ? [e.dok_id] : [])));
}

/**
 * Whether a done line describes a decided part: it cites a decided document (`decidedCiteIds`),
 * cites no motion, and its text is not a proposal (`PROPOSAL_TEXT`).
 */
export function isDecidedLine(
  line: Pick<ProgressLine, 'text' | 'cites'>,
  decided: ReadonlySet<string>,
  motions: ReadonlySet<string>,
): boolean {
  return (
    line.cites.some((c) => decided.has(c)) &&
    !line.cites.some((c) => motions.has(c)) &&
    !PROPOSAL_TEXT.test(line.text)
  );
}

/**
 * The lists the promise page shows, or undefined for none (owner rule, hemsida-144y): only when
 * part of the promise is decided and part is not. That is a `partially_fulfilled` or `in_progress`
 * promise with at least one Klart line that is decided (`isDecidedLine`) and at least one Återstår
 * line. Other Klart lines (an inquiry, a proposal, a motion) are dropped. Every other verdict gets
 * no lists, `fulfilled` and `broken` included, so a record written under the earlier rules stays
 * valid and simply shows nothing. Does not check staleness or `omitted`; the caller does.
 */
export function shownProgressLists(
  p: {
    verdict: { value: string };
    evidence: readonly DecidableEvidence[];
    progress: Pick<Progress, 'done' | 'remaining' | 'against'>;
  },
  options: DecidedOptions = {},
): Pick<Progress, 'done' | 'remaining' | 'against'> | undefined {
  if (!LIST_VERDICTS.has(p.verdict.value)) return undefined;
  const decided = decidedCiteIds(p.evidence, options);
  const motions = motionIds(p.evidence);
  const done = p.progress.done.filter((l) => isDecidedLine(l, decided, motions));
  if (done.length === 0 || p.progress.remaining.length === 0) return undefined;
  return { done, remaining: p.progress.remaining, against: p.progress.against };
}

/** One problem with a promise's `progress` against its verdict and evidence. */
export interface ProgressIssue {
  path: (string | number)[];
  message: string;
}

/**
 * The verdict-dependent list rules (docs/design/analys-page.md, "What the lists show"). Returns the
 * problems rather than taking a Zod context so tools can run it on a draft too.
 */
export function progressIssues(p: {
  verdict: { value: string };
  evidence: readonly CitableEvidence[];
  progress: Progress;
}): ProgressIssue[] {
  const issues: ProgressIssue[] = [];
  const v = p.verdict.value;
  const { done, remaining, against } = p.progress;
  const add = (path: (string | number)[], message: string) =>
    issues.push({ path: ['progress', ...path], message });
  if (NO_PROGRESS.has(v)) {
    add([], `no progress lists on a promise with verdict ${v}`);
    return issues;
  }
  // Deliberately without lists: the verdict rules on the lists do not apply.
  if (p.progress.omitted) return issues;
  if (v === 'fulfilled') {
    if (done.length === 0) add(['done'], 'a fulfilled promise lists at least one done line');
    if (remaining.length > 0) add(['remaining'], 'a fulfilled promise has nothing remaining');
    if (against.length > 0) add(['against'], 'a fulfilled promise has nothing against it');
  } else if (v === 'partially_fulfilled') {
    if (done.length === 0) add(['done'], 'a partially fulfilled promise lists what is done');
    if (remaining.length === 0) {
      add(['remaining'], 'a partially fulfilled promise lists what the law does not deliver');
    }
  } else if (v === 'broken') {
    if (against.length === 0) add(['against'], 'a broken promise lists what works against it');
    if (remaining.length > 0) add(['remaining'], 'a broken promise has no remaining list');
  } else if (remaining.length === 0) {
    // in_progress, unfulfilled, abandoned, expired
    add(['remaining'], `a promise with verdict ${v} lists what is not delivered`);
  }

  const relevance = new Map<string, string>();
  for (const e of p.evidence) {
    const id = progressCiteId(e);
    if (id !== undefined) relevance.set(id, e.relevance ?? '');
  }
  const check = (key: 'done' | 'remaining' | 'against', allowed: (r: string) => boolean) => {
    p.progress[key].forEach((line, i) => {
      if (key !== 'remaining' && line.cites.length === 0) {
        add([key, i, 'cites'], `a ${key} line cites at least one evidence entry`);
      }
      line.cites.forEach((c, j) => {
        const r = relevance.get(c);
        if (r === undefined) {
          add([key, i, 'cites', j], `${c} is not an evidence entry of this promise`);
        } else if (!allowed(r)) {
          add([key, i, 'cites', j], `a ${key} line may not cite ${c} (relevance ${r})`);
        }
      });
    });
  };
  check('done', (r) => r === 'full' || r === 'partial');
  check('remaining', () => true);
  check('against', (r) => r === 'contradicts');
  return issues;
}
