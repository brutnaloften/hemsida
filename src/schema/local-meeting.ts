/**
 * What a regional or municipal council decided: one file per meeting and one motion list per place,
 * under `src/data/<term>/local/<level>/<slug>/` (docs/data-model.md, "Local data"). Facts read from
 * the place's own documents by code, except an outcome marked `outcomeSource: 'model'`. Party level only: every object is strict and none has a field
 * for a member, a mover or a private person.
 *
 * Imported by tooling via tools/lib/schema.ts; keep it free of Astro and browser imports so plain
 * Node can load it.
 */
import { z } from 'zod';
import {
  isoDateSchema,
  partyCodeSchema,
  partyCodesSchema,
  placeLevelSchema,
  placeSlugSchema,
  termIdSchema,
  type Place,
} from './place.ts';
import { httpUrl } from './promise.ts';

export const LOCAL_ITEM_KINDS = [
  'decision',
  'motion_answer',
  'motions_filed',
  'interpellation',
  'election',
  'procedural',
] as const;

export const LOCAL_OUTCOMES = [
  'approved',
  'rejected',
  'answered',
  'referred',
  'tabled',
  'withdrawn',
  'lapsed',
  /** The minutes give an outcome that is none of the above. */
  'other',
  /** The minutes give none, or it could not be read. */
  'not_stated',
] as const;

export const LOCAL_METHODS = ['vote', 'no_vote', 'not_stated'] as const;

const count = z.number().int().nonnegative();

/**
 * `[yes, no, abstain, absent]`, the order of Riksdag votes. Minutes do not always give the last
 * two, which are then null: never 0, which would say that nobody abstained or was absent.
 */
export const localVoteRowSchema = z.tuple([count, count, count.nullable(), count.nullable()]);
export type LocalVoteRow = z.infer<typeof localVoteRowSchema>;

const voteCommon = {
  /** What a yes and a no stood for; null when the minutes do not say. */
  meaning: z.strictObject({ yes: z.string().min(1).nullable(), no: z.string().min(1).nullable() }),
  totals: localVoteRowSchema,
};

export const localVoteSchema = z.discriminatedUnion('detail', [
  /** The minutes publish no split by party, so there are no party figures. */
  z.strictObject({ detail: z.literal('totals'), ...voteCommon }),
  z
    .strictObject({
      detail: z.literal('per_party'),
      ...voteCommon,
      parties: z.record(partyCodeSchema, localVoteRowSchema),
      /** Members without a party. */
      other: localVoteRowSchema.optional(),
    })
    .superRefine((v, ctx) => {
      const rows = [...Object.values(v.parties), v.other].filter((r) => r !== undefined);
      v.totals.forEach((total, i) => {
        // A column is stated for the totals and every row, or for none of them.
        if (rows.some((r) => (r[i] === null) !== (total === null))) {
          ctx.addIssue({
            code: 'custom',
            path: ['totals', i],
            message: 'a column must be null in the totals and every row alike',
          });
        } else if (total !== null && rows.reduce((sum, r) => sum + r[i]!, 0) !== total) {
          ctx.addIssue({
            code: 'custom',
            path: ['totals', i],
            message: 'totals must equal the sum of the rows',
          });
        }
      });
    }),
]);
export type LocalVote = z.infer<typeof localVoteSchema>;

/** `182`, `12a`: the paragraph number without `§`. */
const paragraphSchema = z.string().regex(/^\d+[a-z]?$/, 'expected a paragraph number');

const diarienummerSchema = z.string().min(1);

export const localItemSchema = z
  .strictObject({
    paragraph: paragraphSchema,
    /** From the minutes, without names of people. */
    title: z.string().min(1),
    diarienummer: diarienummerSchema.optional(),
    kind: z.enum(LOCAL_ITEM_KINDS),
    outcome: z.enum(LOCAL_OUTCOMES),
    /** Present when a model read the outcome that the code could not (the site tags it "AI"). */
    outcomeSource: z.literal('model').optional(),
    method: z.enum(LOCAL_METHODS),
    /** Empty with `method: vote` when a vote was held but its figures could not be read. */
    votes: z.array(localVoteSchema),
    /** Parties that reserved themselves against the decision. Not a no vote. */
    reservations: partyCodesSchema,
  })
  .superRefine((item, ctx) => {
    if (item.votes.length > 0 && item.method !== 'vote') {
      ctx.addIssue({ code: 'custom', path: ['method'], message: 'a vote requires method vote' });
    }
    if (item.outcomeSource && item.outcome === 'not_stated') {
      ctx.addIssue({ code: 'custom', path: ['outcomeSource'], message: 'no outcome was read' });
    }
  });
export type LocalItem = z.infer<typeof localItemSchema>;

