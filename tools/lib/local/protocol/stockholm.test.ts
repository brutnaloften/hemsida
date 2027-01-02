/** The layout and shapes of Region Stockholm's minutes, with invented members. */
import { describe, expect, it } from 'vitest';
import { parseMinutes } from './parse.ts';
import { minutesProfile } from './profile.ts';

const profile = minutesProfile('region/stockholm');

/** A page with the running header and the page number of these minutes. */
const page = (...lines: string[]) =>
  [
    'Regionfullmäktige ',
    'RS 2026-0001 PROTOKOLL ',
    '2026-12-08–2026-12-09 ',
    'Ordförande Justerare Exp. datum Sign. ',
    ...lines,
    '3 (9)',
  ].join('\n');

const contents = (...entries: string[]) => page('Innehållsförteckning ', ...entries);

const item = (paragraph: string, title: string, ...body: string[]) => [
  `§ ${paragraph} `,
  title,
  'RS 2026-0002 ',
  'Inleds kl. 13:00 och avslutas kl. 13:01. ',
  ...body,
];

const decided = (...sentences: string[]) => [
  'Beslut ',
  'Regionfullmäktige beslutar följande. ',
  ...sentences,
];

const parse = (...pages: string[]) => parseMinutes({ pages }, profile);

const one = (title: string, ...body: string[]) =>
  parse(contents(`§ 1 ${title}`), page(...item('1', title, ...body))).items[0]!;

const sheet = (figures: string[], groups: string[]) => [
  'Skriv',
  'Ordförande: Testa Testsson (S)',
  'Starttid 2026-12-09 16:14:55',
  'Sluttid 2026-12-09 16:15:10',
  ...figures,
  ...groups,
  'Underbilaga A ',
];

const FIGURES = ['Ja 2', 'Nej 1', 'Avstår 1', 'Totalt 4'];
const GROUPS = [
  'Följande personer har röstat: Ja',
  'Prova Provs son (S), Mall Mallsson ',
  '(C),',
  'Följande personer har röstat: Nej',
  'Exempel Exempelsson (M),',
  'Följande personer har röstat: Avstår',
  'Test Testberg (SD),',
];

const voted = (...after: string[]) =>
  one(
    'Skattesats',
    'Beslutsgång ',
    'Votering begärs. Hur ledamöterna röstar framgår av voteringsbilaga 1. ',
    ...decided('Skattesatsen fastställs till 12,28 öre per skattekrona. '),
    'Reservation ',
    'Moderaternas ledamöter reserverar sig till förmån för eget förslag till beslut. ',
    'Skickas till ',
    'Skatteverket ',
    ...after,
  );

