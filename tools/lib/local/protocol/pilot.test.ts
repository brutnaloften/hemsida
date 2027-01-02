/** Sentences and layouts of the pilot's minutes, with invented names. */
import { describe, expect, it } from 'vitest';
import type { LocalItem } from '../../schema.ts';
import { itemKind, itemOutcome, itemReservations } from './classify.ts';
import { parseMinutes } from './parse.ts';
import { minutesProfile } from './profile.ts';
import { sections } from './text.ts';

const outcome = (text: string, kind: LocalItem['kind'] = 'decision', title = 'Borgensram') =>
  itemOutcome(sections(text.split('\n')), kind, title);

describe('noting', () => {
  it.each([
    'Informationen noteras.',
    'Kommunfullmäktige lägger rapporten till handlingarna.',
    'Länsstyrelsens protokoll läggs till handlingarna.',
    'Redovisningar av partistöd 2025 noteras inkomna.',
  ])('is other: %s', (text) => {
    expect(outcome(`Beslut\n${text}`)).toBe('other');
  });

  it('is not taken from a sentence that also turns something down', () => {
    expect(outcome('Beslut\nYrkandet avslås och rapporten läggs till handlingarna.')).toBe(
      'not_stated',
    );
  });
});

describe('a yes to the proposal of the board', () => {
  const decision = 'Beslut\nKommunfullmäktige utökar borgensramen med 5 mnkr.';
  const found = (what: string) => `${decision}\nBeslutsgång\nOrdföranden finner ${what}.`;
  const board = 'att kommunfullmäktige beslutat i enlighet med kommunstyrelsens förslag';

  it('is approved when the chair finds for the proposal', () => {
    expect(outcome(found(board))).toBe('approved');
    expect(
      outcome(
        found(
          'att kommunfullmäktige bifallit samtliga beslutspunkter i kommunstyrelsens förslag samt att kommunfullmäktige avslagit ändringsyrkandet',
        ),
      ),
    ).toBe('approved');
  });

  it('is approved when the decision is the proposal word for word', () => {
    const text = 'Skattesatsen fastställs.';
    expect(outcome(`Förslag till beslut\n${text}\nBeslut\n${text}`)).toBe('approved');
  });

  it.each([
    ['without a finding', decision],
    ['with another proposal', found('att kommunfullmäktige beslutar enligt Testssons yrkande')],
    ['with a no in it', found(board).replace('utökar', 'utökar inte')],
    ['for something struck', found(board).replace('utökar', 'godkänner att ärendet utgår för')],
  ])('is not read %s', (_, text) => {
    expect(outcome(text)).toBe('not_stated');
  });

  it('is approved after the board’s lead-in and for a sale the committee may then make', () => {
    expect(
      outcome(
        found(board).replace(
          'Beslut\n',
          'Beslut\nKommunstyrelsen föreslår kommunfullmäktige besluta\n1. ',
        ),
      ),
    ).toBe('approved');
    expect(
      outcome(
        found(board).replace(
          'Kommunfullmäktige utökar borgensramen med 5 mnkr.',
          'Försäljningen godkänns och exploateringsnämnden medges rätt att träffa överenskommelsen.',
        ),
      ),
    ).toBe('approved');
  });

  const chair = `Beslutsgång\nOrdföranden finner ${board}.`;
  const decided = (said: string, handling = chair, title = 'Borgensram') =>
    outcome(`Beslut\n${said}\n${handling}`, 'decision', title);
  const yes = 'Kommunfullmäktige utökar borgensramen med 5 mnkr.';

  it.each([
    'Begäran avvisas.',
    'Förslaget förkastas.',
    'Kommunfullmäktige säger nej till ansökan.',
    'Kommunfullmäktige avstyrker begäran.',
    'Nämnden vägras ansvarsfrihet.',
    'Ärendet dras tillbaka.',
    'Ärendet hänskjuts till nämnden.',
    'Ärendet remitteras till nämnden.',
    'Ärendet återsänds till nämnden för ny beredning.',
    'Beslutet uppskjuts till nästa möte.',
  ])('is no yes: %s', (said) => {
    expect(decided(said)).toBe('not_stated');
    expect(decided(`${yes} ${said}`)).toBe('not_stated');
  });

  it.each([
    'Omröstningen utfaller med 30 ja-röster mot 31 nej-röster. Kommunfullmäktige har därmed beslutat enligt Moderaternas förslag.',
    'Ordföranden finner att ändringsyrkandet från Moderaterna bifalls.',
    'Moderaternas yrkande vinner.',
  ])('is no yes when the handling also says "%s"', (more) => {
    expect(decided(yes, `${chair} ${more}`)).toBe('not_stated');
    expect(outcome(`Förslag till beslut\n${yes}\nBeslutsgång\n${more}\nBeslut\n${yes}`)).not.toBe(
      'approved',
    );
  });

  it('is no yes when the decision mentions a motion', () => {
    const said = 'Motionen är färdigbehandlad i och med svaret.';
    expect(decided(said, chair, 'Kortare arbetstid')).toBe('not_stated');
    expect(decided(`${yes} ${said}`, chair, 'Kortare arbetstid')).toBe('not_stated');
  });

  it('is no yes under the title of a proposal from the public', () => {
    for (const title of [
      'Invånarförslag om busskort',
      'Ungdomsförslag om busskort',
      'E-förslag om busskort',
    ]) {
      expect(decided(yes, chair, title)).toBe('not_stated');
      expect(decided('Kommunfullmäktige godkänner planen.', chair, title)).toBe('not_stated');
    }
  });

  it('does not let a referral carry a second decision', () => {
    expect(
      outcome(
        'Beslut\nKommunfullmäktige återremitterar ärendet för att nämnden ska räkna om och beviljar samtidigt 5 mnkr.',
      ),
    ).not.toBe('referred');
  });

  it.each([
    'Kommunfullmäktige beslutar att ansökan ska vara avslagen.',
    'Kommunfullmäktige beslutar att frågan ska vara vilande tills vidare.',
    'Kommunfullmäktige beslutar att taxan ska vara vilande.',
    'Kommunfullmäktige beslutar att taxan ska gälla från 2027 men inte för skolor.',
    'Kommunfullmäktige beslutar att stödet ska betalas ut till ingen.',
    'Kommunstyrelsen får i uppdrag att utreda frågan vidare.',
    'Kommunstyrelsen får i uppdrag att utreda frågan vidare och återkomma med ett nytt förslag.',
    'Kommunstyrelsen får i uppdrag att utreda frågan.',
    'Kommunfullmäktige uppdrar åt nämnden att se över taxan.',
    'Kommunfullmäktige godkänner förslaget om vidare utredning.',
    'Kommunstyrelsen får i uppdrag att göra en översyn av taxan.',
    'Kommunfullmäktige beslutar att uppdra åt nämnden att göra en översyn av taxan.',
    'Kommunstyrelsen får i uppdrag att göra en fördjupad utredning.',
    'Kommunstyrelsen får i uppdrag att återkomma med ett nytt förslag.',
    'Kommunstyrelsen får i uppdrag att genomföra en förstudie.',
    'Kommunstyrelsen får i uppdrag att kartlägga behovet.',
    'Kommunstyrelsen får i uppdrag att göra en kartläggning av behovet.',
    'Kommunstyrelsen får i uppdrag att fortsätta utredningen.',
    'Kommunstyrelsen får i uppdrag att arbeta vidare med förslaget.',
  ])('is not read from: %s', (said) => {
    expect(decided(said)).toBe('not_stated');
  });

  it('reads the known ways to say what something shall be', () => {
    for (const said of [
      'Kommunfullmäktige beslutar att antalet kommunalråd ska vara tre, med befattningar motsvarande heltid (40/40).',
      'Kommunfullmäktige beslutar att organisationen ska gälla till och med den 31 oktober 2030.',
      'Kommunfullmäktige beslutar att partistöd för 2027 ska betalas ut till partierna enligt följande: Exempelpartiet: 1 000 kronor',
    ]) {
      expect(decided(said)).toBe('approved');
    }
  });

  it('is still a yes to a delegation that lasts until the council changes it', () => {
    expect(
      decided(
        'Delegation enligt punkterna 1 och 2 ovan gäller tills vidare, dock längst till dess att kommunfullmäktige beslutar om att revidera eller upphäva Riktlinjer för omsorg.',
      ),
    ).toBe('approved');
  });

  it('is still a yes when an assignment to look into something is beside one', () => {
    expect(decided(`${yes} Kommunstyrelsen får i uppdrag att utreda frågan.`)).toBe('approved');
    expect(decided(`${yes} Kommunstyrelsen får i uppdrag att utreda frågan vidare.`)).toBe(
      'not_stated',
    );
  });

  it.each([
    'E-petition om busskort',
    'Petition om busskort',
    'Folkförslag om busskort',
    'Förslag från invånare om busskort',
    'Förslag från en medborgare om busskort',
  ])('is no yes under the title "%s"', (title) => {
    expect(decided('Kommunfullmäktige godkänner svaret på förslaget.', chair, title)).toBe(
      'not_stated',
    );
    expect(decided(yes, chair, title)).toBe('not_stated');
  });

  it.each([
    'för vidare beredning och anslår 5 mnkr',
    'för att nämnden ska räkna om och avsätter 5 mnkr',
    'för att komplettera underlaget samt uppdrar åt nämnden att bygga',
    'för vidare beredning och ger nämnden i uppdrag att bygga',
  ])('is no referral: återremitterar ärendet %s', (reason) => {
    expect(outcome(`Beslut\nKommunfullmäktige återremitterar ärendet ${reason}.`)).toBe(
      'not_stated',
    );
    expect(
      outcome(
        `Beslut\nÄrendet återremitteras med stöd av kommunallagens regler om minoritetsåterremiss och med motivering som anförs i reservationen ${reason}.`,
      ),
    ).toBe('not_stated');
  });

  it('is never read for a motion or a citizen’s proposal', () => {
    expect(outcome(found(board), 'motion_answer', 'Motion om busskort')).toBe('not_stated');
    expect(outcome(found(board), 'decision', 'Medborgarförslag om busskort')).toBe('not_stated');
  });
});

