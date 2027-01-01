import { describe, expect, it } from 'vitest';
import {
  localItemSchema,
  localMeetingSchema,
  localMotionSchema,
  localMotionsSchema,
  localVoteSchema,
  meetingFileName,
  unmatchedAnswers,
  unknownMeetingParties,
  unknownMotionParties,
} from './local-meeting.ts';
import { placeSchema, placeSetIssues, placeSlugSchema, placesAtLevel } from './place.ts';

const source = { url: 'https://example.se/mandat', date: '2027-01-01' };
const term = {
  councilSize: 41,
  seats: { S: 15, M: 20, D: 6 },
  seatsSource: source,
  governing: { parties: ['S', 'D'], minority: false, source },
};
const kommun = {
  level: 'kommun',
  slug: 'habo-jonkoping',
  code: '0643',
  name: 'Habo',
  officialName: 'Habo kommun',
  preposition: 'i',
  region: 'jonkopings-lan',
  minutesUrl: 'https://example.se/protokoll',
  parties: [
    { code: 'S', name: 'Socialdemokraterna', national: 'S' },
    { code: 'M', name: 'Moderaterna', national: 'M' },
    { code: 'D', name: 'Demokraterna', national: null },
  ],
  terms: { '2026-2030': term },
};
const region = (slug: string, code: string, extra = {}) => ({
  level: 'region',
  slug,
  code,
  name: slug,
  officialName: `Region ${slug}`,
  preposition: 'i',
  ...extra,
});

const totalsVote = {
  detail: 'totals',
  meaning: { yes: 'bifall till förslaget', no: null },
  totals: [21, 20, 0, 0],
};
const partyVote = {
  detail: 'per_party',
  meaning: { yes: 'bifall', no: 'återremiss' },
  totals: [21, 19, 1, 0],
  parties: { S: [15, 0, 0, 0], M: [0, 19, 1, 0], D: [6, 0, 0, 0] },
};
const item = {
  paragraph: '182',
  title: 'Budget 2027',
  kind: 'decision',
  outcome: 'approved',
  method: 'vote',
  votes: [partyVote],
  reservations: ['M'],
};
const meeting = {
  level: 'kommun',
  place: 'habo-jonkoping',
  term: '2026-2030',
  date: '2026-12-14',
  url: 'https://example.se/mote',
  documents: [{ url: 'https://example.se/p.pdf', id: 'p', sha256: 'a'.repeat(64) }],
  items: [item],
};
const motions = {
  level: 'kommun',
  place: 'habo-jonkoping',
  term: '2026-2030',
  sourceUrl: 'https://example.se/motioner',
  motions: [{ title: 'Fler bänkar', parties: ['D'], status: 'open' }],
};

const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

