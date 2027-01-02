/** The reproductions from the code review of PR #709, with invented names. */
import { describe, expect, it } from 'vitest';
import type { LocalItem } from '../../schema.ts';
import { itemOutcome, itemReservations } from './classify.ts';
import { namesIn, safeMeaning, safeTitle } from './names.ts';
import { parseMinutes } from './parse.ts';
import { minutesProfile } from './profile.ts';
import { sections } from './text.ts';

const profile = minutesProfile('region/test');

const parse = (text: string, place = 'region/test', layout?: string) =>
  parseMinutes(
    { pages: [text], ...(layout ? { layoutPages: [layout] } : {}) },
    minutesProfile(place),
  );

const codes = (result: ReturnType<typeof parse>) => result.warnings.map((w) => w.code);

describe('names in titles', () => {
  const known = namesIn('Lena Karlsson (S) yrkar bifall.');
  const cases: [string, LocalItem['kind']][] = [
    ['Interpellation från Anna Testsson (V) om vården till regionrådet Karlsson', 'interpellation'],
    ['Interpellation från Anna Testsson (V) om vården till regionrådet Bo Berg', 'interpellation'],
    ['Svar på interpellation från Bo Berg om vården', 'interpellation'],
    ['Motion om bänkar av Bo Berg', 'motion_answer'],
    ['Fyllnadsval efter Bo K Berg', 'election'],
    ['Fyllnadsval efter Bo af Berg', 'election'],
    ['Fyllnadsval efter Berg', 'election'],
    ['Skrivelse från Bo K Berg om x', 'decision'],
    ['Begäran om ersättning från Bo Berg', 'decision'],
    ['Avtackning av Bo Berg', 'procedural'],
    ['Avtackning av Berg', 'decision'],
    ['Utnämning av Bo Berg till hedersmedborgare', 'decision'],
    ['Bo Berg avtackas', 'decision'],
    ['Berg avtackas', 'decision'],
    ['Gåva till el-Hajs minnesfond', 'decision'],
    ['Motion: Bo vill ha bänkar', 'motion_answer'],
    ['AVTACKNING AV BO BERG', 'procedural'],
  ];
  it.each(cases)('leaves no name in %s', (raw, kind) => {
    for (const names of [known, namesIn('')]) {
      expect(safeTitle(raw, kind, names, profile).title).not.toMatch(
        /Bo\b|Berg|BERG|Karlsson|Testsson|Hajs/,
      );
    }
  });

  it('keeps a title with no unexplained capital, and the part before one', () => {
    const title = (raw: string) => safeTitle(raw, 'decision', namesIn(''), profile).title;
    expect(title('Fastställande av skattesats för 2027')).toBe(
      'Fastställande av skattesats för 2027',
    );
    expect(title('Avtackning av Bo Berg')).toBe('Avtackning av …');
  });

  it('warns when a title was shortened', () => {
    expect(codes(parse('§ 1 Avtackning av Bo Berg'))).toContain('title_shortened');
  });

  it('drops a meaning with a capital inside a word', () => {
    expect(safeMeaning('bifalla el-Hajs yrkande', profile)).toBeNull();
  });
});

