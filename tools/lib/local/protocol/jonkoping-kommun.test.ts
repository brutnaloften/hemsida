import { describe, expect, it } from 'vitest';
import { parseMinutes } from './parse.ts';
import { minutesProfile } from './profile.ts';

const profile = minutesProfile('kommun/jonkoping');

/** A page as the minutes print one, with its header and footer. Invented text and names. */
const page = (body: string) =>
  `Justerandes sign \nUtdragsbestyrkande \nSammanträdesprotokoll \nKommunfullmäktige \n2026-11-17 \n${body}\nSida 2 av 9`;

const item = (n: number, title: string, body: string) =>
  `§ ${n} \n${title} \nKs/2026:${n} 000 \nSammanfattning \nText. \n${body}\n`;

const decision = (points: string) =>
  `Kommunfullmäktiges beslut \nPå förslag av ordföranden beslutar kommunfullmäktige följande: \n${points} \n`;

const read = (...pages: string[]) => parseMinutes({ pages: pages.map(page) }, profile);

describe('Jönköpings kommun minutes', () => {
  it('reads points marked with symbol dashes, and what they decide', () => {
    const { items } = read(
      item(1, 'Taxa för tillsyn 2027', decision('\uF02D Taxan godkänns.')),
      item(2, 'Motion om cykelvägar', decision('\u2212 Motionen avslås.')),
      item(3, 'Motion om parker', decision('\uF02D Motionen anses vara besvarad.')),
      item(
        4,
        'Motion om bänkar',
        decision(
          '– Tekniska nämnden ges i uppdrag att sätta upp bänkar.\n– Motionen anses bifallen.',
        ),
      ),
      item(
        5,
        'Motion om lampor',
        decision(
          '– Stadsbyggnadsnämnden får i uppdrag att utreda om lampor kan sättas upp.\n– Motionen förklaras i övrigt vara besvarad.',
        ),
      ),
    );
    expect(items.map((i) => i.outcome)).toEqual([
      'approved',
      'rejected',
      'answered',
      'approved',
      'other',
    ]);
    expect(items[0]!.diarienummer).toBe('Ks/2026:1');
  });

  it('gives no yes to a sentence that goes on to something else', () => {
    const { items } = read(
      item(1, 'Taxa', decision('– Taxan godkänns men avgiften avslås.')),
      item(2, 'Taxa', decision('– Planen antas med följande ändring: avsnitt två utgår.')),
    );
    expect(items.map((i) => i.outcome)).toEqual(['not_stated', 'not_stated']);
  });

  it('takes a paragraph number alone on its line, not a clause of an appended tariff', () => {
    const { items } = read(
      item(7, 'Taxa', `${decision('– Taxan godkänns.')}Beslutet expedieras till: \nKontoret`),
      '§ 1 Avgiftsskyldig \n§ 2 Avgiftstyper \n§ 3 Fastighetstyper \n',
    );
    expect(items.map((i) => i.paragraph)).toEqual(['7']);
  });

  it('joins a word split over two lines', () => {
    const { items } = read(item(1, 'Motion om be-\nlysning och cykel\u00AD\nvägar', ''));
    expect(items[0]!.title).toBe('Motion om belysning och cykelvägar');
  });

  const behind = [
    'Kommunstyrelsens behandling 2026-11-10 ',
    'Omröstning ',
    'Kommunstyrelsen har med 8 ja-röster mot 7 nej-röster därmed beslutat enligt förslaget. ',
    'Reservationer ',
    'Test Testsson (KD) reserverar sig mot beslutet. ',
    'Kommunfullmäktiges behandling 2026-11-17 ',
    'Omröstning ',
    'Omröstning begärs och följande propositionsordning godkänns: ',
    'Ja-röst för bifall till kommunstyrelsens förslag. ',
    'Nej-röst för avslag på förslaget. ',
    'Upprop förrättas och därvid avges 2 ja-röster mot 1 nej-röster på sätt som framgår av omröstningslista nr 4. ',
  ].join('\n');
  const reserved = [
    'Reservationer ',
    'Alla tjänstgörande inom Socialdemokraterna och Center-',
    'partiet reserverar sig mot beslutet till förmån för kommunalrådet Mall Mallssons (S) förslag. ',
    'Kommunalrådet Prov Provsson (V) reserverar sig mot beslutet. ',
  ].join('\n');
  const list = (rows: string) =>
    `Voteringsresultat \nMötesdatum: Kommunfullmäktige 2026-11-17 \nÄrende: § 1 Taxa \nAntal Ja: 2 Antal Nej: 1 Antal Avstår: 0 Antal Frånvarande: 0 \nTid: 13:00 Omröstningslista nr 4 \n${rows}`;

  it("reads the council's vote, its list and reservations, and not the board's", () => {
    const { items, warnings } = read(
      item(
        1,
        'Taxa',
        `${behind}\n${decision('– Taxan godkänns.')}${reserved}\nBeslutet expedieras till: \nKontoret`,
      ),
      list('1 (M) Test Testsson Ledamot Ja \n2 (M) Exempel Exempelsson Ersättare Ja \n'),
      'Tid: 13:00 Omröstningslista nr 4 \n3 (S) Mall Mallsson 1:e v Ordf Nej \n',
    );
    expect(warnings.map((w) => w.code)).toEqual([]);
    expect(items[0]!.reservations).toEqual(['C', 'S', 'V']);
    expect(items[0]!.votes).toEqual([
      {
        detail: 'per_party',
        totals: [2, 1, 0, 0],
        parties: { M: [2, 0, 0, 0], S: [0, 1, 0, 0] },
        meaning: { yes: 'bifall till kommunstyrelsens förslag', no: 'avslag på förslaget' },
      },
    ]);
  });

  const votes = (before: string) =>
    read(
      item(
        1,
        'Budget',
        [
          'Kommunfullmäktiges behandling 2026-11-17 ',
          'Omröstning ',
          before,
          'Upprop förrättas och därvid avges 2 ja-röster mot 1 nej-röster på sätt som framgår av omröstningslista nr 1. ',
          decision('– Budgeten godkänns.'),
        ].join('\n'),
      ),
    ).items[0]!.votes.map((v) => v.meaning);

  it.each([
    'Omröstning begärs och följande propositionsordning godkänns: ',
    'Omröstning begärs och följande propositionsordning godkänns gällande \nmotförslag: ',
    'Följande propositionsordning godkänns gällande omröstningen: ',
    'Följande propositionsordning godkänns gällande huvudomröstningen: ',
    'Härefter godkänner kommunfullmäktige följande propositionsord-\nning för huvudomröstningen: ',
  ])('reads yes and no after "%s", without the title of who moved', (lead) => {
    expect(
      votes(
        `${lead}\nJa-röst för bifall till kommunalrådet Mall Mallssons (S) förslag. \nNej-röst för bifall till oppositionsrådet Prov Provsson (M) förslag. `,
      ),
    ).toEqual([{ yes: 'bifall till S:s förslag', no: 'bifall till M:s förslag' }]);
  });

  const unnamed = [
    'Ordföranden ställer proposition på kommunstyrelsens förslag och finner ',
    'att kommunfullmäktige bifallit förslaget. ',
    'Omröstning begärs och följande propositionsordning godkänns: ',
    'Ja-röst för bifall till förslaget. ',
    'Nej-röst för avslag på förslaget. ',
  ].join('\n');

  it('names the fee a vote was on from the heading above it', () => {
    expect(votes(`Taxa för boende med LSS \n${unnamed}`)).toEqual([
      {
        yes: 'bifall till förslaget om taxa för boende med LSS',
        no: 'avslag på förslaget om taxa för boende med LSS',
      },
    ]);
  });

  it('gives no wording to a vote on a proposal that nothing names', () => {
    expect(votes(unnamed)).toEqual([{ yes: null, no: null }]);
  });

  it('names each of several fee votes in a row by its own heading', () => {
    const figures =
      'Upprop förrättas och därvid avges 2 ja-röster mot 1 nej-röster på sätt som framgår av omröstningslista nr 2. \n';
    expect(
      votes(
        [
          `Taxa för lokaler \n${unnamed.split('Omröstning')[0]}`,
          `Taxa för larm \n${unnamed}`,
          figures,
          `Taxa för mat \n${unnamed}`,
        ].join('\n'),
      ).map((m) => m.yes),
    ).toEqual(['bifall till förslaget om taxa för larm', 'bifall till förslaget om taxa för mat']);
  });
});