describe('motions worded otherwise than their title', () => {
  const title = 'Motion Alva Exempel (SD) om stärk resorna';
  const answer = (said: string) => outcome(`Beslut\n${said}`, 'motion_answer', title);

  it('is the motion of the same movers', () => {
    expect(
      answer('Kommunfullmäktige avslår motion av Alva Exempel (SD) om att stärka resorna.'),
    ).toBe('rejected');
    expect(
      answer(
        'Kommunfullmäktige anser motion av Alva Exempel (SD) om att stärka resorna besvarad med hänvisning till vad som redovisas i ärendet.',
      ),
    ).toBe('answered');
  });

  it.each([
    'Kommunfullmäktige avslår motion av Bertil Provberg (SD) om att stärka resorna.',
    'Kommunfullmäktige avslår motion av Alva Exempel (SD) om att stärka resorna i den del som avser skolan.',
    'Kommunfullmäktige avslår motion av Alva Exempel (SD) om andra att-satsen.',
    'Kommunfullmäktige avslår motion av Alva Exempel (SD) om att stärka resorna med undantag för skolbussarna.',
    'Kommunfullmäktige avslår motion av Alva Exempel (SD) om att stärka resorna såvitt avser skolbussarna.',
    'Kommunfullmäktige avslår motion av Alva Exempel (SD) om att stärka resorna, första stycket.',
    'Kommunfullmäktige avslår motion av Alva Exempel (SD) om bättre cykelbanor.',
  ])('is not read from "%s"', (said) => {
    expect(answer(said)).toBe('not_stated');
  });
});

