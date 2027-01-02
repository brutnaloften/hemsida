/** Region Östergötland's layout, with invented text and names. */
import { describe, expect, it } from 'vitest';
import { parseMinutes } from './parse.ts';
import { minutesProfile } from './profile.ts';
import { itemOutcome } from './classify.ts';
import { sections } from './text.ts';

/** Every page has the same header and footer, and most print the decision heading. */
const page = (n: number, body: string) =>
  `PROTOKOLL 2026-11-26\nRegionfullmäktige\n${body.trim()}\nSida ${n} av 5\n`;

const PAGES = [
  `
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
`,
  `
§ 202
Utse regionfullmäktiges sekreterare
Regionfullmäktiges beslut
Att utse Testa Testsson till sekreterare under mandatperioden.
`,
  `
§ 203
Delårsrapport augusti 2026 Region
Östergötland inkl Förvaltningsberättelse
Dnr: RÖ 2026/3
Regionfullmäktiges beslut
1. att godkänna redovisad delårsrapport.
Regionstyrelsens förslag till beslut
1. att godkänna redovisad delårsrapport och avslå yrkandet.
`,
  `
§ 204
Interpellation Hur skyddas förvaring?
Dnr: RÖ 2026/4
Regionfullmäktiges beslut
1. att interpellationen anses ställd och besvarad.
Sammanträdet
Regionfullmäktige medger att interpellationen får ställas:
Text om frågan.
`,
  `
§ 205
Återtagande av motioner
Testa Testsson (M) återtar en motion.
`,
].map((body, i) => page(i + 1, body));

describe('region/ostergotland', () => {
  const { items } = parseMinutes({ pages: PAGES }, minutesProfile('region/ostergotland'));

  it('reads the decision under the region’s own heading, and the reservation', () => {
    expect(items[0]).toMatchObject({
      paragraph: '201',
      title: 'Partistöd 2027',
      diarienummer: 'RÖ 2026/1',
      outcome: 'approved',
      reservations: ['L', 'M'],
    });
  });

  it('keeps a decision heading that most pages print, also without a case number', () => {
    expect(items[1]).toMatchObject({ paragraph: '202', outcome: 'approved' });
  });

  it('reads a title that wraps early up to the case number', () => {
    expect(items[2]).toMatchObject({
      title: 'Delårsrapport augusti 2026 Region Östergötland inkl Förvaltningsberättelse',
      // The proposal under its own heading is not read as the decision.
      outcome: 'approved',
    });
  });

  it('ends the decision on an interpellation at the account of the debate', () => {
    expect(items[3]).toMatchObject({ kind: 'interpellation', outcome: 'answered' });
  });

  it('counts motions taken back as no decision', () => {
    expect(items[4]).toMatchObject({ paragraph: '205', kind: 'procedural' });
  });
});

describe('an approval with an ending', () => {
  const outcome = (sentence: string, place = 'region/ostergotland') =>
    itemOutcome(sections(['Beslut', sentence]), 'decision', '', minutesProfile(place).shapes);

  it.each([
    'att uppdra till regionstyrelsen att revidera beslutade planer',
    'att ge nämnden i uppdrag att under 2027 besluta om mindre förändringar av taxan',
    'att presidiet i avgående regionstyrelsen behåller sina nuvarande arvoden till årets slut',
  ])('is a yes: %s', (sentence) => {
    expect(outcome(`${sentence}.`)).toBe('approved');
    expect(outcome(`${sentence}, men avslå förslaget i övrigt.`)).toBe('not_stated');
    expect(outcome(`${sentence} och avslå förslaget i övrigt.`)).toBe('not_stated');
  });

  it('is read for this place only', () => {
    expect(outcome('att fastställa föredragningslistan.', 'kommun/uppsala')).toBe('not_stated');
  });
});
