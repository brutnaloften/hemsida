/** The shapes of Uppsala's minutes, with invented members. */
import { describe, expect, it } from 'vitest';
import { parseMinutes } from './parse.ts';
import { minutesProfile } from './profile.ts';

const parse = (...lines: string[]) =>
  parseMinutes({ pages: [lines.join('\n')] }, minutesProfile('kommun/uppsala'));

const motion = (decision: string[], ...rest: string[]) =>
  parse(
    '§ 1',
    'Svar på motion om att införa',
    'kulturfrizoner från Testa Testsson (C)',
    'KSN-2026-00001',
    'Beslut',
    'Kommunfullmäktige beslutar',
    ...decision,
    ...rest,
  ).items[0]!;

describe('Uppsala', () => {
  it('reads the whole title up to the case number and takes off the mover', () => {
    const item = motion(['1. att besvara motionen med föredragningen i ärendet.']);
    expect(item.title).toBe('Svar på motion om att införa kulturfrizoner');
    expect(item.outcome).toBe('answered');
  });

  it('reads a vote with its wording and the members by party', () => {
    const item = motion(
      ['1. att avslå motionen.'],
      'Beslutsgång',
      'Omröstning begärs och genomförs. Kommunfullmäktige godkänner följande omröstningsproposition: Rösta Ja för att bifalla kommunstyrelsens förslag, rösta Nej för att bifalla motionen. Med 2 ja-röster mot 1 nej-röster och 1 som avstår finner ordförande att kommunfullmäktige bifaller kommunstyrelsens förslag att besvara motionen',
      'Reservationer',
      'Närvarande ledamöter (C) och (UP) reserverar sig mot beslutet till förmån för bifall till motionen.',
      'Omröstningsdetaljer',
      'Ja-röst avger:',
      'Testa Testsson (S), Prova Provsson (S)',
      'Nej-röster avger:',
      'Exempel Exempelsson (C).',
      'Avstår gör:',
      'Mall Mallsson (L).',
    );
    expect(item.outcome).toBe('rejected');
    expect(item.reservations).toEqual(['C', 'UPDEM']);
    expect(item.votes).toEqual([
      {
        detail: 'per_party',
        meaning: { yes: 'bifalla kommunstyrelsens förslag', no: 'bifalla motionen' },
        totals: [2, 1, 1, null],
        parties: { S: [2, 0, 0, null], C: [0, 1, 0, null], L: [0, 0, 1, null] },
      },
    ]);
  });

  it('keeps a party’s grounds out of the reading, and other statements out of reservations', () => {
    const item = motion(
      ['1. att avslå motionen.'],
      'Reservationer',
      'Närvarande ledamöter (M) reserverar sig mot beslutet med följande motivering: Vi vill mer.',
      'Det behövs.',
      'Särskilda yttranden',
      'Testa Testsson (SD) anmäler följande särskilda yttrande: Vi håller med.',
    );
    expect(item.reservations).toEqual(['M']);
  });

  it('reads two points on one motion as other, and an unknown ending as not stated', () => {
    const both = motion([
      '1. att besvara de tre första att-satserna i förslaget med föredragningen i ärendet, samt',
      '2. att bifalla den sista att-satsen genom att ge nämnden i uppdrag att utreda saken.',
    ]);
    expect(both.outcome).toBe('other');
    for (const point of [
      '1. att avslå motionen och anslå en miljon kronor.',
      '1. att återremittera ärendet med motiveringen att bereda det samt avslå resten.',
    ]) {
      expect(motion([point]).outcome).toBe('not_stated');
    }
  });

  it('rejects "motion om … från X" only when it names the whole subject', () => {
    const answer = (title: string, object: string) =>
      parse(
        '§ 1',
        title,
        'KSN-2026-00001',
        'Beslut',
        'Kommunfullmäktige beslutar',
        `1. att avslå motion om ${object} från Testa Testsson (C).`,
      ).items[0]!;
    const schools = 'Svar på motion om bättre skolor från Testa Testsson (C)';
    const budget =
      'Svar på motion om Mål och budget 2028 med plan för 2029 från Testa Testsson (C)';

    expect(answer(schools, 'bättre skolor').outcome).toBe('rejected');
    expect(answer(budget, 'budget 2028 med plan för 2029').outcome).toBe('rejected');
    for (const [title, object] of [
      [schools, 'bättre skolor, första att-satsen,'],
      [schools, 'bättre skolor vad gäller punkt 2'],
      [schools, 'bättre skolor såvitt avser förskolan'],
      [schools, 'skolor'],
      [schools, 'något helt annat'],
      [budget, 'budget'],
      [budget, 'plan för 2029'],
      [schools.replace('Testa', 'Prova'), 'bättre skolor'],
    ] as const) {
      expect(answer(title, object).outcome, object).toBe('not_stated');
    }

    const item = answer('Mål och budget 2028', 'budget');
    expect(item.kind).toBe('decision');
    expect(item.outcome).toBe('not_stated');
  });

  it('approves the board’s proposal, also where the finding stands under "Yrkanden"', () => {
    const item = parse(
      '§ 1',
      'Godkännande av nya delägare och justerat aktieägaravtal',
      'KSN-2026-00002',
      'Beslut',
      'Kommunfullmäktige beslutar',
      '1. att godkänna förslaget till nytt aktieägaravtal.',
      'Yrkanden',
      'Ordföranden finner att kommunfullmäktige bifaller kommunstyrelsens förslag.',
    ).items[0]!;
    expect(item.kind).toBe('decision');
    expect(item.outcome).toBe('approved');
  });
});