const localDocumentSchema = z.strictObject({
  url: httpUrl,
  /** The host's id or file name for the document. */
  id: z.string().min(1),
  /** SHA-256 of the fetched file; shows that a corrected document replaced it. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/, 'expected a sha256 hex digest'),
});

/** The place and term a local file belongs to; they repeat its path. */
const placeRef = {
  level: placeLevelSchema,
  place: placeSlugSchema,
  term: termIdSchema,
};

export const localMeetingSchema = z
  .strictObject({
    ...placeRef,
    date: isoDateSchema,
    /** 2 for a second meeting the same day, and so on. */
    sequence: z.number().int().min(2).optional(),
    /** The meeting's page at the place. */
    url: httpUrl,
    /** The minutes; empty until they are published. */
    documents: z.array(localDocumentSchema),
    items: z.array(localItemSchema),
  })
  .superRefine((m, ctx) => {
    // Regional and municipal councils take office on 15 October after the election.
    const [from, to] = m.term.split('-');
    if (m.date < `${from}-10-15` || m.date > `${to}-10-14`) {
      ctx.addIssue({ code: 'custom', path: ['date'], message: 'date is outside the term' });
    }
    if (m.items.length > 0 && m.documents.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['documents'], message: 'items need a document' });
    }
    const seen = new Set<string>();
    m.items.forEach((item, i) => {
      // The paragraph number is the item's anchor on the meeting page.
      if (seen.has(item.paragraph)) {
        ctx.addIssue({
          code: 'custom',
          path: ['items', i, 'paragraph'],
          message: 'duplicate paragraph',
        });
      }
      seen.add(item.paragraph);
    });
  });
export type LocalMeeting = z.infer<typeof localMeetingSchema>;

/** File name without `.json`: `2026-12-14`, `2026-12-14-2`. */
export const meetingFileName = (m: Pick<LocalMeeting, 'date' | 'sequence'>) =>
  m.sequence === undefined ? m.date : `${m.date}-${m.sequence}`;

export const LOCAL_MOTION_STATUSES = [
  'open',
  'answered',
  'withdrawn',
  'lapsed',
  /** No longer listed and not found in any minutes. */
  'unknown',
] as const;

export const localMotionSchema = z
  .strictObject({
    /** Some lists give none. */
    diarienummer: diarienummerSchema.optional(),
    /** Without the authors' names, which some lists write into the title. */
    title: z.string().min(1),
    /** The parties behind it; empty when unknown. Never the authors. */
    parties: partyCodesSchema,
    filed: isoDateSchema.optional(),
    status: z.enum(LOCAL_MOTION_STATUSES),
    /** The meeting item that settled it. */
    answer: z
      .strictObject({
        date: isoDateSchema,
        sequence: z.number().int().min(2).optional(),
        paragraph: paragraphSchema,
      })
      .optional(),
  })
  .superRefine((m, ctx) => {
    if (m.answer && (m.status === 'open' || m.status === 'unknown')) {
      ctx.addIssue({
        code: 'custom',
        path: ['answer'],
        message: `an ${m.status} motion has no answer`,
      });
    }
  });
export type LocalMotion = z.infer<typeof localMotionSchema>;

/** `motions.json`: a place's motions in one term. */
export const localMotionsSchema = z.strictObject({
  ...placeRef,
  /** The list the motions are read from. */
  sourceUrl: httpUrl,
  motions: z.array(localMotionSchema),
});
export type LocalMotions = z.infer<typeof localMotionsSchema>;

function unknownParties(codes: Iterable<string>, place: Place): string[] {
  const known = new Set(place.parties.map((p) => p.code));
  return [...new Set(codes)].filter((code) => !known.has(code));
}

/** Motion answers that point to no item in the place's meetings of the term. */
export function unmatchedAnswers(list: LocalMotions, meetings: readonly LocalMeeting[]): string[] {
  const items = new Set(
    meetings
      .filter((m) => m.level === list.level && m.place === list.place && m.term === list.term)
      .flatMap((m) => m.items.map((item) => `${meetingFileName(m)} § ${item.paragraph}`)),
  );
  return list.motions.flatMap(({ answer }) => {
    if (!answer) return [];
    const ref = `${meetingFileName(answer)} § ${answer.paragraph}`;
    return items.has(ref) ? [] : [ref];
  });
}

/** Party codes in a meeting that its place record does not have. */
export function unknownMeetingParties(meeting: LocalMeeting, place: Place): string[] {
  return unknownParties(
    meeting.items.flatMap((item) => [
      ...item.reservations,
      ...item.votes.flatMap((v) => (v.detail === 'per_party' ? Object.keys(v.parties) : [])),
    ]),
    place,
  );
}

/** Party codes in a motion list that its place record does not have. */
export function unknownMotionParties(list: LocalMotions, place: Place): string[] {
  return unknownParties(
    list.motions.flatMap((m) => m.parties),
    place,
  );
}
