/**
 * Angled readings of a promise ("Positivt perspektiv" / "Negativt perspektiv"), bead hemsida-feou,
 * design in docs/design/perspectives.md. A model writes them from the promise's own evidence and
 * source document only; they never change the verdict and are shown apart from it.
 *
 * Two pairs: `promise` argues whether the promise is a good idea, `execution` how delivery has gone,
 * measured only against what was promised. A side of the execution pair may be left out when the
 * material has nothing honest to say for it; the promise pair has both sides or is left out. Within
 * a pair, either both sides carry a verbatim quote or neither does.
 *
 * `basis` fingerprints the inputs the text was written from (verdict, reasoning, evidence, source
 * quote). When any of them changes, the text is stale and the site stops showing it until it is
 * written again (`perspectivesAreCurrent`).
 */
import { z } from 'zod';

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
    if (!pair.positive && !pair.negative) {
      ctx.addIssue({ code: 'custom', message: 'a pair needs at least one side' });
      return;
    }
    const quoted = [pair.positive, pair.negative].filter((s) => s?.quote !== undefined).length;
    const sides = [pair.positive, pair.negative].filter((s) => s !== undefined).length;
    if (quoted !== 0 && quoted !== sides) {
      ctx.addIssue({
        code: 'custom',
        message: 'quotes on both sides of a pair or on neither (a lone side carries no quote)',
      });
    }
    if (sides === 1 && quoted === 1) {
      ctx.addIssue({ code: 'custom', message: 'a lone side carries no quote' });
    }
  });

export const perspectivesSchema = z
  .object({
    basis: z.string().regex(/^[0-9a-f]{16}$/, 'expected a 16-character hex fingerprint'),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD'),
    model: z.string().min(1),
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

/** The parts of a promise the perspectives are written from. */
export interface PerspectivesInput {
  source: { id: string; page?: number | undefined; quote?: string | undefined };
  verdict: { value: string; reasoning: string };
  evidence: readonly Record<string, unknown>[];
}

const RIKSDAG_KINDS = new Set(['dir', 'sou', 'ds', 'prop', 'bet', 'sfs', 'mot', 'skr']);

/** Riksdag evidence counts by what it says (document, relevance, note), so filling in votes later
 * does not make the text stale; every other entry counts as a whole. */
function evidenceKey(e: Record<string, unknown>): unknown {
  return RIKSDAG_KINDS.has(String(e.kind)) ? [e.kind, e.dok_id, e.relevance, e.note ?? null] : e;
}

/** 64-bit FNV-1a over the UTF-16 code units, as 16 hex digits. A change detector, not a security
 * hash, and free of node:crypto so the site can compute it too. */
function fnv1a64(s: string): string {
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < s.length; i++) {
    h ^= BigInt(s.charCodeAt(i));
    h = (h * prime) & mask;
  }
  return h.toString(16).padStart(16, '0');
}

export function perspectivesBasis(p: PerspectivesInput): string {
  return fnv1a64(
    JSON.stringify([
      p.verdict.value,
      p.verdict.reasoning,
      p.source.id,
      p.source.page ?? null,
      p.source.quote ?? null,
      p.evidence.map(evidenceKey),
    ]),
  );
}

/** True when the stored perspectives were written from the promise as it is now. */
export function perspectivesAreCurrent(
  p: PerspectivesInput & { perspectives?: Perspectives | undefined },
): boolean {
  return p.perspectives !== undefined && p.perspectives.basis === perspectivesBasis(p);
}

/**
 * Evidence that gives the perspectives something to stand on: a Riksdag document, or an agreement
 * that says something about the promise (any outcome but `not_addressed`). A promise whose only
 * evidence is an agreement that leaves it out gets no perspectives.
 */
export function hasPerspectiveMaterial(p: {
  evidence: readonly Record<string, unknown>[];
}): boolean {
  return p.evidence.some(
    (e) =>
      RIKSDAG_KINDS.has(String(e.kind)) ||
      (e.kind === 'agreement' && e.outcome !== 'not_addressed'),
  );
}
