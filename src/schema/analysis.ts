/**
 * The Analys page of a promise (bead hemsida-jpgr, docs/design/analys-page.md): what the promise
 * means in practice, angled perspectives, cost and effects from the impact assessment, and how political
 * traditions with a direct stake in it can read it. An optional top-level field of a promise file; a promise
 * without it has no Analys page, and every existing file is valid unchanged.
 *
 * Each section records who wrote it (`by`). The site shows its small AI tag only on `by: "ai"`
 * sections. `basis` (src/schema/basis.ts) marks the whole analysis stale when the promise's
 * verdict or evidence changes.
 */
import { z } from 'zod';
import { BASIS_PATTERN } from './basis.ts';
import { authorSchema, perspectivesSchema } from './perspectives.ts';

const cites = z.array(z.string().min(1)).min(1);

export const affectedGroupSchema = z
  .object({
    group: z.string().min(2).max(60),
    text: z.string().min(20).max(300),
    cites,
  })
  .strict();

export const meaningSchema = z
  .object({
    by: authorSchema,
    text: z.string().min(60).max(700),
    /** "Vem påverkas?": 2 to 5 groups, each from a cited document. */
    affected: z.array(affectedGroupSchema).min(2).max(5).optional(),
    /** Documents the text uses: Riksdag `dok_id`s of the promise's evidence or its source id. */
    cites,
  })
  .strict();

export const effectFigureSchema = z
  .object({
    /** As the document writes it, e.g. "0,15". */
    value: z.string().min(1).max(20),
    unit: z.string().min(1).max(30),
    text: z.string().min(10).max(200),
    /** Verbatim from the impact assessment; contains `value`. */
    quote: z.string().min(20).max(400),
  })
  .strict()
  .refine((f) => f.quote.includes(f.value), {
    path: ['quote'],
    message: 'the quote must contain the figure',
  });

export const effectsSchema = z
  .object({
    by: authorSchema,
    /** The `dok_id` of the prop, sou or ds whose impact assessment this is. */
    doc: z.string().min(1),
    figures: z.array(effectFigureSchema).max(3).default([]),
    notes: z.array(z.string().min(20).max(300)).max(4).default([]),
  })
  .strict()
  .refine((e) => e.figures.length > 0 || e.notes.length > 0, {
    message: 'effects need a figure or a note (leave the section out otherwise)',
  });

/** The four traditions, in the fixed order the page shows them. */
export const IDEOLOGIES = ['liberalism', 'conservatism', 'socialism', 'ecologism'] as const;

const ideologyText = z.string().min(80).max(450).optional();
/**
 * Why a tradition has no reading (hemsida-mu5g): it is divided on the matter, or the promise falls
 * outside what it mainly cares about. There is no third kind: a tradition that does have a stake
 * gets a reading or nothing.
 */
export const SILENCE_KINDS = ['divided', 'outside'] as const;
export const silentNoteSchema = z
  .object({ why: z.enum(SILENCE_KINDS), text: z.string().min(40).max(250) })
  .strict();

/**
 * Each reading is optional on its own (hemsida-7gt3): a tradition only has one when it has a
 * direct stake in the promise from its own concerns. A tradition without a reading may instead
 * have a short note in `silent` saying why (hemsida-mu5g). At least one reading or note is
 * required; with none the section is left out.
 */
