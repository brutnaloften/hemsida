/** The layout and shapes of Region Gotland's minutes, with invented members. */
import { describe, expect, it } from 'vitest';
import { mergeMinutes } from '../merge.ts';
import { parseMinutes } from './parse.ts';
import { minutesProfile } from './profile.ts';

const parse = (...lines: string[]) =>
  parseMinutes({ pages: [lines.join('\n')] }, minutesProfile('region/gotland'));

const item = (title: string, decision: string[], ...rest: string[]) =>
  parse(
    `RF § 1 ${title}`,
    'Ärendenummer: RS 2026/1',
    'Regionfullmäktiges beslut',
    ...decision,
    ...rest,
  ).items[0]!;

const FOUND = 'Ordförande ställer proposition på regionstyrelsens förslag och finner att det';

describe('Region Gotland', () => {
  it('reads the "RF §" headings, their case numbers and the bulleted decision', () => {
    const read = item(
      'Taxa för sotning',
      ['· Taxa för sotning fastställs att gälla från den 1 januari 2027.'],
      'Ärendets behandling under mötet',
      `${FOUND}`,
      'bifalls.',
    );
    expect(read).toMatchObject({
      paragraph: '1',
      title: 'Taxa för sotning',
      diarienummer: 'RS 2026/1',
      outcome: 'approved',
      method: 'no_vote',
    });
  });

  it('takes no case number from running text', () => {
    const read = parse('RF § 1 Partistöd 2027', 'Sammanfattning', 'Se RS 2024/5.').items[0]!;
    expect(read.diarienummer).toBeUndefined();
  });

  it('reads a proposal adopted against a motion to reject it', () => {
    const read = item(
      'Partistöd 2027',
      [
        '· Ansvaret för skolskjuts övergår från en nämnd till en annan från och med den 1 januari 2027.',
      ],
      'Ärendets behandling under mötet',
      'Testa Testsson (S) tillstyrker regionstyrelsens förslag.',
      'Prova Provsson (SD) yrkar att ärenden avslås.',
      'Ordförande ställer proposition på regionstyrelsens förslag och Prova Provsson yrkande om',
      'avslag och finner att regionstyrelsens förslag vinner bifall.',
    );
    expect(read.outcome).toBe('approved');
  });

  it('reads party support paid out as the board proposed', () => {
    const read = item(
      'Partistöd 2027',
      [
        '· I början av januari 2027 ska partistöd betalas ut till partierna med mandat i',
        'regionfullmäktige enligt följande: - Till Centerpartiet, 1 000 kronor.',
        '· Utgifterna för partistöd enligt ovan ska belasta konto 1234.',
      ],
      'Ärendets behandling under mötet',
      `${FOUND} bifalls.`,
    );
    expect(read.outcome).toBe('approved');
  });

  it('does not read a yes with an exception as approved', () => {
    const read = item(
      'Taxor',
      ['· Taxorna, med undantag för ett bad, antas att gälla från och med 1 januari 2027.'],
      'Ärendets behandling under mötet',
      `${FOUND} bifalls.`,
    );
    expect(read.outcome).toBe('not_stated');
  });

  it('gives the parties of the reservations, not their members', () => {
    const read = item(
      'Partistöd 2027',
      ['· Partistöd 2027 godkänns.'],
      'Reservation',
      'Testa Testsson (MP) och Prova Provsson (MP) reserverar sig till förmån för eget yrkande.',
      'Följande ledamöter reserverar sig mot regionfullmäktiges beslut om driftbudget till förmån',
      'för eget yrkande: Mock Mocksson (C) och Fejk Fejksson (KD).',
      'Lova Lovsson (L) anmäler reservation med följande motivering: Vi anser något annat.',
    );
    expect(read.reservations).toEqual(['C', 'KD', 'L', 'MP']);
    expect(JSON.stringify(read)).not.toMatch(/Testa|Testsson|Prova|Mock|Fejk|Lova/);
  });

  it('adds the reservations of a correction to those of the minutes', () => {
    const minutes = parse(
      'RF § 1 Val av regionråd',
      'Reservation',
      'Kristdemokratiska gruppen, genom Testa Testsson (KD), reserverar sig mot beslutet till förmån',
      'för eget yrkande, med följande reservationstext: Insynen blir sämre.',
    );
    const correction = parse(
      'RF § 1 Val av regionråd',
      'Rättelse',
      'Följande ledamöter från Miljöpartiet reserverade sig mot beslutet i § 1. De läggs härmed till:',
      '· Prova Provsson (MP), registrerad kl. 11.13.52',
    );
    const merged = mergeMinutes([
      { id: 'a', result: minutes },
      { id: 'b', result: correction },
    ]);
    expect(merged.items[0]!.reservations).toEqual(['KD', 'MP']);
  });

  it('drops a party that a revised document removed', () => {
    const reserved = (party: string) =>
      `${party} gruppen, genom Testa Testsson (${party}), reserverar sig mot beslutet till förmån för eget yrkande, med följande reservationstext: Nej.`;
    const original = parse('RF § 1 Val av regionråd', 'Reservation', reserved('KD'), reserved('L'));
    const revised = parse(
      'RF § 1 Val av regionråd',
      'Regionfullmäktiges beslut',
      '· Testtaxan fastställs.',
      'Ärendets behandling under mötet',
      `${FOUND}`,
      'bifalls.',
      'Reservation',
      reserved('KD'),
    );
    expect(original.items[0]!.reservations).toEqual(['KD', 'L']);
    const merged = mergeMinutes([
      { id: 'a', result: original },
      { id: 'b', result: revised },
    ]);
    expect(merged.items[0]).toMatchObject({ outcome: 'approved', reservations: ['KD'] });
  });

  it('keeps the decision of the minutes when a correction names more parties', () => {
    const minutes = parse(
      'RF § 1 Taxa för sotning',
      'Regionfullmäktiges beslut',
      '· Taxan fastställs.',
      'Ärendets behandling under mötet',
      `${FOUND}`,
      'bifalls.',
    );
    const correction = parse(
      'RF § 1 Taxa för sotning',
      'Rättelse',
      'Följande ledamöter från Kristdemokraterna, Liberalerna och Miljöpartiet reserverade sig mot beslutet i § 1. De läggs härmed till:',
      '· Prova Provsson, registrerad kl. 11.13.52',
    );
    for (const parts of [
      [minutes, correction],
      [correction, minutes],
    ]) {
      const merged = mergeMinutes(
        parts.map((result, i) => ({ id: String(i), result: structuredClone(result) })),
      );
      expect(merged.items[0]).toMatchObject({
        outcome: 'approved',
        method: 'no_vote',
        reservations: ['KD', 'L', 'MP'],
      });
    }
  });

  it('reads the votes of the appendices, each paired by its figures', () => {
    const figures = (yes: number, no: number) =>
      `Omröstningen ger ${yes} ja-röster och ${no} nej-röster.`;
    const result = parse(
      'RF § 1 Mål och budget',
      'Ärendets behandling under mötet',
      'Som propositionsordning i omröstningen gäller ja-röst för att ärendet ska avgöras idag och',
      'nej-röst för att återremittera ärendet. Omröstning ger 2-ja röster och 1 nej-röster.',
      'Av bilaga framgår hur var och en har röstat.',
      'Som propositionsordning i omröstningen gäller ja-röst för att bifalla förslaget och',
      'nej-röst för att bifalla motionen.',
      figures(1, 1),
      '1 ledamöter avstår att rösta.',
      'Bilaga § 1:1 Votering. Mål och budget',
      'Resultat',
      'Ja: 2',
      'Nej: 1',
      '1 Testa Testsson (S) Ja',
      '2 Prova Provsson (O) Ja',
      '3 Mock Mocksson (M) Nej',
      'Bilaga § 1:2 Votering. Mål och budget',
      'Resultat  Röst',
      'Ja 1',
      'Nej 1',
      'Avstår 1',
      'Frånvarande 2',
      '1 Testa Testsson (S) Ja',
      '2 Prova Provsson (--) Avstår',
      '3 Mock Mocksson (M) Nej',
    );
    expect(result.items[0]!.votes).toEqual([
      {
        detail: 'per_party',
        meaning: { yes: 'att ärendet ska avgöras idag', no: 'att återremittera ärendet' },
        totals: [2, 1, null, null],
        parties: { S: [1, 0, null, null], M: [0, 1, null, null] },
        other: [1, 0, null, null],
      },
      {
        detail: 'per_party',
        meaning: { yes: 'att bifalla förslaget', no: 'att bifalla motionen' },
        totals: [1, 1, 1, null],
        parties: { S: [1, 0, 0, null], M: [0, 1, 0, null] },
        other: [0, 0, 1, null],
      },
    ]);
  });
});
