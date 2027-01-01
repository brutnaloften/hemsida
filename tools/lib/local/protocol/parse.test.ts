import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { localItemSchema, type LocalItem } from '../../schema.ts';
import { itemOutcome, itemReservations } from './classify.ts';
import { safeMeaning, safeTitle, namesIn } from './names.ts';
import { parseMinutes } from './parse.ts';
import { minutesProfile } from './profile.ts';
import { sections } from './text.ts';
import { statements } from './votes.ts';

const fixture = (name: string) =>
  readFileSync(resolve(import.meta.dirname, 'fixtures', name), 'utf8').split('\f');

const parse = (place: string, name: string, layout?: string) =>
  parseMinutes(
    { pages: fixture(name), ...(layout ? { layoutPages: fixture(layout) } : {}) },
    minutesProfile(place),
  );

const results = {
  malmo: parse('kommun/malmo', 'malmo.txt'),
  stockholm: parse('kommun/stockholm', 'stockholm.txt'),
  vastmanland: parse('region/vastmanland', 'vastmanland.txt'),
  halland: parse('region/halland', 'halland.txt', 'halland.layout.txt'),
};

const item = (place: keyof typeof results, paragraph: string) =>
  results[place].items.find((i) => i.paragraph === paragraph)!;

/** Every name part used in the fixtures. */
const INVENTED =
  /Alva|Exempel|Påhitt|Cecilia|Testdotter|Provberg|Fiktiv|Gunnel|Långtnamn|Bertil|Saga|Josefina|Uppdiktad|Fantasi|Gisela|Karin|Magnus|Olle|Stina|Mycket|Agneta/;

describe('parseMinutes', () => {
  it('produces schema-valid items and never a member name', () => {
    for (const result of Object.values(results)) {
      expect(result.items.length).toBeGreaterThan(0);
      for (const parsed of result.items) expect(localItemSchema.parse(parsed)).toEqual(parsed);
      expect(JSON.stringify(result)).not.toMatch(INVENTED);
    }
  });

  it('reads a motion answer: wrapped heading, acclamation, reservation, not the särskilda yttrande', () => {
    expect(item('malmo', '1')).toEqual({
      paragraph: '1',
      title: 'Motion om kortare arbetstid',
      diarienummer: 'STK-2026-1',
      kind: 'motion_answer',
      outcome: 'rejected',
      method: 'no_vote',
      votes: [],
      reservations: ['V'],
    });
  });

  it('reads two votes in one item: one by party with wrapped names, one with totals only', () => {
    const { votes, reservations, outcome } = item('malmo', '2');
    expect(outcome).toBe('approved');
    expect(reservations).toEqual(['C', 'M']);
    expect(votes).toEqual([
      {
        detail: 'per_party',
        meaning: { yes: 'avslå återremissyrkandet', no: 'bifalla återremissyrkandet' },
        totals: [3, 2, 0, null],
        parties: {
          V: [1, 0, 0, null],
          S: [1, 0, 0, null],
          M: [0, 1, 0, null],
          C: [0, 1, 0, null],
        },
        other: [1, 0, 0, null],
      },
      // A name in what a yes stood for: no meaning rather than the name.
      {
        detail: 'totals',
        meaning: { yes: null, no: 'avslå detsamma' },
        totals: [1, 4, null, null],
      },
    ]);
  });

  it('leaves the method not_stated when the minutes state none', () => {
    expect(item('malmo', '3')).toMatchObject({ outcome: 'approved', method: 'not_stated' });
  });

  it('reads Stockholm: reservations by party name, no votes, no "Beslut" heading', () => {
    expect(item('stockholm', '1')).toMatchObject({
      outcome: 'approved',
      method: 'no_vote',
      // V supports C's proposal: V reserves, C does not.
      reservations: ['KD', 'M', 'V'],
    });
    expect(item('stockholm', '2')).toMatchObject({
      title: 'Motion om cykelbanor',
      kind: 'motion_answer',
      outcome: 'answered',
      method: 'not_stated',
    });
    expect(item('stockholm', '3')).toMatchObject({ kind: 'procedural', outcome: 'tabled' });
    expect(item('stockholm', '4')).toMatchObject({ outcome: 'not_stated', reservations: [] });
  });

  it('reads grouped vote lists, with a member without a party', () => {
    expect(item('vastmanland', '12')).toMatchObject({
      outcome: 'rejected',
      method: 'vote',
      reservations: ['C', 'S', 'V'],
      votes: [
        {
          detail: 'per_party',
          meaning: { yes: 'regionstyrelsens förslag', no: 'yrkandet från S med flera' },
          totals: [3, 2, 0, 1],
          parties: { KD: [1, 0, 0, 0], S: [0, 1, 0, 0], V: [0, 1, 0, 0] },
          other: [0, 0, 0, 1],
        },
      ],
    });
    expect(item('vastmanland', '11')).toMatchObject({
      kind: 'motion_answer',
      outcome: 'withdrawn',
    });
    // The text under a short title is not part of it.
    expect(item('vastmanland', '10').title).toBe('Prisceremonier');
  });

  it('reads the column of an X, also on a page without the header and with a wrapped name', () => {
    expect(item('halland', '135').votes).toEqual([
      expect.objectContaining({
        detail: 'per_party',
        totals: [3, 2, 1, null],
        parties: {
          S: [0, 1, 0, null],
          M: [1, 0, 0, null],
          SD: [1, 0, 0, null],
          KD: [1, 0, 0, null],
          V: [0, 1, 0, null],
          MP: [0, 0, 1, null],
        },
      }),
    ]);
  });

  it('downgrades to totals when the party sums do not match the stated totals', () => {
    expect(item('halland', '136').votes).toEqual([
      { detail: 'totals', meaning: { yes: null, no: null }, totals: [4, 1, null, null] },
    ]);
    expect(results.halland.warnings).toEqual([{ paragraph: '136', code: 'vote_sum_mismatch' }]);
    expect(item('halland', '137')).toMatchObject({ kind: 'motions_filed', outcome: 'referred' });
  });

  it('counts what it did not understand', () => {
    expect(results.stockholm.counts).toMatchObject({ items: 4, outcomeNotStated: 1 });
  });
});