describe('Region Stockholm', () => {
  it('takes the paragraphs of the table of contents, and no others', () => {
    const result = parse(
      contents('§ 1 Första ärendet', '§ 5 ', 'Andra ärendet', '§ 6 Tredje ärendet'),
      page(
        ...item('1', 'Första ärendet', ...decided('Första planen godkänns. ')),
        'Skickas till ',
        'Akten ',
        // An extract of another body, appended to the item.
        '§ 40 Delegation',
        'Beslut ',
        'Planen godkänns. ',
        ...item('5', 'Andra ärendet', ...decided('Andra planen godkänns. ')),
      ),
    );
    expect(result.items.map((i) => [i.paragraph, i.outcome])).toEqual([
      ['1', 'approved'],
      ['5', 'approved'],
    ]);
    expect(result.warnings).toContainEqual({ paragraph: '6', code: 'missing_paragraph' });
  });

  it('reads nothing of minutes without a table of contents', () => {
    const result = parse(page(...item('1', 'Ärendet', ...decided('Planen godkänns. '))));
    expect(result.items).toEqual([]);
    expect(result.warnings).toContainEqual({ code: 'no_items' });
  });

  it('ends a title without a case number where the times begin', () => {
    const result = parse(
      contents('§ 1 Nya motioner'),
      page('§ 1 ', 'Nya motioner', 'Inleds kl. 16:42 och avslutas kl. 16:42. ', 'Inga motioner.'),
    );
    expect(result.items[0]).toMatchObject({ title: 'Nya motioner', kind: 'motions_filed' });
  });

  it('sums a vote sheet by party, and reads the reservation', () => {
    const result = voted(...sheet(FIGURES, GROUPS), ...sheet(FIGURES, GROUPS));
    expect(result).toMatchObject({
      outcome: 'approved',
      method: 'vote',
      reservations: ['M'],
    });
    expect(result.votes).toHaveLength(2);
    expect(result.votes[0]).toMatchObject({
      detail: 'per_party',
      totals: [2, 1, 1, null],
      parties: { S: [1, 0, 0, null], C: [1, 0, 0, null], M: [0, 1, 0, null] },
    });
  });

  it('keeps totals only where the names do not add up', () => {
    const short = voted(...sheet(FIGURES, GROUPS.slice(0, -2)));
    expect(short.votes).toEqual([
      { detail: 'totals', meaning: { yes: null, no: null }, totals: [2, 1, 1, null] },
    ]);
    const wrong = voted(...sheet(['Ja 2', 'Nej 1', 'Avstår 1', 'Totalt 9'], GROUPS));
    expect(wrong.votes[0]!.detail).toBe('totals');
  });

  it('does not count the attendance table after the last sheet', () => {
    const result = voted(
      ...sheet(FIGURES, GROUPS).slice(0, -1),
      'Namn Titel Inregistrering Utregistrering Ersätter Stolnr Närvarande',
      'Testa Testsson (S) Ledamot 09:16 17:18 1 J',
    );
    expect(result.votes[0]!.detail).toBe('per_party');
  });

  it('takes no sheet for an item that lists none', () => {
    const result = parse(
      contents('§ 1 Planen'),
      page(
        ...item('1', 'Planen', ...decided('Planen godkänns. '), 'Skickas till ', 'Akten '),
        ...sheet(FIGURES, GROUPS),
      ),
    );
    expect(result.items[0]!.votes).toEqual([]);
    expect(result.warnings).toContainEqual({ code: 'vote_list_without_item' });
  });

  it('reads nothing of an appendix after the recipients but its votes', () => {
    const result = one(
      'Planen',
      ...decided('Planen godkänns. '),
      'Skickas till ',
      'Akten ',
      'Beslut ',
      'Planen avslås. ',
      'Reservation ',
      'Moderaternas ledamöter reserverar sig till förmån för eget förslag till beslut. ',
    );
    expect(result).toMatchObject({ outcome: 'approved', reservations: [] });
  });

  it.each([
    'Den nya planen, bilaga 1, godkänns. ',
    'Styrelsen för Provförbundet beviljas ansvarsfrihet 2025. ',
    'Regionstyrelsen uppdras att införa bidraget. ',
    'Provnämnden avskaffas. ',
  ])('says yes to %s only where the sentence is known whole', (sentence) => {
    const outcome = one('Planen', ...decided(sentence)).outcome;
    // Only the commission these minutes name is a known "avskaffas".
    expect(outcome).toBe(sentence.startsWith('Provnämnden') ? 'not_stated' : 'approved');
  });

  it.each([
    'Den gamla planen upphävs och den nya godkänns. ',
    'Planen godkänns utom kapitel 3. ',
    'Regionstyrelsen uppdras att ta fram en plan och avslå resten. ',
    'Styrelsen för Provförbundet beviljas inte ansvarsfrihet 2025. ',
  ])('does not read %s', (sentence) => {
    expect(one('Planen', ...decided(sentence)).outcome).toBe('not_stated');
  });

  it('does not take a yes of its own for an answer to a motion', () => {
    const sentence = 'Regionstyrelsen uppdras att införa bidraget. ';
    expect(one('Motion om bidrag', ...decided(sentence)).outcome).toBe('not_stated');
  });

  it('keeps these shapes to Region Stockholm', () => {
    const lines = ['§ 1 Planen', 'Beslut', 'Regionstyrelsen uppdras att införa bidraget.'];
    const elsewhere = parseMinutes({ pages: [lines.join('\n')] }, minutesProfile('region/halland'));
    expect(elsewhere.items[0]!.outcome).toBe('not_stated');
  });

  it('calls releases and the nomination committee elections', () => {
    expect(one('Befrielse från uppdrag i regionfullmäktige').kind).toBe('election');
    expect(one('Valberedningens förslag').kind).toBe('election');
    expect(one('Bekräftande av fullmäktiges beslutsförhet').kind).toBe('procedural');
    expect(one('Bordlagd interpellation 2026:1 av Testa Testsson (C) om bänkar').title).toBe(
      'Bordlagd interpellation om bänkar',
    );
  });

  const counted = (yes: number, no: number, abstain: number, past = false) =>
    `Efter omröstning${past ? 'en' : ''} konstatera${past ? 'de andre vice' : 'r'} ordföranden att ` +
    `sammanräkningstablån visa${past ? 'de' : 'r'} ${yes} ja-röster och ${no} nej-röster, samt ` +
    `${past ? 'att ' : ''}${abstain} som avstår. `;
  const worded = (yes: string, no: string, past = false) => [
    `Den som ${past ? 'önskade' : 'önskar'} ${yes} ${past ? 'röstade' : 'röstar'} ja. `,
    `Den som ${past ? 'önskade' : 'önskar'} ${no} ${past ? 'röstade' : 'röstar'} nej. `,
  ];
  const how = (n: number, past = false) =>
    `Hur ledamöterna ${past ? 'röstade' : 'röstar'} framgår av voteringsbilaga ${n}. `;
  const meanings = (past: boolean) => {
    const counter = (a: string, b: string) =>
      `att ${a} förslag till beslut ${past ? 'skulle' : 'ska'} vara motförslag till ${b} förslag till beslut`;
    return [
      [counter('Vänsterpartiets', 'Moderaternas'), counter('Sverigedemokraternas', 'Moderaternas')],
      [counter('Moderaternas', 'regionstyrelsens'), counter('Vänsterpartiets', 'regionstyrelsens')],
      ['bifalla regionstyrelsens förslag till beslut', 'bifalla Moderaternas förslag till beslut'],
    ] as [string, string][];
  };

  it.each([false, true])('ties each wording to its own vote (past tense: %s)', (past) => {
    const figures = [
      [18, 15, 116],
      [36, 18, 95],
      [80, 36, 33],
    ] as const;
    const result = one(
      'Skattesats',
      'Beslutsgång ',
      'Votering begärs. ',
      ...meanings(past).flatMap(([yes, no], i) => [
        ...worded(yes, no, past),
        counted(figures[i]![0], figures[i]![1], figures[i]![2], past),
        how(i + 1, past),
      ]),
      ...decided('Skattesatsen fastställs till 12,28 öre per skattekrona. '),
    );
    expect(result.votes.map((v) => [v.totals.slice(0, 3), v.meaning])).toEqual(
      meanings(past).map(([yes, no], i) => [[...figures[i]!], { yes, no }]),
    );
  });

  it('says that a vote on an additional proposal was on that, not on the decision', () => {
    const result = one(
      'Förnyat genomförandebeslut',
      'Beslutsgång ',
      'Ordföranden frågar på förslag till beslut och konstaterar att regionfullmäktige beslutar att bifalla detta. ',
      ...worded(
        'avslå Moderaternas förslag till tilläggsbeslut',
        'bifalla Moderaternas förslag till tilläggsbeslut',
      ),
      counted(80, 36, 32),
      'Hur ledamöterna har röstat framgår av voteringsbilaga. ',
      ...decided('Planen godkänns, bilaga 1. '),
    );
    expect(result.votes).toHaveLength(1);
    expect(result.votes[0]!.meaning).toEqual({
      yes: 'avslå Moderaternas förslag till tilläggsbeslut',
      no: 'bifalla Moderaternas förslag till tilläggsbeslut',
    });
  });

  it.each([
    ['Bordlagd motion 2026:1 av Testa Testsson (C) om bänkar', 'motion_answer'],
    ['Bordlagd återremitterad Motion 2026:2 av Testa Testsson (C) om bänkar', 'motion_answer'],
    ['Återremitterad motion 2026:3 av Testa Testsson (C) om bänkar', 'motion_answer'],
    ['Bordlagd interpellation 2026:4 av Testa Testsson (C) om bänkar', 'interpellation'],
  ])('keeps the kind of %s, without the mover', (title, kind) => {
    const result = one(title);
    expect(result.kind).toBe(kind);
    expect(result.title).not.toContain('Testsson');
  });

  it.each([
    'Regionstyrelsen uppdras att ta fram en utredning om ett nytt sjukhus. ',
    'Regionstyrelsen uppdras att ta fram underlag och återkomma till fullmäktige. ',
    'Ingen av planerna godkänns. ',
  ])('gives no yes to %s', (sentence) => {
    expect(one('Nytt sjukhus', ...decided(sentence)).outcome).toBe('not_stated');
  });

  it('reads a yes beside an assignment to look into something', () => {
    const result = one(
      'Planen',
      ...decided(
        '1. Planen godkänns, bilaga 1. ',
        '2. Regionstyrelsen uppdras att ta fram en utredning om ett nytt sjukhus. ',
      ),
    );
    expect(result.outcome).toBe('approved');
  });
});