describe('votes', () => {
  const columns = (rows: string[], header = ['Ja', 'Nej', 'Avstår']) =>
    [
      'Voteringslista: §1',
      ' Ledamot'.padEnd(40) + header.map((h) => h.padEnd(16)).join(''),
      ...rows,
    ].join('\n');
  const row = (name: string, column?: number) =>
    column === undefined ? ` ${name}` : ` ${name}`.padEnd(40 + 16 * column) + 'X';
  const halland = (text: string, layout: string) => parse(text, 'region/halland', layout);
  const item = '§ 1 Budget\nBeslut\nBudgeten fastställs.';
  const omrostning = (yes: number, no: number) =>
    `${item}\nOmröstning\nVid omröstning lämnas ${yes} JA-röster och ${no} NEJ-röster.`;

  it('does not give one member the X of the next', () => {
    const result = halland(
      omrostning(1, 1),
      columns([row('A (S)'), row('B (M)', 0), row('C (V)', 1), ' Resultat 1 1 0']),
    );
    expect(result.items[0]!.votes).toEqual([
      expect.objectContaining({ parties: { M: [1, 0, 0, null], V: [0, 1, 0, null] } }),
    ]);
  });

  it('keeps totals only when an X cannot be tied to a member', () => {
    const result = halland(
      omrostning(1, 1),
      columns([
        row('A (S)'),
        row('Mycket Långt', 0),
        row('Namn (M)'),
        row('C (V)', 1),
        ' Resultat 1 1 0',
      ]),
    );
    expect(result.items[0]!.votes[0]!.detail).toBe('totals');
    expect(codes(result)).toContain('vote_rows_unclear');
  });

  it('stores an absent column as absent, not abstain', () => {
    const result = halland(
      item,
      columns([row('A (S)', 0), row('B (M)', 2), ' Resultat 1 0 1'], ['Ja', 'Nej', 'Frånv']),
    );
    expect(result.items[0]!.votes[0]!.totals).toEqual([1, 0, null, 1]);
  });

  it('reads on after running text that mentions a list', () => {
    const result = parse(`§ 1 Budget
Beslutsgång
Omröstningen utfaller med 30 ja-röster mot 20 nej-röster.
Voteringslista 1, bilaga 1 § 1.
Omröstningen utfaller med 41 ja-röster mot 19 nej-röster.`);
    expect(result.items[0]!.votes.map((v) => v.totals.slice(0, 2))).toEqual([
      [30, 20],
      [41, 19],
    ]);
  });

  it("does not take another body's vote for the council's", () => {
    const result = parse(`§ 1 Budget
Ärendet
Kommunstyrelsen beslutade efter votering med 7 ja-röster mot 6 nej-röster.
Beslutsgång
Kommunstyrelsen beslutade efter votering med 7 ja-röster mot 6 nej-röster.
Beslut
Budgeten fastställs.`);
    expect(result.items[0]).toMatchObject({ votes: [], method: 'not_stated' });
  });

  it('counts figures restated under another heading once', () => {
    const result = parse(`§ 1 Budget
Omröstning
Omröstningen utfaller med 3 ja-röster mot 2 nej-röster.
Beslutsgång
Omröstningen utfaller med 3 ja-röster mot 2 nej-röster.
Beslut
Budgeten fastställs.`);
    expect(result.items[0]!.votes).toHaveLength(1);
    expect(codes(result)).toContain('vote_figures_repeated');
  });

  it('ties a wording only to the figures directly after it', () => {
    const result = parse(`§ 1 Budget
Beslutsgång
De ledamöter som vill avslå återremiss röstar ja, de ledamöter som vill bifalla återremiss
röstar nej. Det blev trettio mot tjugo.
De ledamöter som vill bifalla budgeten röstar ja, de ledamöter som vill avslå budgeten röstar
nej. Omröstningen utfaller med 41 ja-röster mot 19 nej-röster.`);
    expect(result.items[0]!.votes).toEqual([
      {
        detail: 'totals',
        meaning: { yes: 'bifalla budgeten', no: 'avslå budgeten' },
        totals: [41, 19, null, null],
      },
    ]);
  });

  it('takes a won minority referral from the decision', () => {
    const result = parse(`§ 1 Budget
Omröstning
Omröstningen utfaller med 36 ja-röster mot 45 nej-röster.
Beslut
Ärendet återremitteras till kommunstyrelsen.`);
    expect(result.items[0]).toMatchObject({ outcome: 'referred', method: 'vote' });
  });
});

describe('outcomes', () => {
  const outcome = (text: string, kind?: LocalItem['kind']) =>
    itemOutcome(sections(['Beslut', text]), kind);

  it.each([
    'Fullmäktige beviljar inte ansvarsfrihet.',
    'Fullmäktige beslutar att inte bifalla motionen.',
    'Första att-satsen avslås. Andra att-satsen anses besvarad.',
    'Fullmäktige avslår yrkandet om återremiss.',
  ])('has no single outcome: %s', (text) => {
    expect(outcome(text)).toBe('not_stated');
  });

  it("does not know what adopting someone's proposal does to a motion", () => {
    const text = 'Fullmäktige bifaller kommunstyrelsens förslag.';
    expect(outcome(text, 'motion_answer')).toBe('not_stated');
    expect(outcome('Fullmäktige bifaller motionen.', 'motion_answer')).toBe('approved');
  });
});

