/**
 * Angled readings of a promise ("Positivt perspektiv" / "Negativt perspektiv"), the Perspektiv
 * section of `analysis` (bead hemsida-jpgr, docs/design/analys-page.md; first built in draft PR
 * #579, hemsida-feou). A model writes them from the promise's own evidence and source document
 * only; they never change the verdict.
 *
 * Two pairs: `promise` argues whether the promise is a good idea, `execution` how delivery has gone,
 * measured only against what was promised. A side of the execution pair may be left out when the
 * material has nothing honest to say for it; the promise pair has both sides or is left out. Within
 * a pair, either both sides carry a verbatim quote or neither does.
 */
import { z } from 'zod';

export const AUTHORS = ['ai', 'human'] as const;
export const authorSchema = z.enum(AUTHORS);

export const perspectiveQuoteSchema = z
  .object({
    /** Verbatim from the cited document's text (checked by the generation tool). */
    text: z.string().min(40).max(500),
    /** A `dok_id` of one of the promise's own Riksdag evidence entries, or its source id. */
    source: z.string().min(1),
    /** Who says it, e.g. "Reservation (S, V) i betänkandet". */
    by: z.string().min(3).max(120),
  })
  .strict();

export const perspectiveSideSchema = z
  .object({
    text: z.string().min(60).max(900),
    quote: perspectiveQuoteSchema.optional(),
  })
  .strict();

export const perspectivePairSchema = z
  .object({
    positive: perspectiveSideSchema.optional(),
    negative: perspectiveSideSchema.optional(),
  })
  .strict()
  .superRefine((pair, ctx) => {
    const sides = [pair.positive, pair.negative].filter((s) => s !== undefined);
    if (sides.length === 0) {
      ctx.addIssue({ code: 'custom', message: 'a pair needs at least one side' });
      return;
    }
    const quoted = sides.filter((s) => s.quote !== undefined).length;
    if (sides.length === 1 && quoted === 1) {
      ctx.addIssue({ code: 'custom', message: 'a lone side carries no quote' });
    } else if (quoted !== 0 && quoted !== sides.length) {
      ctx.addIssue({ code: 'custom', message: 'quotes on both sides of a pair or on neither' });
    }
  });

export const perspectivesSchema = z
  .object({
    by: authorSchema,
    promise: perspectivePairSchema.optional(),
    execution: perspectivePairSchema.optional(),
  })
  .strict()
  .refine((p) => p.promise !== undefined || p.execution !== undefined, {
    message: 'perspectives need at least one pair',
  })
  // A lone side about the promise itself would be one side's pitch; the execution pair may have one.
  .refine((p) => p.promise === undefined || (p.promise.positive && p.promise.negative), {
    path: ['promise'],
    message: 'the promise pair needs both sides',
  });

export type PerspectiveSide = z.infer<typeof perspectiveSideSchema>;
export type PerspectivePair = z.infer<typeof perspectivePairSchema>;
export type Perspectives = z.infer<typeof perspectivesSchema>;