describe('place schema', () => {
  it('accepts a full record and a facts-only one', () => {
    expect(ok(placeSchema, kommun)).toBe(true);
    expect(ok(placeSchema, region('skane', '12'))).toBe(true);
    expect(
      ok(
        placeSchema,
        region('skane', '12', {
          access: { status: 'refused', host: 'skane.se', checked: '2027-01-01' },
        }),
      ),
    ).toBe(true);
  });

  it.each(['not a url', ''])('rejects the source url %o without throwing', (url) => {
    const bad = { ...term, seatsSource: { url, date: '2027-01-01' } };
    expect(ok(placeSchema, { ...kommun, terms: { '2026-2030': bad } })).toBe(false);
  });

  it('keeps Habo and Håbo apart and rejects plain habo', () => {
    expect(ok(placeSlugSchema, 'habo-jonkoping')).toBe(true);
    expect(ok(placeSlugSchema, 'habo-uppsala')).toBe(true);
    expect(ok(placeSlugSchema, 'habo')).toBe(false);
    expect(ok(placeSchema, { ...kommun, slug: 'habo' })).toBe(false);
  });

  it.each([
    ['unknown keys', { ...kommun, chair: 'Anna Andersson' }],
    [
      'a member on a party',
      { ...kommun, parties: [{ ...kommun.parties[0], leader: 'Anna Andersson' }] },
    ],
    ['seats not adding up', { ...kommun, terms: { '2026-2030': { ...term, councilSize: 43 } } }],
    ['seats for an unlisted party', { ...kommun, parties: kommun.parties.slice(0, 2) }],
    [
      'a wrong minority flag',
      {
        ...kommun,
        terms: {
          '2026-2030': { ...term, governing: { ...term.governing, minority: true } },
        },
      },
    ],
    [
      'an svt.se source',
      {
        ...kommun,
        terms: {
          '2026-2030': {
            ...term,
            seatsSource: { url: 'https://www.svt.se/val', date: '2027-01-01' },
          },
        },
      },
    ],
    [
      'a local party marked national',
      { ...kommun, parties: [...kommun.parties, { code: 'X', name: 'X', national: 'S' }] },
    ],
    [
      'a miscased national code',
      { ...kommun, parties: [...kommun.parties, { code: 'Mp', name: 'MP', national: null }] },
    ],
    ['a kommun without a region', { ...kommun, region: undefined }],
    ['a region code on a kommun', { ...kommun, code: '06' }],
  ])('rejects %s', (_name, value) => {
    expect(ok(placeSchema, value)).toBe(false);
  });

  it('lists Gotland, one region record, under both levels', () => {
    const places = [
      region('gotland', '09', { kommunCode: '0980', preposition: 'på' }),
      region('jonkopings-lan', '06'),
      kommun,
    ].map((p) => placeSchema.parse(p));
    expect(placesAtLevel(places, 'region').map((p) => p.slug)).toEqual([
      'gotland',
      'jonkopings-lan',
    ]);
    expect(placesAtLevel(places, 'kommun').map((p) => p.slug)).toEqual([
      'gotland',
      'habo-jonkoping',
    ]);
    expect(placeSetIssues(places)).toEqual([]);
  });

  it('finds slugs repeated within a level and unknown regions', () => {
    const stockholm = { ...kommun, slug: 'stockholm', code: '0180', region: 'stockholm' };
    const places = [region('stockholm', '01'), stockholm].map((p) => placeSchema.parse(p));
    // The same slug on two levels is two places.
    expect(placeSetIssues(places)).toEqual([]);
    expect(placeSetIssues([...places, places[1]!])).toEqual([
      'kommun: duplicate slug stockholm',
      'kommun: duplicate code 0180',
    ]);
    expect(placeSetIssues([places[1]!])).toEqual(['kommun-stockholm: unknown region stockholm']);
    const gotland = placeSchema.parse(region('gotland', '09', { kommunCode: '0980' }));
    const again = placeSchema.parse({
      ...kommun,
      slug: 'gotland',
      code: '0980',
      region: 'gotland',
    });
    expect(placeSetIssues([gotland, again])).toEqual([
      'kommun: duplicate slug gotland',
      'kommun: duplicate code 0980',
    ]);
  });
});