describe('reservations', () => {
  it.each([
    '(V) reserverar sig till förmån för förslag från (S).',
    '(M) anmäler reservation och (L) anmäler ett särskilt yttrande.',
    '(M) reserverar sig mot beslutet att bifalla yrkandet från (C).',
    '(L) anmäler ett särskilt yttrande och (M) reserverar sig.',
  ])('gives no party for an unknown sentence: %s', (text) => {
    expect(itemReservations(sections(['Reservationer', text]), profile)).toEqual({
      parties: [],
      unclear: true,
    });
  });
});

describe('appendices after the last item', () => {
  const body = `§ 1 Ett
Beslut
Förslaget godkänns.
§ 2 Två
Beslut
Motionen avslås.
§ 3 Tre
Beslut
Förslaget godkänns.
`;

  it('does not put an appended reservation on the last item', () => {
    const result = parse(`${body}Reservation
Moderaterna reserverar sig mot beslutet i § 1.`);
    expect(result.items.map((i) => i.reservations)).toEqual([[], [], []]);
    expect(codes(result)).toContain('appendix_not_read');
  });

  it('keeps the items when an appendix repeats their numbers', () => {
    const result = parse(`${body}Bilaga 1
§ 2 Två
Reservationer
Moderaterna reserverar sig.
§ 3 Tre
Reservationer
Liberalerna reserverar sig.`);
    expect(result.items.map((i) => i.outcome)).toEqual(['approved', 'rejected', 'approved']);
    expect(result.items.map((i) => i.reservations)).toEqual([[], [], []]);
  });
});

