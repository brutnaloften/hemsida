import { describe, expect, it } from 'vitest';
import { parseMinutes } from './parse.ts';
import { minutesProfile } from './profile.ts';

const profile = minutesProfile('region/kalmar-lan');

/** A page as the minutes print one, with its header and footer. Invented text and names. */
const page = (body: string, n = 1) =>
  `SAMMANTRÄDESPROTOKOLL \nDatum \n2026-11-25 \n \nRegionfullmäktige \n \n${body}\nSida ${n} av 9\nComfact Signature Referensnummer: 100000SE`;

const item = (n: number, title: string, body: string) =>
  `§ ${n}  Ärendenummer RS 2026/${n} \n${title} \n${body}\n`;

const decision = (text: string, rest = '') => `Beslut \nRegionfullmäktige ${text} \n${rest}`;

const read = (...pages: string[]) => parseMinutes({ pages: pages.map(page) }, profile);

const names = ['Anna Exempel (S)', 'Bo Exempel (S)', 'Cim Prov (M)', 'Dag Prov (M)'];

/** An appendix: two members a line, the longer column going on below the result. */
const appendix = (n: number, result: string, left: string[], right: string[]) =>
  [
    `Protokollsbilaga ${n} `,
    `§ 2  RS 2026/2 `,
    'Omröstningslista – Förslag från Cim Prov (M) ',
    'Ledamot Ja Nej Avstår  Ledamot Ja Nej Avstår ',
    ...right.map(
      (r, i) => `${left[i]}    ${r}  ${i === right.length - 1 ? `\nResultat ${result} ` : ''}`,
    ),
    ...left.slice(right.length).map((l) => `${l}        `),
    ' ',
  ].join('\n');

const vote = (what: string, figures: string, list: number) =>
  [
    `• Moderaternas förslag ${list}, i stycke 4.2 Bra bemötande: `,
    `- Ledamot som avslår ${what} röstar ja. `,
    `- Ledamot som bifaller ${what} röstar nej. `,
    `Regionfullmäktige avslår ${what} med resultatet ${figures}. Hur varje ledamot röstar `,
    `redovisas i protokollsbilaga ${list}. `,
  ].join('\n');

const voteItem = (votes: string) =>
  item(
    2,
    'Regionplan 2027',
    decision(
      'fastställer planen.',
      `Överläggning \n--- \nOrdförande frågar om regionfullmäktige bifaller förslagen. \n${votes}\n`,
    ),
  );