describe('local meeting schema', () => {
  it('accepts per-party and totals-only votes', () => {
    expect(ok(localMeetingSchema, meeting)).toBe(true);
    expect(ok(localVoteSchema, totalsVote)).toBe(true);
    // Members without a party are counted in `other`.
    expect(ok(localVoteSchema, { ...partyVote, totals: [22, 19, 1, 0], other: [1, 0, 0, 0] })).toBe(
      true,
    );
  });

  it('requires party figures to sum to the totals', () => {
    expect(ok(localVoteSchema, { ...partyVote, totals: [22, 19, 1, 0] })).toBe(false);
  });

  it('lets abstentions and absences be not stated, in the totals and every row', () => {
    const vote = {
      ...partyVote,
      totals: [21, 20, null, null],
      parties: { S: [15, 0, null, null], M: [0, 20, null, null], D: [6, 0, null, null] },
    };
    expect(ok(localVoteSchema, vote)).toBe(true);
    expect(ok(localVoteSchema, { ...totalsVote, totals: [33, 23, 5, null] })).toBe(true);
    // Yes and no are always stated.
    expect(ok(localVoteSchema, { ...totalsVote, totals: [null, 23, 5, 0] })).toBe(false);
    // Null in the totals only, or in the rows only.
    expect(ok(localVoteSchema, { ...partyVote, totals: [21, 19, null, 0] })).toBe(false);
    expect(ok(localVoteSchema, { ...vote, totals: [21, 20, 0, null] })).toBe(false);
    expect(ok(localVoteSchema, { ...vote, other: [0, 0, 0, null] })).toBe(false);
  });

  it('gives totals-only votes no party figures', () => {
    expect(ok(localVoteSchema, { ...totalsVote, parties: partyVote.parties })).toBe(false);
    expect(ok(localVoteSchema, { ...totalsVote, other: [0, 0, 0, 0] })).toBe(false);
  });

  it.each([
    ['meeting', localMeetingSchema, { ...meeting, chair: 'Anna Andersson' }],
    ['item', localItemSchema, { ...item, mover: 'Anna Andersson' }],
    ['vote', localVoteSchema, { ...partyVote, members: ['Anna Andersson'] }],
    [
      'meaning',
      localVoteSchema,
      { ...partyVote, meaning: { ...partyVote.meaning, by: 'Anna Andersson' } },
    ],
    [
      'document',
      localMeetingSchema,
      { ...meeting, documents: [{ ...meeting.documents[0], signed: 'Anna Andersson' }] },
    ],
    ['motion list', localMotionsSchema, { ...motions, author: 'Anna Andersson' }],
    ['motion', localMotionSchema, { ...motions.motions[0], author: 'Anna Andersson' }],
  ])('rejects an unknown key on a %s', (_name, schema, value) => {
    expect(ok(schema, value)).toBe(false);
  });

  it('ties votes to method vote', () => {
    expect(ok(localItemSchema, { ...item, method: 'not_stated' })).toBe(false);
    expect(ok(localItemSchema, { ...item, method: 'no_vote', votes: [] })).toBe(true);
    expect(ok(localItemSchema, { ...item, votes: [] })).toBe(true);
  });

  it('starts a term when the councils take office', () => {
    const on = (date: string) => ok(localMeetingSchema, { ...meeting, date });
    expect(['2026-10-14', '2026-10-15', '2030-10-14', '2030-10-15'].map(on)).toEqual([
      false,
      true,
      true,
      false,
    ]);
  });

  it('finds motion answers that point to no item', () => {
    const answered = (paragraph: string) =>
      localMotionsSchema.parse({
        ...motions,
        motions: [
          { ...motions.motions[0], status: 'answered', answer: { date: meeting.date, paragraph } },
        ],
      });
    const parsed = [localMeetingSchema.parse(meeting)];
    expect(unmatchedAnswers(answered('182'), parsed)).toEqual([]);
    expect(unmatchedAnswers(answered('183'), parsed)).toEqual(['2026-12-14 § 183']);
  });

  it('rejects repeated paragraphs, items without minutes and a date outside the term', () => {
    expect(ok(localMeetingSchema, { ...meeting, items: [item, item] })).toBe(false);
    expect(ok(localMeetingSchema, { ...meeting, documents: [] })).toBe(false);
    expect(ok(localMeetingSchema, { ...meeting, documents: [], items: [] })).toBe(true);
    expect(ok(localMeetingSchema, { ...meeting, date: '2025-12-14' })).toBe(false);
  });

  it('names a second meeting the same day', () => {
    expect(meetingFileName({ date: '2026-12-14' })).toBe('2026-12-14');
    expect(meetingFileName({ date: '2026-12-14', sequence: 2 })).toBe('2026-12-14-2');
  });

  it('gives an open motion no answer', () => {
    const answer = { date: '2026-12-14', paragraph: '182' };
    const motion = motions.motions[0];
    expect(ok(localMotionSchema, { ...motion, answer })).toBe(false);
    expect(ok(localMotionSchema, { ...motion, status: 'answered', answer })).toBe(true);
  });

  it('finds party codes the place record does not have', () => {
    const place = placeSchema.parse(kommun);
    const parsed = localMeetingSchema.parse(meeting);
    expect(unknownMeetingParties(parsed, place)).toEqual([]);
    const stranger = localMeetingSchema.parse({
      ...meeting,
      items: [
        {
          ...item,
          reservations: ['SD'],
          votes: [{ ...partyVote, parties: { Lpo: [21, 19, 1, 0] } }],
        },
      ],
    });
    expect(unknownMeetingParties(stranger, place)).toEqual(['SD', 'Lpo']);
    const list = localMotionsSchema.parse({
      ...motions,
      motions: [{ ...motions.motions[0], parties: ['V'] }],
    });
    expect(unknownMotionParties(list, place)).toEqual(['V']);
  });
});
