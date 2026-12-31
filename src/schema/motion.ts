/**
 * A party or committee motion that gets a page: what it proposed and how the Riksdag answered each
 * yrkande, as deterministic facts (docs/data-model.md, "Motions"). Never holds model text.
 * Individual members' motions have no file.
 *
 * Imported by tooling via tools/lib/schema.ts; keep it free of Astro and browser imports so plain
 * Node can load it.
 */
import { z } from 'zod';
import { partySchema } from './promise.ts';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

/** The Riksdag's `subtyp`: `Partimotion` and `Kommittémotion`. */
export const MOTION_KINDS = ['party', 'committee'] as const;

/** A committee point that handles a yrkande, read from the betänkande's text. */
export const yrkandePointSchema = z.strictObject({
  punkt: z.number().int().positive(),
  /** What the committee proposes for the yrkande in this point. */
  proposed: z.enum(['bifall', 'delvis', 'avslag']),
  /** Only part of the yrkande is handled here (`i denna del`). */
  part: z.literal(true).optional(),
  /**
   * The vote option of this point's vote that was for the yrkande: `nej` when the counter-proposal
   * is the reservation that supports it, `ja` when the committee supports it and the reservation
   * voted against rejects it. Absent: the vote says nothing about the yrkande and is shown only as
   * the vote on the point.
   */
  support: z.enum(['ja', 'nej']).optional(),
});
export type YrkandePoint = z.infer<typeof yrkandePointSchema>;

export const yrkandeSchema = z.strictObject({
  /** The yrkande's number as the Riksdag writes it (`1` also for a motion with one, unnumbered). */
  number: z.string().min(1),
  /** What the yrkande asks the Riksdag to decide (`lydelse`). */
  text: z.string().min(1),
  /** The committee's proposal, e.g. `Avslag`; null until the committee has reported. */
  committee: z.string().min(1).nullable(),
  /** The chamber's decision, e.g. `Avslag`; null until the chamber has decided. */
  chamber: z.string().min(1).nullable(),
  /** The betänkande that handles it, `2023/24:MJU5`. */
  report: z.string().min(1).nullable(),
  /** How many answers the Riksdag gave (`Avslag,Avslag`): the yrkande is split over points. */
  split: z.number().int().min(2).optional(),
  /** The points of `report` that handle it; absent when they cannot be told safely. */
  points: z.array(yrkandePointSchema).min(1).optional(),
});
export type Yrkande = z.infer<typeof yrkandeSchema>;

export const motionSchema = z.strictObject({
  /** `<rm>-<number>`, e.g. `2023-24-2761`. */
  id: z.string().regex(/^\d{4}(-\d{2})?-[a-z0-9]+$/, 'expected <rm>-<number>'),
  /** The term the riksmöte starts in. */
  term: z.string().regex(/^\d{4}-\d{4}$/, 'expected YYYY-YYYY'),
  dok_id: z.string().min(1),
  rm: z.string().min(1),
  number: z.string().min(1),
  kind: z.enum(MOTION_KINDS),
  title: z.string().min(1),
  /** Committee code the motion was referred to, e.g. `MJU`; null when the Riksdag gives none. */
  committee: z.string().min(1).nullable(),
  filed: isoDate,
  /** Signers as the Riksdag writes them, e.g. `Kajsa Fredholm m.fl. (V)`. */
  by: z.string(),
  signers: z.array(z.strictObject({ name: z.string().min(1), party: partySchema.nullable() })),
  /** What the motion answers (`Motionsgrund`), e.g. `Proposition 2023/24:28`. */
  answers: z.string().min(1).nullable(),
  yrkanden: z.array(yrkandeSchema),
});
export type Motion = z.infer<typeof motionSchema>;