describe('items that decide nothing', () => {
  const parse = (text: string) =>
    parseMinutes({ pages: [text] }, minutesProfile('region/vastmanland')).items[0]!;

  it('reads a motion that was only sent out for an opinion as filed', () => {
    const item = parse(
      '§ 1 Motion om intyg\nÄrendet i korthet\nMotion från Alva Exempel (V), inkommen 2026-08-14 om intyg. Fullmäktiges presidium har överlämnat motionen till vårdnämnden för yttrande.\nBeslut\nInformationen noteras.',
    );
    expect(item).toMatchObject({ kind: 'motions_filed', outcome: 'other' });
  });

  it('reads a motion several movers took back', () => {
    const item = parse(
      '§ 1 Motion om intyg\nÄrendet i korthet\nAnmäls att motionen från Alva Exempel, Bertil Provberg och Saga Testdotter, alla (SD), har dragits tillbaka.\nBeslut\nInformationen noteras.',
    );
    expect(item).toMatchObject({ kind: 'motion_answer', outcome: 'withdrawn' });
  });

  it('reads an item struck from the agenda as procedure', () => {
    const item = parse(
      '§ 1 Förlängning av planen\nSammanfattning\nÄrendet utgår från dagens sammanträde.',
    );
    expect(item.kind).toBe('procedural');
  });
});

describe('reservations as the pilot places write them', () => {
  const parties = (place: string, text: string) =>
    itemReservations(sections(['Reservationer', text]), minutesProfile(place));

  it('reads group reservations, also of a local party', () => {
    expect(
      parties(
        'kommun/malmo',
        'Mot kommunfullmäktiges beslut i ärendet anmäler Alva Exempel (ML) gruppreservation som samtliga ledamöter i Malmölistan ställer sig bakom.',
      ),
    ).toEqual({ parties: ['Mal'], unclear: false });
    expect(
      parties(
        'kommun/malmo',
        'Mot kommunfullmäktiges beslut anmäler (M), (C) och (L) gruppreservation till förmån för respektive förslag.',
      ),
    ).toEqual({ parties: ['C', 'L', 'M'], unclear: false });
    expect(
      parties(
        'kommun/malmo',
        'Efter avslutad behandling av budgetärendet anmäls gruppreservation, som samtliga ledamöter i respektive parti ställer sig bakom, mot kommunfullmäktiges beslut i hela ärendet enligt följande: - av Alva Exempel för M till förmån för eget budgetförslag (bilaga 1) - muntlig - av Bertil Provberg för SD till förmån för eget budgetförslag (bilaga 2) - skriftlig (bilaga 2 § 3)',
      ),
    ).toEqual({ parties: ['M', 'SD'], unclear: false });
  });

  it('says so when a party’s own text holds a reservation it cannot read', () => {
    const text =
      'Samtliga ledamöter för Moderaterna reserverar sig mot beslutet enligt följande. Centerpartiet reserverar sig mot beslutet.';
    expect(parties('kommun/stockholm', text)).toEqual({
      parties: ['M'],
      unclear: false,
      missed: true,
    });
  });

  it('passes over the grounds a party wrote, and still reads the next party', () => {
    const text = [
      'Samtliga ledamöter för Sverigedemokraterna reserverar sig mot beslutet enligt följande.',
      'Valet borde ha varit proportionellt.',
      'Samtliga ledamöter för Moderaterna reserverar sig mot beslutet och hänvisar till Moderaternas förslag till budget.',
    ].join(' ');
    expect(parties('kommun/stockholm', text)).toEqual({ parties: ['M', 'SD'], unclear: false });
  });
});