describe('second review', () => {
  const reserved = (...text: string[]) =>
    itemReservations(sections(['Reservationer', ...text]), profile);

  it.each([
    '(V) reserverar sig till förmån för eget yrkande och (M) reserverar sig till förmån för eget yrkande.',
    '(V) reserverar sig till förmån för eget yrkande, (M) reserverar sig till förmån för eget yrkande.',
    '(V) reserverar sig till förmån för eget yrkande. (M) reserverar sig till förmån för eget yrkande.',
    '(V) reserverar sig till förmån för eget yrkande\n(M) reserverar sig till förmån för eget yrkande',
    '(M) reserverar sig till förmån för eget yrkande och (KD) till förmån för sitt yrkande.',
    '(M) reserverar sig mot beslutet med hänvisning till (C):s yrkande.',
    '(M) reserverar sig mot beslutet till stöd för (C).',
    '(M) reserverar sig och instämmer i yrkandet som (C) lagt.',
    '(M) reserverar sig inte mot beslutet.',
    'Varken (M) eller (C) reserverar sig.',
    'Samtliga ledamöter för Moderaterna reserverar sig inte mot beslutet till förmån för det egna förslaget.',
    'Mot beslutet reserverar sig Nils Testsson (M) men inte Vera Testsson (C).',
    'Ledamöter från Moderaterna reserverar sig enligt bilaga och Centerpartiet avstår.',
  ])('gives no party and says so: %s', (text) => {
    expect(reserved(text)).toEqual({ parties: [], unclear: true });
  });

  it('reads the known shape', () => {
    expect(
      reserved('Mot beslutet reserverar sig Nils Testsson (M) och Vera Testsson (C).'),
    ).toEqual({ parties: ['C', 'M'], unclear: false });
  });

  const body = '§ 1 Ett\nBeslut\nFörslaget godkänns.\n§ 2 Två\nBeslut\nFörslaget godkänns.\n';
  it.each(['Reservation från Moderaterna', 'Reservation ärende 1', 'Bilaga 2 Reservation budget'])(
    'ends the last item at "%s"',
    (heading) => {
      const result = parse(
        `${body}${heading}\nReservationer\nSamtliga ledamöter för Moderaterna reserverar sig mot beslutet till förmån för det egna förslaget.`,
      );
      expect(result.items[1]!.reservations).toEqual([]);
      expect(codes(result)).toContain('appendix_not_read');
    },
  );

  it.each([
    'Kommunstyrelsen har med 7 ja-röster mot 6 nej-röster föreslagit bifall.',
    'I kommunstyrelsen var det 7 ja-röster mot 6 nej-röster.',
    'Omröstningen i kommunstyrelsen utfaller med 7 ja-röster mot 6 nej-röster.',
    'Omröstningen utfaller med 7 ja-röster mot 6 nej-röster i kommunstyrelsen.',
    'Omröstningen utfaller med 41 röster mot 19.',
    'Omröstningen utfaller med 41 ja-röster mot 19 nej-röster efter lottning.',
  ])('reads no figures from: %s', (sentence) => {
    const result = parse(`§ 1 Budget\nBeslutsgång\n${sentence}`);
    expect(result.items[0]).toMatchObject({ votes: [], method: 'not_stated' });
    expect(codes(result)).toContain('vote_figures_not_read');
  });

  const wording = (a: string) =>
    `De ledamöter som vill ${a} röstar ja, de ledamöter som vill avslå detsamma röstar nej.`;
  const figures = (yes: number) => `Omröstningen utfaller med ${yes} ja-röster mot 19 nej-röster.`;

  it.each([
    [wording('avslå återremiss'), 'Det blev trettio mot tjugo.', figures(41)],
    [wording('avslå återremiss'), 'Omröstning begärs.', figures(41)],
    [figures(30), wording('bifalla budgeten'), figures(41), wording('bifalla taxan')],
    [wording('avslå återremiss'), figures(30), figures(41)],
  ])('ties no wording to figures it does not clearly belong to', (...said) => {
    const result = parse(`§ 1 Budget\nBeslutsgång\n${said.join('\n')}`);
    for (const vote of result.items[0]!.votes) {
      expect(vote.meaning).toEqual({ yes: null, no: null });
    }
  });

  it.each([
    'Votering begärs. Fullmäktige beslutar med 41 röster mot 19.',
    'Omröstning begärs. Utfallet är 19 nej-röster och 41 ja-röster.',
    'Votering begärs.',
  ])('is not no_vote after: %s', (after) => {
    const result = parse(
      `§ 1 Budget\nBeslutsgång\nOrdföranden finner att kommunfullmäktige beslutar enligt kommunstyrelsens förslag. ${after}`,
    );
    expect(result.items[0]).toMatchObject({ method: 'not_stated', votes: [] });
    expect(codes(result)).toContain('vote_figures_not_read');
  });

  it.each([
    ['Arvode utgår enligt reglementet.'],
    ['Taxan utgår från självkostnad.'],
    ['Fullmäktige bifaller kommunstyrelsens utlåtande över motionen.', 'motion_answer'],
    ['Fullmäktige bifaller kommunstyrelsens hemställan om motion av Bo Testsson.', 'motion_answer'],
    ['Motionens första att-sats bifalls.', 'motion_answer'],
    ['Fullmäktige bifaller motionen delvis.', 'motion_answer'],
    ['Återremissyrkandet avslås.'],
    ['Tilläggsyrkandet från (V) avslås.'],
    ['Fullmäktige upphäver beslutet att anta planen.'],
    ['Fullmäktige skjuter upp beslutet att anta planen.'],
    ['Fullmäktige nekar att godkänna planen.'],
  ] as [string, LocalItem['kind']?][])('is not read: %s', (text, kind) => {
    expect(itemOutcome(sections(['Beslut', text]), kind)).toBe('not_stated');
  });

  /** A known sentence, and the same with something changed or added. */
  it.each([
    [
      'approved',
      'Regionfullmäktige godkänner planen.',
      'Regionfullmäktige godkänner planen delvis.',
    ],
    ['approved', 'Regionfullmäktige godkänner planen.', 'Regionfullmäktige godkänner inte planen.'],
    ['approved', 'Regionfullmäktige godkänner planen.', 'Regionfullmäktige vill godkänna planen.'],
    ['approved', 'Planen godkänns.', 'Planen godkänns när revisorerna yttrat sig.'],
    ['approved', 'Planen godkänns.', 'Förslaget att avslå planen godkänns.'],
    ['approved', 'Planen godkänns.', 'Planen godkänns. Ärendet ska prövas igen.'],
    ['rejected', 'Motionen avslås.', 'Motionen avslås i den del den avser skolan.'],
    ['rejected', 'Motionen avslås.', 'Förslaget att motionen avslås faller.'],
    ['answered', 'Motionen anses besvarad.', 'Motionen anses inte besvarad.'],
    ['tabled', 'Kommunfullmäktige bordlägger ärendet.', 'Kommunfullmäktige bordlägger ärendet ej.'],
    ['lapsed', 'Kommunfullmäktige avskriver motionen.', 'Kommunfullmäktige avskriver fordran.'],
  ])('%s only as written: "%s", not "%s"', (outcome, known, variant) => {
    expect(itemOutcome(sections(['Beslut', known]))).toBe(outcome);
    expect(itemOutcome(sections(['Beslut', variant]))).toBe('not_stated');
  });

  it.each([
    'Fyllnadsval efter Grönning',
    'Avsägelse från Browning',
    'Begäran från Grönning om ersättning',
    'Avtackning av Strandholmen',
    'Återrapport - Grönning',
    'Grönning avtackas',
  ])('keeps no surname with a noun-like ending: %s', (raw) => {
    for (const kind of ['election', 'decision', 'procedural'] as const) {
      expect(safeTitle(raw, kind, namesIn(''), profile).title).not.toMatch(
        /Grönning|Browning|Strandholmen/,
      );
    }
  });
});

