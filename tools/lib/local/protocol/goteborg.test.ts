/** The shapes of Göteborg's minutes, with invented members. */
import { describe, expect, it } from 'vitest';
import { parseMinutes } from './parse.ts';
import { minutesProfile } from './profile.ts';

const parse = (...lines: string[]) =>
  parseMinutes({ pages: [lines.join('\n')] }, minutesProfile('kommun/goteborg'));

const item = (title: string, ...rest: string[]) =>
  parse('§ 1 Ärendenummer SLK-2026-00001', title, 'Beslut', ...rest).items[0]!;

describe('Göteborg', () => {
  it('reads the case number, the outcome and a party’s reservation', () => {
    const got = item(
      'Motion om att införa maxtak',
      'Enligt kommunstyrelsens förslag:',
      'Den av Testa Testsson väckta motionen avslås.',
      'Reservationer',
      'Ledamöterna från D och SD reserverar sig mot beslutet.',
    );
    expect(got.diarienummer).toBe('SLK-2026-00001');
    expect(got.outcome).toBe('rejected');
    expect(got.reservations).toEqual(['DEM', 'SD']);
  });

  it('pairs a vote with the appendix it cites and counts the seats by party', () => {
    const got = parse(
      '§ 1 Ärendenummer SLK-2026-00001',
      'Kompletterande budget',
      'Beslut',
      'Enligt kommunstyrelsens förslag:',
      'Förslaget godkänns.',
      'Omröstning',
      'Godkänd voteringsproposition: ”Ja för bifall till kommunstyrelsens förslag. Nej för bifall till yrkandet från Testa Testsson.” Omröstningen utfaller med 2 Ja mot 1 Nej.',
      'Hur var och en röstar framgår av Bilaga 2.',
      'Bilaga 1',
      'Yrkanden',
      'Bilaga 2',
      'Antal Ja: 2',
      'Antal Nej: 1',
      'Antal Avstår: 0',
      'Antal Frånvarande: 0',
      'Testa Testsson S 1 Ordförande Ja',
      'Prova Provsson V 2 1:e v Ordf Ja',
      'Exempel Exempelsson D 3 Ledamot Nej',
    ).items[0]!;
    expect(got.votes).toEqual([
      {
        detail: 'per_party',
        meaning: { yes: 'bifall till kommunstyrelsens förslag', no: null },
        totals: [2, 1, 0, 0],
        parties: { S: [1, 0, 0, 0], V: [1, 0, 0, 0], DEM: [0, 1, 0, 0] },
      },
    ]);
  });

  it('reads the fixed wordings with a number or a list of parties in them', () => {
    expect(
      item(
        'Bestämmande av antal ledamöter',
        '1. Antalet ledamöter i kommunstyrelsen ska vara 13.',
        '2. Antalet kommunalråd ska vara 18.',
      ).outcome,
    ).toBe('approved');
    expect(
      item(
        'Utbetalning av kommunalt partistöd för år 2027',
        'Partistöd för år 2027 utbetalas till de i kommunfullmäktige representerade partierna i enlighet med tabellen i yrkandet från MP, S och V.',
      ).outcome,
    ).toBe('approved');
  });

  it('leaves an unknown decision not stated', () => {
    expect(item('Information om ett arbete', 'Information om arbetet med trygghet.').outcome).toBe(
      'not_stated',
    );
  });
});