describe("Stockholm's numbered votes and appendix", () => {
  const appendix = (n: number, yes: string, no: string) =>
    [
      'Voteringsbilaga',
      `Antal Ja: 2 Antal Nej: 1 Antal Avstår: 0 Antal Frånvarande: 0 Antal Kvittade: 0`,
      `Tid: 16:36 Voteringsbeskrivning: Ärende 1 votering ${n}`,
      'Röstat JA',
      yes,
      'Röstat NEJ',
      no,
      'Röstat Avstår',
      'Frånvarande',
      'Kvittade',
    ].join('\n');
  const text = [
    '§ 1 Val av borgarråd',
    'Omröstning',
    'Omröstning 1, den som vill bifalla förslaget röstar ja. Den som vill bifalla Sverigedemokraternas yrkande 2 röstar nej.',
    'Omröstning 2, den som vill bifalla förslaget röstar ja. Den som vill bifalla Sverigedemokraternas yrkande 3 röstar nej.',
    'Omröstningsresultat Omröstning 1, med 2 ja-röster och 1 nej-röster beslutar kommunfullmäktige enligt förslaget, bilaga 2.',
    'Omröstning 2, med 2 ja-röster och 1 nej-röster beslutar kommunfullmäktige enligt förslaget, bilaga 3.',
    '§ 2 Avslutning',
    appendix(1, 'Alva Exempel (S), Bertil Provberg (S)', 'Saga Testdotter (SD)'),
    appendix(2, 'Alva Exempel (S), Saga Testdotter (SD)', 'Bertil Provberg (S)'),
  ].join('\n');

  it('ties each list to its agenda item and vote', () => {
    const result = parseMinutes({ pages: [text] }, minutesProfile('kommun/stockholm'));
    expect(result.items[0]!.votes).toEqual([
      {
        detail: 'per_party',
        meaning: {
          yes: 'bifalla förslaget',
          no: 'bifalla Sverigedemokraternas yrkande 2',
        },
        totals: [2, 1, 0, 0],
        parties: { S: [2, 0, 0, 0], SD: [0, 1, 0, 0] },
      },
      {
        detail: 'per_party',
        meaning: {
          yes: 'bifalla förslaget',
          no: 'bifalla Sverigedemokraternas yrkande 3',
        },
        totals: [2, 1, 0, 0],
        parties: { S: [1, 1, 0, 0], SD: [1, 0, 0, 0] },
      },
    ]);
  });
});

describe('appointments and replacements', () => {
  it.each([
    'Ny ersättare för ledamot i regionfullmäktige',
    'Ny ledamot och ersättare för ledamot i regionfullmäktige',
    'Beslut från Länsstyrelsen Skåne om nya ledamöter och ersättare i kommunfullmäktige 2026',
    'Protokoll Slutgiltig rösträkning och mandatfördelning',
  ])('are elections by title: %s', (title) => {
    expect(itemKind(title)).toBe('election');
  });

  it('are elections where the title names only the body and the decision holds the election', () => {
    const parts = sections([
      'Beslut',
      'Fullmäktige förrättar valen enligt valberedningens förslag.',
    ]);
    expect(itemKind('Regionstyrelse 2026-10-15 - 2030-10-14', parts)).toBe('election');
    expect(itemKind('Motion om val av utförare', parts)).toBe('motion_answer');
  });

  it.each([
    'Ändring av antalet ledamöter och ersättare i kulturnämnden',
    'Arvoden till nya förtroendevalda',
    'Organisation för kommunalråd och politiska sekreterare',
  ])('are not taken from a decision about the posts: %s', (title) => {
    const parts = sections(['Beslut', 'Kommunfullmäktige ändrar antalet ledamöter till 13.']);
    expect(itemKind(title, parts)).toBe('decision');
  });
});
