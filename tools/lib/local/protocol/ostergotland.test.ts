/** Region Östergötland's layout, with invented text and names. */
import { describe, expect, it } from 'vitest';
import { parseMinutes } from './parse.ts';
import { minutesProfile } from './profile.ts';

const PAGE = `
§ 201
Partistöd 2027
Dnr: RÖ 2026/1
Regionfullmäktiges beslut
1. att partistödet år 2027 är 100 000 kronor per mandat.
Regionstyrelsens förslag till beslut
1. att partistödet år 2027 är 100 000 kronor per mandat.
Förslag till beslut på sammanträdet
Testa Testsson (M) yrkar avslag.
Reservationer
Samtliga tjänstgörande ledamöter och ersättare för Moderaterna och Liberalerna reserverar sig till
förmån för Testa Testssons yrkande.
Beskrivning av ärendet
Text om ärendet.
§ 202
Ordning för inkallande av ersättare
Dnr: RÖ 2026/2
1. att presidiet i avgående regionstyrelsen behåller sina nuvarande arvoden till årets slut.
§ 203
Återtagande av motioner
Testa Testsson (M) återtar en motion.
`;

describe('region/ostergotland', () => {
  const { items } = parseMinutes({ pages: [PAGE] }, minutesProfile('region/ostergotland'));

  it('reads the decision under the region’s own heading, and the reservation', () => {
    expect(items[0]).toMatchObject({
      paragraph: '201',
      title: 'Partistöd 2027',
      diarienummer: 'RÖ 2026/1',
      outcome: 'approved',
      reservations: ['L', 'M'],
    });
  });

  it('reads a decision written under the case number with no heading', () => {
    expect(items[1]).toMatchObject({ paragraph: '202', outcome: 'approved' });
  });

  it('counts motions taken back as no decision', () => {
    expect(items[2]).toMatchObject({ paragraph: '203', kind: 'procedural' });
  });
});