describe('paraphrased or extended sentences fall to the safe output', () => {
  const malmoFigures = 'Omröstningen utfaller med 41 ja-röster mot 19 nej-röster.';

  it.each([
    'Omröstningen slutar med 41 ja-röster mot 19 nej-röster.',
    'Omröstningen utfaller med 41 ja-röster mot 19 nej-röster och en nedlagd.',
    'Preliminärt: Omröstningen utfaller med 41 ja-röster mot 19 nej-röster.',
    'Omröstningen utfaller med 19 nej-röster mot 41 ja-röster.',
  ])('reads no vote from "%s"', (sentence) => {
    const result = parse(`§ 1 Budget\nBeslutsgång\n${sentence}`);
    expect(result.items[0]).toMatchObject({ votes: [], method: 'not_stated' });
    expect(codes(result)).toContain('vote_figures_not_read');
  });

  it.each([
    'Den som vill bifalla budgeten röstar ja och övriga röstar nej.',
    'De ledamöter som vill bifalla budgeten röstar ja, de ledamöter som vill avslå den röstar nej eller avstår.',
    'Ja betyder bifall och den som säger annat röstar nej.',
  ])('takes no meaning from "%s"', (sentence) => {
    const result = parse(`§ 1 Budget\nBeslutsgång\n${sentence}\n${malmoFigures}`);
    for (const vote of result.items[0]!.votes) {
      expect(vote.meaning).toEqual({ yes: null, no: null });
    }
  });

  const acclaimed =
    'Ordföranden ställer förslagen mot varandra och finner att kommunfullmäktige beslutar enligt kommunstyrelsens förslag.';
  const method = (text: string) => parse(`§ 1 Budget\nBeslutsgång\n${text}`).items[0]!.method;

  it('says no_vote only for the sentence as written', () => {
    expect(method(acclaimed)).toBe('no_vote');
    expect(method(acclaimed.replace(/\.$/, ' efter försöksomgång.'))).toBe('not_stated');
    expect(method(acclaimed.replace('finner', 'tror'))).toBe('not_stated');
    expect(method(`${acclaimed} Något annat händer sedan.`)).toBe('not_stated');
  });

  const reservation =
    'Samtliga ledamöter för Moderaterna reserverar sig mot beslutet till förmån för det egna förslaget.';

  it.each([
    reservation.replace('Samtliga', 'Nästan samtliga'),
    reservation.replace('.', ', liksom Centerpartiet.'),
    reservation.replace('reserverar sig', 'överväger att reservera sig'),
    `${reservation} Även Centerpartiet gör det.`,
  ])('gives no party for "%s"', (text) => {
    expect(itemReservations(sections(['Reservationer', text]), profile)).toEqual({
      parties: [],
      unclear: true,
    });
  });
});

