/**
 * A decided betänkande: everything the Riksdag did in one matter, as deterministic facts
 * (docs/data-model.md, "Decisions"). Never holds model text.
 *
 * Imported by tooling via tools/lib/schema.ts; keep it free of Astro and browser imports so plain
 * Node can load it.
 */
import { z } from 'zod';
import { PARTIES, partySchema } from './promise.ts';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');
const count = z.number().int().nonnegative();
const punkt = z.number().int().positive();

/** `ja, nej, avstår, frånvarande`. */
export const voteRowSchema = z.tuple([count, count, count, count]);
export type VoteRow = z.infer<typeof voteRowSchema>;

export const DECISION_OUTCOMES = [
  /** What the government or the committee put forward was adopted. */
  'adopted',
  'rejected',
  'partly',
  /** Only motions were handled, and all were rejected. */
  'motions_rejected',
  /** Only motions were handled, and at least one got support. */
  'motions_supported',
  /** A skrivelse, redogörelse or utlåtande was noted ("läggs till handlingarna"). */
  'filed',
  /** None of the above can be read safely from the documents. */
  'other',
] as const;

export const POINT_KINDS = [
  /** Adopts, rejects or files a proposal or a law. */
  'proposal',
  /** A tillkännagivande to the government. */
  'announcement',
  /** Only disposes of motions. */
  'motions',
  'other',
] as const;

export const POINT_WINNERS = [
  'committee',
  'reservation',
  /** Another counter-proposal made in the chamber (`ovrigtyrkande`). */
  'other',
  /** The committee's proposal fell (`Avslagen`). */
  'rejected',
  /** The chamber's decision text and the point data disagree. */
  'unknown',
] as const;

export const decisionVoteSchema = z
  .strictObject({
    /** The API's `votering_id`; absent when the point has a table but no id. */
    id: z.string().min(1).optional(),
    /** The sakfråga, or (only when there is no sakfråga table) the motivfråga. */
    about: z.enum(['decision', 'reasoning']),
    /** Parties behind the counter-proposal the committee's proposal was voted against. */
    against: z.array(partySchema),
    parties: z.partialRecord(partySchema, voteRowSchema),
    /** Members without a party (the `-` row). */
    other: voteRowSchema.optional(),
    totals: voteRowSchema,
  })
  .superRefine((v, ctx) => {
    const rows = [...PARTIES.map((p) => v.parties[p]), v.other].filter((r) => r !== undefined);
    v.totals.forEach((total, i) => {
      if (rows.reduce((sum, r) => sum + r[i]!, 0) !== total) {
        ctx.addIssue({
          code: 'custom',
          path: ['totals', i],
          message: 'totals must equal the sum of the rows',
        });
      }
    });
  });
export type DecisionVote = z.infer<typeof decisionVoteSchema>;

export const decisionPointSchema = z
  .strictObject({
    punkt,
    rubrik: z.string(),
    kind: z.enum(POINT_KINDS),
    winner: z.enum(POINT_WINNERS),
    /** The winning reservation's number, when `winner` is `reservation`. */
    reservation: punkt.optional(),
    /** A constitutional amendment adopted as vilande (first reading): not yet law. */
    vilande: z.literal(true).optional(),
    /** `vote` without `vote` below means the tally is missing from the API (special rules). */
    method: z.enum(['vote', 'acclamation', 'unknown']),
    vote: decisionVoteSchema.optional(),
  })
  .superRefine((p, ctx) => {
    if (p.vote && p.method !== 'vote') {
      ctx.addIssue({ code: 'custom', path: ['method'], message: 'a vote requires method vote' });
    }
    if (p.reservation !== undefined && p.winner !== 'reservation') {
      ctx.addIssue({
        code: 'custom',
        path: ['reservation'],
        message: 'reservation is only allowed when a reservation won',
      });
    }
  });
export type DecisionPoint = z.infer<typeof decisionPointSchema>;

export const decisionSchema = z
  .strictObject({
    /** `<rm>-<beteckning>`, lowercased, without diacritics, e.g. `2023-24-mju5`. */
    id: z.string().regex(/^\d{4}(-\d{2})?-[a-z0-9]+$/, 'expected <rm>-<beteckning>'),
    /** The term the riksmöte starts in. */
    term: z.string().regex(/^\d{4}-\d{4}$/, 'expected YYYY-YYYY'),
    dok_id: z.string().min(1),
    rm: z.string().min(1),
    beteckning: z.string().min(1),
    title: z.string().min(1),
    /** Committee code, e.g. `MJU`. */
    committee: z.string().min(1),
    /** The day the chamber decided. */
    date: isoDate,
    /** The betänkande's own date. */
    published: isoDate,
    outcome: z.enum(DECISION_OUTCOMES),
    /** The Riksdag's own summary ("Beslut i korthet"), as plain-text paragraphs. */
    summary: z.array(z.string().min(1)),
    proposals: z.array(
      z.strictObject({
        dok_id: z.string().min(1),
        designation: z.string().min(1),
        title: z.string(),
        kind: z.enum(['proposition', 'skrivelse', 'redogorelse', 'framstallning']),
      }),
    ),
    laws: z.array(
      z.strictObject({
        sfs: z.string().regex(/^\d{4}:\d+$/),
        title: z.string(),
        base_sfs: z.string(),
        in_force: z.string().nullable(),
        /** The SFS register's "Omfattning": the provisions an amending law changes. */
        omfattning: z.string().optional(),
        /** The day the act `base_sfs` stops applying, from the register; may be in the future. */
        repealed: isoDate.optional(),
        /** The act that only repeals `base_sfs`, without being a new act that replaces it. */
        repealed_by: z
          .string()
          .regex(/^\d{4}:\d+$/)
          .optional(),
      }),
    ),
    points: z.array(decisionPointSchema),
    /**
     * Who put the matter forward when `proposals` is empty and the betänkande's own text says it:
     * the government (a vilande constitutional amendment, final decision) or the committee on its
     * own initiative. Absent when unknown.
     */
    proposer: z.enum(['government', 'committee']).optional(),
    /** The first point that adopts or rejects a proposal or a law; null when none does. */
    main_point: punkt.nullable(),
    motions: z.array(
      z.strictObject({
        dok_id: z.string().min(1),
        designation: z.string().min(1),
        /** Signer as the Riksdag writes it, e.g. `Kajsa Fredholm m.fl.`. */
        by: z.string(),
        party: partySchema.nullable(),
        /** The committee points whose text cites the motion. */
        points: z.array(punkt),
        /** A följdmotion: filed "med anledning av" a proposal this betänkande handles. */
        follow_up: z.literal(true).optional(),
      }),
    ),
  })
  .superRefine((d, ctx) => {
    if (d.main_point !== null && !d.points.some((p) => p.punkt === d.main_point)) {
      ctx.addIssue({ code: 'custom', path: ['main_point'], message: 'no such point' });
    }
  });
export type Decision = z.infer<typeof decisionSchema>;