describe('phrasings', () => {
  it('takes the outcome from the decision, not the figures: a minority referral wins', () => {
    const text = `Omröstning
Omröstningen utfaller med 36 ja-röster mot 45 nej-röster.
Beslut
Ärendet återremitteras till kommunstyrelsen.`;
    const figures = text.split('\n')[1]!;
    const [vote] = statements(figures, minutesProfile('kommun/malmo'));
    expect(vote!.totals).toEqual([36, 45, null, null]);
    expect(itemOutcome(sections(text.split('\n')))).toBe('referred');
  });

  it('gives no single outcome to points that went different ways', () => {
    const parts = sections(['Beslut', 'Förslaget godkänns. Motionen avslås.']);
    expect(itemOutcome(parts)).toBe('other');
  });

  it('does not read a committee reservation as one here', () => {
    const parts = sections(['Ärendet', 'Nämnden beslutade och (M) reserverade sig.']);
    expect(itemReservations(parts, minutesProfile('x')).parties).toEqual([]);
  });

  it('drops a meaning or a title that it cannot clear of names', () => {
    const profile = minutesProfile('x');
    expect(safeMeaning('Anna Andersson förslag', profile)).toBeNull();
    expect(safeMeaning('Moderaternas förslag', profile)).toBe('Moderaternas förslag');
    const title = (raw: string, kind: LocalItem['kind']) =>
      safeTitle(raw, kind, namesIn(''), profile).title;
    expect(title('Fyllnadsval efter Nils Testsson', 'election')).toBe('Valärende');
    expect(title('Medborgarförslag från Nils Testsson om bänkar', 'decision')).toBe(
      'Medborgarförslag från …',
    );
    expect(title('Interpellation från A B (V) till C D (S)', 'interpellation')).toBe(
      'Interpellation',
    );
  });
});