export const ideologySchema = z
  .object({
    by: authorSchema,
    liberalism: ideologyText,
    conservatism: ideologyText,
    socialism: ideologyText,
    ecologism: ideologyText,
    silent: z
      .object({
        liberalism: silentNoteSchema.optional(),
        conservatism: silentNoteSchema.optional(),
        socialism: silentNoteSchema.optional(),
        ecologism: silentNoteSchema.optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine((i) => IDEOLOGIES.some((k) => i[k] !== undefined || i.silent?.[k] !== undefined), {
    message: 'ideology needs at least one reading or note (leave the section out otherwise)',
  })
  .refine((i) => IDEOLOGIES.every((k) => i[k] === undefined || i.silent?.[k] === undefined), {
    path: ['silent'],
    message: 'a tradition has a reading or a note, not both',
  });

export const analysisSchema = z
  .object({
    basis: z.string().regex(BASIS_PATTERN, 'expected a 16-character hex fingerprint'),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD'),
    /** The model that wrote the `by: "ai"` sections; required when any section is. */
    model: z.string().min(1).optional(),
    meaning: meaningSchema.optional(),
    perspectives: perspectivesSchema.optional(),
    effects: effectsSchema.optional(),
    ideology: ideologySchema.optional(),
  })
  .strict()
  .refine((a) => a.meaning !== undefined || a.perspectives !== undefined, {
    message: 'an analysis needs "meaning" or "perspectives"',
  })
  .refine(
    (a) =>
      a.model !== undefined ||
      ![a.meaning, a.perspectives, a.effects, a.ideology].some((s) => s?.by === 'ai'),
    { path: ['model'], message: 'model is required when a section is written by a model' },
  );

export type Meaning = z.infer<typeof meaningSchema>;
export type Effects = z.infer<typeof effectsSchema>;
export type Ideology = z.infer<typeof ideologySchema>;
export type SilentNotes = NonNullable<Ideology['silent']>;
export type SilentNote = z.infer<typeof silentNoteSchema>;
export type Analysis = z.infer<typeof analysisSchema>;

/** The evidence fields `analysisIssues` reads; structural, to avoid importing promise.ts. */
export interface AnalysisEvidence {
  kind: string;
  dok_id?: string;
  relevance?: string;
}

const RIKSDAG_KINDS = new Set(['dir', 'sou', 'ds', 'prop', 'bet', 'sfs', 'mot', 'skr']);
const EFFECT_KINDS = new Set(['prop', 'sou', 'ds']);

export interface AnalysisIssue {
  path: (string | number)[];
  message: string;
}

/** Rules that need the rest of the promise: Riksdag evidence required, cite and quote targets. */
export function analysisIssues(p: {
  source: { id: string };
  evidence: readonly AnalysisEvidence[];
  analysis: Analysis;
}): AnalysisIssue[] {
  const issues: AnalysisIssue[] = [];
  const add = (path: (string | number)[], message: string) =>
    issues.push({ path: ['analysis', ...path], message });
  const riksdag = p.evidence.filter((e) => RIKSDAG_KINDS.has(e.kind) && e.dok_id);
  if (riksdag.length === 0) {
    add([], 'an analysis needs at least one Riksdag evidence document');
    return issues;
  }
  const allowed = new Set([p.source.id, ...riksdag.map((e) => e.dok_id!)]);
  const citeCheck = (path: (string | number)[], ids: readonly string[]) =>
    ids.forEach((c, j) => {
      if (!allowed.has(c)) {
        add([...path, j], `${c} is neither a Riksdag evidence dok_id nor the promise's source`);
      }
    });
  const a = p.analysis;
  if (a.meaning) {
    citeCheck(['meaning', 'cites'], a.meaning.cites);
    a.meaning.affected?.forEach((g, i) => citeCheck(['meaning', 'affected', i, 'cites'], g.cites));
  }
  for (const pairKey of ['promise', 'execution'] as const) {
    for (const side of ['positive', 'negative'] as const) {
      const quote = a.perspectives?.[pairKey]?.[side]?.quote;
      if (quote && !allowed.has(quote.source)) {
        add(
          ['perspectives', pairKey, side, 'quote', 'source'],
          `quote source ${quote.source} is neither a Riksdag evidence dok_id nor the promise's source`,
        );
      }
    }
  }
  if (a.effects) {
    const doc = riksdag.find((e) => e.dok_id === a.effects!.doc);
    if (!doc || !EFFECT_KINDS.has(doc.kind) || doc.relevance === 'contradicts') {
      add(
        ['effects', 'doc'],
        `effects come from the impact assessment of an attached prop, sou or ds with relevance full or partial, not ${a.effects.doc}`,
      );
    }
  }
  return issues;
}
