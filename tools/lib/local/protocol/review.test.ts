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
Det blev 3 ja-röster mot 2 nej-röster.
Beslut
Budgeten fastställs med 3 ja-röster mot 2 nej-röster.`);
    expect(result.items[0]!.votes).toHaveLength(1);
    expect(codes(result)).toContain('vote_figures_repeated');
  });

  it('gives no meaning when an earlier vote was not read, and says so', () => {
    const result = parse(`§ 1 Budget
Beslutsgång
De som vill avslå återremiss röstar ja, de som vill bifalla återremiss röstar nej. Det blev
trettio mot tjugo.
De som vill bifalla budgeten röstar ja, de som vill avslå budgeten röstar nej. Det blev 41
ja-röster mot 19 nej-röster.`);
    expect(result.items[0]!.votes).toEqual([
      { detail: 'totals', meaning: { yes: null, no: null }, totals: [41, 19, null, null] },
    ]);
    expect(codes(result)).toContain('vote_figures_not_read');
  });

  it('takes a won minority referral from the decision', () => {
    const result = parse(`§ 1 Budget
Omröstning
36 ja mot 45 nej för återremiss.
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
    expect(outcome(text)).toBe('other');
  });

  it("does not know what adopting someone's proposal does to a motion", () => {
    const text = 'Fullmäktige bifaller kommunstyrelsens förslag.';
    expect(outcome(text, 'motion_answer')).toBe('other');
    expect(outcome('Fullmäktige bifaller motionen.', 'motion_answer')).toBe('approved');
  });
});

describe('reservations', () => {
  const parties = (text: string) =>
    itemReservations(sections(['Reservationer', text]), profile).parties;

  it.each([
    ['(V) reserverar sig till förmån för förslag från (S).', ['V']],
    ['(M) anmäler reservation och (L) anmäler ett särskilt yttrande.', ['M']],
    ['(M) reserverar sig mot beslutet att bifalla yrkandet från (C).', ['M']],
    ['(L) anmäler ett särskilt yttrande och (M) reserverar sig.', []],
  ])('%s', (text, expected) => {
    expect(parties(text)).toEqual(expected);
  });
});

describe('appendices after the last item', () => {
  const body = `§ 1 Ett
Beslut
Förslaget godkänns.
§ 2 Två
Beslut
Förslaget avslås.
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
