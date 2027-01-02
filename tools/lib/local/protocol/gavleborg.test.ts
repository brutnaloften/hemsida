/** Region Gävleborg's shapes and vote tables, with invented names. */
import { describe, expect, it } from 'vitest';
import { isClearUrl } from '../slugs.ts';
import { safeMeaning } from './names.ts';
import { parseMinutes } from './parse.ts';
import { minutesProfile } from './profile.ts';
import { itemTitle } from './text.ts';

const profile = minutesProfile('region/gavleborg');

const HEADER =
  '  Ledamöter            Parti   Ersättare     Ja     Nej     Avst     Frånv      Kvitt';
/** A member's row with the X under the column that starts where `answer` does in the header. */
const row = (member: string, answer: string) =>
  `${member.padEnd(HEADER.indexOf(` ${answer}`) + 1)}X`;

const list = (number: number, rows: string[], sums: string) => [
  `Voteringslista nr. ${number}`,
  HEADER,
  ...rows,
  `   SUMMA:   ${sums}`,
];

const FIRST = list(
  1,
  [row('  Testa Testsson  (S)', 'Ja'), row('  Prov Provsson   (M)', 'Nej')],
  '1 1 0 0 0',
);
// The party mark wraps around the member's line in a narrow column.
const SECOND_DAY = list(
  1,
  [
    row('  Testa Testsson  (S)', 'Ja'),
    '      (SV',
    row('  Exempel Exempelsson', 'Nej'),
    '      G)',
  ],
  '1 1 0 0 0',
);

const vote = (mover: string) => [
  'Omröstning',
  'Omröstning begärs och genomförs. Regionfullmäktige godkänner följande propositionsordning:',
  `• Ja-röst för bifall till ${mover} yrkande`,
  '• Nej-röst för bifall till regionstyrelsens förslag till beslut',
  'Omröstningen utfaller så att 1 ledamöter röstar ja och 1 ledamöter röstar nej.',
];

const item = (n: number, title: string, ...body: string[]) => [`§${n}`, title, ...body];

const lines = [
  ...item(
    10,
    'Motion (S) - Jämlikhetsmotion 7: Det tidiga livet (RS 2024/11)',
    'Beslut',
    '1. Motionen avskrivs på motionärernas begäran.',
    'Sammanfattning',
    'Motion (S) har lämnats om RS 2020/999.',
  ),
  ...item(
    11,
    'Skattesats år 2027 (RS 2026/12)',
    'Beslut',
    '1. Skattesatsen för år 2027 fastställs till 11,51 kronor.',
    'Reservationer',
    'Ledamöter tillhörande Moderaterna och Sjukvårdspartiet Gävleborg reserverar sig till förmån',
    'för eget yrkande.',
    ...vote('Testa Testssons (S)'),
    ...FIRST,
  ),
  ...item(
    12,
    'Regional biblioteksplan',
    'Beslut',
    '1. Regionfullmäktige avslår regionstyrelsens förslag till biblioteksplan.',
    ...vote('Prov Provssons (M)'),
    ...SECOND_DAY,
  ),
];

const text = { pages: [lines.join('\n')], layoutPages: [[...FIRST, ...SECOND_DAY].join('\n')] };

describe('Region Gävleborg', () => {
  const { items } = parseMinutes(text, profile);

  it('keeps a title that prints its case number, and only that number', () => {
    expect(items[0]).toMatchObject({
      title: 'Motion - Jämlikhetsmotion 7: Det tidiga livet',
      diarienummer: 'RS 2024/11',
      kind: 'motion_answer',
      outcome: 'withdrawn',
    });
    expect(items[2]!.diarienummer).toBeUndefined();
  });

  it('reads adoptions and reservations', () => {
    expect(items[1]).toMatchObject({ outcome: 'approved', reservations: ['M', 'SJPG'] });
  });

  it('pairs each list with its item when the numbering starts over', () => {
    expect(items[1]!.votes).toEqual([
      {
        detail: 'per_party',
        meaning: {
          yes: 'bifall till S:s yrkande',
          no: 'bifall till regionstyrelsens förslag till beslut',
        },
        totals: [1, 1, 0, 0],
        parties: { S: [1, 0, 0, 0], M: [0, 1, 0, 0] },
      },
    ]);
    expect(items[2]!.votes[0]).toMatchObject({
      detail: 'per_party',
      parties: { S: [1, 0, 0, 0], SJPG: [0, 1, 0, 0] },
    });
  });

  it('keeps the genitive of a mover replaced by the party', () => {
    expect(safeMeaning('avslag till Prov Provssons (C) ändringsyrkande fem (5)', profile)).toBe(
      'avslag till C:s ändringsyrkande fem (5)',
    );
    expect(safeMeaning('Testa Testssons (M) förslag', profile)).toBe('M:s förslag');
    expect(safeMeaning('yrkandet från Testa Testsson (S)', profile)).toBe('yrkandet från S');
  });

  it('joins a title broken after a dash', () => {
    const block = { head: 'Bassängträning i Hudiksvall–', lines: ['Nordanstig'] };
    expect(itemTitle({ paragraph: '1', start: 0, ...block }, profile.diarienummer, true)).toBe(
      'Bassängträning i Hudiksvall–Nordanstig',
    );
  });

  it('clears the names of paragraphs adjusted at once', () => {
    const url =
      'https://moten.lg.se/committees/regionfullmaktige/mote-2026-11-25/protocol/ojp-reviderad-ss359-rf-2026-11-25pdf?downloadMode=open';
    expect(isClearUrl(url)).toBe(true);
  });
});