describe('third review', () => {
  const answer = (decision: string, title = 'Motion om busskort') =>
    parse(`§ 1 ${title}\nBeslut\n${decision}`).items[0]!;

  it.each([
    'Regionfullmäktige bifaller motion om busskort i den del som avser punkt 1.',
    'Regionfullmäktige bifaller motion om busskort vad gäller äldre och lämnar den i övrigt utan åtgärd.',
    'Regionfullmäktige bifaller motion om busskort med undantag för punkt 2.',
    'Regionfullmäktige bifaller motion om busskort, punkt 1.',
    'Regionfullmäktige avslår motion om busskort i den del som avser punkt 2.',
  ])('is not read when the subject says more than the title: %s', (decision) => {
    expect(answer(decision).outcome).toBe('not_stated');
  });

  it.each([
    'Kommunfullmäktige godkänner förslaget med undantag för punkt 3.',
    'Kommunfullmäktige antar taxan med undantag av avsnitt 4.',
    'Kommunfullmäktige fastställer planen, undantaget punkt 3.',
    'Kommunfullmäktige antar taxan exklusive bilaga 2.',
    'Kommunfullmäktige godkänner förslaget bortsett från punkt 3.',
    'Kommunfullmäktige godkänner förslaget i den del som avser punkt 1.',
    'Taxan antas med undantag för punkt 3.',
    'Kommunfullmäktige antar taxan såvitt avser punkt 1.',
    'Kommunfullmäktige antar taxan vad avser punkt 1.',
    'Kommunfullmäktige antar taxan exkl bilaga 2.',
    'Kommunfullmäktige antar taxan exkl. bilaga 2.',
    'Kommunfullmäktige antar taxan så när som på punkt 3.',
    'Kommunfullmäktige antar taxan till vissa delar.',
  ])('does not read a partial approval as approved: %s', (decision) => {
    expect(itemOutcome(sections(['Beslut', decision]))).toBe('not_stated');
  });

  it.each([
    'Kommunfullmäktige godkänner investeringen om 10 mkr exklusive moms.',
    'Kommunfullmäktige godkänner en investeringsram på 10 miljoner kronor exkl. moms.',
    'Kommunfullmäktige godkänner en ram på 10 miljoner kronor exkl moms.',
  ])('still reads an approved amount: %s', (decision) => {
    expect(itemOutcome(sections(['Beslut', decision]))).toBe('approved');
  });

  it('still reads an approved exemption', () => {
    const text = 'Kommunfullmäktige godkänner undantag från taxan.';
    expect(itemOutcome(sections(['Beslut', text]))).toBe('approved');
  });

  it('reads the motion when the subject is the title', () => {
    expect(answer('Regionfullmäktige bifaller motion om busskort.').outcome).toBe('approved');
    expect(answer('Regionfullmäktige avslår motion av Bo Testsson (S) om busskort.').outcome).toBe(
      'rejected',
    );
  });

  it.each([
    'Kommunfullmäktige godkänner att ärendet utgår.',
    'Kommunfullmäktige godkänner att ärendet dras tillbaka.',
    'Kommunfullmäktige beslutar att godkänna att planen skjuts upp.',
  ])('is no approval: %s', (decision) => {
    expect(itemOutcome(sections(['Beslut', decision]))).toBe('not_stated');
  });

  it.each([
    'Besvarande av motion om busskort',
    'Svar på motion om busskort',
    'Yttrande över motion om busskort',
    'Busskort - svar på motion',
  ])('takes no approval from an adopted proposal under "%s"', (title) => {
    expect(answer('Regionfullmäktige antar regionstyrelsens förslag.', title).outcome).toBe(
      'not_stated',
    );
  });

  it('knows "Besvarande av motion" as a motion answer', () => {
    expect(answer('Motionen avslås.', 'Besvarande av motion om busskort').kind).toBe(
      'motion_answer',
    );
  });

  const reserved = (who: string) =>
    itemReservations(sections(['Reservationer', `Mot beslutet reserverar sig ${who}.`]), profile);

  it.each([
    'Nils Testsson (M) och Vera Testsson (VL)',
    'Nils Testsson (M) och Vera Testsson',
    'Nils Testsson (SBÄ)',
  ])('gives no party when one cannot be told: %s', (who) => {
    expect(reserved(who)).toEqual({ parties: [], unclear: true });
  });

  it('keeps the others beside a member without a party', () => {
    expect(reserved('Nils Testsson (M) och Vera Testsson (-)')).toEqual({
      parties: ['M'],
      unclear: false,
    });
  });
});