describe('Region Kalmar län minutes', () => {
  it('takes only a paragraph with a case number as an item, and cuts the title at the decision', () => {
    const { items } = read(
      item(
        1,
        'Svar på motion om avgiftsfri parkering, ställd av Anna \nExempel (S)',
        decision(
          'avslår motionen om avgiftsfri parkering.',
          'Handlingar \n1. Protokollsutdrag från regionstyrelsen \n§ 117 \n',
        ),
      ),
    );
    expect(items).toEqual([
      expect.objectContaining({
        paragraph: '1',
        title: 'Svar på motion om avgiftsfri parkering',
        diarienummer: 'RS 2026/1',
        kind: 'motion_answer',
        outcome: 'rejected',
      }),
    ]);
  });

  it('reads paragraphs far apart, as in a file of those adjusted at once', () => {
    const { items } = read(
      item(63, 'Taxor', decision('fastställer taxan.')),
      item(75, 'Taxor', decision('fastställer taxan.')),
    );
    expect(items.map((i) => i.paragraph)).toEqual(['63', '75']);
  });

  it('reads a handling printed after a rule as one without a vote', () => {
    const { items } = read(
      item(
        1,
        'Taxor',
        decision(
          'fastställer taxan.',
          'Bakgrund \nTaxan ses över. \n--- \nEfter avslutad överläggning beslutar regionfullmäktige enligt \nregionstyrelsens förslag. \nExpedierat till: Anna Exempel (S) \n',
        ),
      ),
    );
    expect(items[0]).toMatchObject({ outcome: 'approved', method: 'no_vote' });
  });

  it('counts nominations and extended appointments as elections, information as procedure', () => {
    const { items } = read(
      item(1, 'Nominering av ledamot', decision('nominerar Anna Exempel (S) till ledamot.')),
      item(2, 'Förlängning av uppdrag som revisorer', decision('förlänger uppdragen.')),
      item(3, 'Information från revisorerna', 'Revisorerna informerar om rapporten. \n'),
    );
    expect(items.map((i) => i.kind)).toEqual(['election', 'election', 'procedural']);
    expect(items[2]!.title).toBe('Information från revisorerna');
  });

  it('takes the quoted wording of an addition off the decision', () => {
    const { items } = read(
      item(
        1,
        'Tillägg till Regler',
        `Beslut \nRegionfullmäktige antar följande tillägg i Regler för arvoden: \nTillägg under stycket Årsarvoden: \n”Medel får inte användas. \nDet gäller inte annat.” \nEkonomiska konsekvenser hanteras inom budgetram. \n`,
      ),
    );
    expect(items[0]!.outcome).toBe('approved');
  });

  it('ties each vote to the list it cites, though two have the same figures', () => {
    const result = read(
      voteItem(
        `${vote('Moderaternas förslag 1', '2 ja och 2 nej', 1)}\n${vote('Moderaternas förslag 2', '2 ja och 2 nej', 2)}`,
      ),
      // Printed in the other order.
      appendix(
        2,
        '2 2',
        [`${names[2]} Ja`, `${names[3]} Ja`, `${names[0]}  Nej`, `${names[1]}  Nej`],
        ['Cim Annan (KD) Deltar inte.'],
      ),
      appendix(
        1,
        '2 2',
        [`${names[0]} Ja`, `${names[1]} Ja`, `${names[2]}  Nej`, `${names[3]}  Nej`],
        ['Cim Annan (KD) Deltar inte.'],
      ),
    );
    const [first, second] = result.items[0]!.votes;
    expect(first).toMatchObject({
      detail: 'per_party',
      totals: [2, 2, null, null],
      parties: { S: [2, 0, null, null], M: [0, 2, null, null] },
      meaning: { yes: 'avslår Moderaternas förslag 1', no: 'bifaller Moderaternas förslag 1' },
    });
    expect(second).toMatchObject({ parties: { M: [2, 0, null, null], S: [0, 2, null, null] } });
    expect(JSON.stringify(result.items)).not.toMatch(/Exempel|Cim|Dag/);
  });

  it('keeps totals only where the text and the cited list disagree', () => {
    const { items, warnings } = read(
      voteItem(vote('Moderaternas förslag 1', '2 ja och 1 nej', 1)),
      appendix(1, '1 1', [`${names[0]} Ja`], [`${names[2]} Nej`]),
    );
    expect(items[0]!.votes).toEqual([
      expect.objectContaining({ detail: 'totals', totals: [2, 1, null, null] }),
    ]);
    expect(warnings).toContainEqual({ paragraph: '2', code: 'vote_sum_mismatch' });
  });

  it('gives a member printed without a party the one written after the name elsewhere', () => {
    const { items } = read(
      voteItem(vote('Moderaternas förslag 1', '1 ja, 1 nej och 1 som avstår', 1)),
      item(3, 'Val', decision('utser Per Exempel (S) till ledamot.')),
      // The signature stamp runs into the first line of the appendix.
      [
        'Comfact Signature Referensnummer: 100000SEProtokollsbilaga 1 ',
        '§ 2  RS 2026/2 ',
        'Ledamot Ja Nej Avstår  Ledamot Ja Nej Avstår ',
        `Per Exempel Ja    ${names[2]}  Nej `,
        `${names[3]}   Avstår `,
        'Resultat 1 1 1 ',
      ].join('\n'),
    );
    expect(items[0]!.votes[0]).toMatchObject({
      detail: 'per_party',
      parties: { S: [1, 0, 0, null], M: [0, 1, 1, null] },
    });
  });

  it('reads the reservations of several parties', () => {
    const { items } = read(
      item(
        1,
        'Regionplan 2027',
        decision(
          'fastställer planen.',
          'Reservation \nSamtliga ledamöter från Moderaterna och Kristdemokraterna samt \nSverigedemokraterna reserverar sig mot beslutet till förmån för respektive egna förslag. \n',
        ),
      ),
    );
    expect(items[0]!.reservations).toEqual(['KD', 'M', 'SD']);
  });
});
