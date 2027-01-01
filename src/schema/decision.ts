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
  /** No committee: a vote in the chamber itself (`chamber_vote`). */
  'chamber',
] as const;

/**
 * Votes held in the chamber without a betänkande: on the Speaker's proposed prime minister (RF 6:4),
 * on whether the sitting prime minister has support after an election (RF 6:3) and on a declaration
 * of no confidence (RF 13:4). Each takes at least 175 votes against (the first two) or for (the
 * third) to stop a proposal or to carry it (docs/data-model.md, "Chamber votes").
 */
export const CHAMBER_VOTE_KINDS = [
  'prime_minister',
  'prime_minister_support',
  'no_confidence',
] as const;
export type ChamberVoteKind = (typeof CHAMBER_VOTE_KINDS)[number];

/** Half of the Riksdag's 349 members, rounded up: "more than half". */
export const CHAMBER_MAJORITY = 175;

/** The `committee` of a chamber vote: none handles it. */
export const CHAMBER_COMMITTEE = 'KAM';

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
    /**
     * Only on a vote without a betänkande, written by `tools/ingest-chamber-votes.ts`. Then `dok_id`
     * is the protocol's, `beteckning` is a made-up slug, `summary` is quoted from the protocol and
     * `outcome` says whether what was put to the vote carried.
     */
    chamber_vote: z
      .strictObject({
        kind: z.enum(CHAMBER_VOTE_KINDS),
        /** The proposed or sitting prime minister, or the minister the declaration is about. */
        person: z.string().min(1),
        party: partySchema.optional(),
        /** On a declaration of no confidence: it is about the prime minister, not another minister. */
        prime_minister: z.literal(true).optional(),
        /** The protocol, as `<rm>:<number>`. */
        protocol: z.string().regex(/^\d{4}\/\d{2}:\d+$/),
      })
      .optional(),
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
    const chamber = d.chamber_vote !== undefined;
    if (
      chamber &&
      (d.committee !== CHAMBER_COMMITTEE || d.points.length !== 1 || !d.points[0]!.vote)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['chamber_vote'],
        message: 'a chamber vote has no committee and one point with its vote',
      });
    }
    if (chamber) {
      const [yes, no] = d.points[0]?.vote?.totals ?? [0, 0];
      const carried =
        d.chamber_vote!.kind === 'no_confidence' ? yes >= CHAMBER_MAJORITY : no < CHAMBER_MAJORITY;
      if (d.outcome !== (carried ? 'adopted' : 'rejected')) {
        ctx.addIssue({
          code: 'custom',
          path: ['outcome'],
          message: 'outcome must follow from the vote and the 175 rule',
        });
      }
    }
    if (d.main_point !== null && !d.points.some((p) => p.punkt === d.main_point)) {
      ctx.addIssue({ code: 'custom', path: ['main_point'], message: 'no such point' });
    }
  });
export type Decision = z.infer<typeof decisionSchema>;
