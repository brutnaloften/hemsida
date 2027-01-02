/** The shapes of Örebro's minutes, with invented members. */
import { describe, expect, it } from 'vitest';
import { parseMinutes } from './parse.ts';
import { minutesProfile } from './profile.ts';

const parse = (...lines: string[]) =>
  parseMinutes({ pages: [lines.join('\n')] }, minutesProfile('kommun/orebro'));

const decided = (title: string, points: string[], ...rest: string[]) =>
  parse(
    `§ 1 ${title}`,
    'Ärendenummer: Ks 1/2026',
    'Ärendebeskrivning',
    'Något om ärendet.',
    'Beslut',
    'Kommunfullmäktige beslutar:',
    ...points,
    ...rest,
  ).items[0]!;

const motion = (points: string[], ...rest: string[]) =>
  decided('Svar på motion från Testa Testsson (C) om fler bänkar', points, ...rest);

const FOUND =
  'Ordförande Prova Provsson (S) finner att det finns två förslag till beslut, det vill säga ' +
  'Kommunstyrelsens förslag respektive Testa Testssons (C) yrkande. Ordföranden ställer ' +
  'förslagen mot varandra och finner att Kommunfullmäktige beslutar enligt Kommunstyrelsens förslag.';

describe('Örebro', () => {
  it('reads a dashed decision under its lead-in', () => {
    expect(motion(['- Ärendet bordläggs.']).outcome).toBe('tabled');
    expect(motion(['- Motionen avslås.']).outcome).toBe('rejected');
    expect(motion(['– Motionen är tillgodosedd.']).outcome).toBe('answered');
  });

  it('reads points on a motion, and gives other when they differ', () => {
    const item = motion([
      '1. Motionens första förslag avslås.',
      '2. Motionens andra förslag bifalls.',
    ]);
    expect(item.outcome).toBe('other');
    expect(item.title).toBe('Svar på motion om fler bänkar');
    expect(item.diarienummer).toBe('Ks 1/2026');
  });

  it('does not read a sentence that says more than a known one', () => {
    expect(motion(['- Motionen avslås i den del den gäller parker.']).outcome).toBe('not_stated');
    expect(motion(['- Ärendet bordläggs inte.']).outcome).toBe('not_stated');
    expect(motion(['- Motionens första förslag avslås, dock inte i parker.']).outcome).toBe(
      'not_stated',
    );
  });

  // A sentence that would be read as one outcome must not hide, or turn around, another.
  it.each([
    'Yrkandet om att avslå motionen avslås.',
    'Yrkandet om att avslå motionen anses besvarat.',
    'Yrkandet om att återremittera ärendet med krav på mer underlag avslås.',
    'Yrkandet om att bordlägga ärendet avslås.',
    'Yrkandet om att bygga en park anses besvarat och att i övrigt avslå avslås.',
    'Motionen återremitteras för att utreda parker och motionens andra förslag avslås.',
    'Motionen återremitteras för att utreda parker och att avslå motionen i övrigt.',
    'Motionen återremitteras för att utreda parker, medan första förslaget bifalls.',
    'Motionen återremitteras för att utreda parker, samt att resten anses besvarad.',
    'Motionen återremitteras för att utreda parker och bänkarna tas bort.',
  ])('does not read "%s"', (sentence) => {
    expect(motion([`- ${sentence}`]).outcome).toBe('not_stated');
  });

  it('still reads a point and a referral that say one thing', () => {
    const yrkande = '- Yrkandet om att se över bänkar för att behålla dem avslås.';
    expect(motion([yrkande]).outcome).toBe('rejected');
    const referral =
      '- Motionen återremitteras för att utreda hur bänkar sköts, med länet samt andra kommuner som förebild.';
    expect(
      motion([referral, 'Utredningen ska särskilt beakta kostnader och säkerhet.']).outcome,
    ).toBe('referred');
  });

  it('keeps its shapes to itself', () => {
    const other = parseMinutes(
      { pages: ['§ 1 Svar på motion om fler bänkar\nBeslut\nÄrendet bordläggs.'] },
      minutesProfile('kommun/annanstans'),
    );
    expect(other.items[0]!.outcome).toBe('not_stated');
  });

  it.each([
    'Först ställer ordföranden förslagen mot varandra och finner att Kommunfullmäktige beslutar enligt Kommunstyrelsens förslag.',
    'Därefter ställer ordföranden proposition på Testssons (C) yrkande om att få lämna ett särskilt yttrande till protokollet och finner att Kommunfullmäktige godkänner detta.',
  ])('counts no vote after "%s"', (sentence) => {
    const first = FOUND;
    const item = decided('Skattesats', ['- Ärendet bordläggs.'], 'Proposition', first, sentence);
    expect(item.method).toBe('no_vote');
  });

  it('does not take a referral that won for a side question', () => {
    const won =
      'Därefter ställer ordföranden proposition på återremissyrkandet och finner att Kommunfullmäktige beslutar enligt detta.';
    const item = decided('Skattesats', ['- Ärendet bordläggs.'], 'Proposition', FOUND, won);
    expect(item.method).toBe('not_stated');
  });

  it.each(['och Mall Mallsson (S) instämmer', 'och det gör även Mall Mallsson (S)'])(
    'gives no parties where someone joins a reservation: "%s"',
    (tail) => {
      const item = motion(
        ['- Motionen avslås.'],
        'Reservation',
        `Testa Testsson (C) reserverar sig mot beslutet till förmån för eget yrkande ${tail}.`,
      );
      expect(item.reservations).toEqual([]);
    },
  );

  it('reads a withdrawal the chair reports, and only as the one thing reported', () => {
    const withdrawn = (...said: string[]) =>
      parse(
        '§ 1 Svar på motion om fler bänkar',
        'Förslag till beslut',
        'Motionen avslås.',
        'Kommunfullmäktiges behandling',
        ...said,
      ).items[0]!.outcome;
    expect(
      withdrawn(
        'Ordförande Prova Provsson (S) meddelar att Vänsterpartiets har dragit tillbaka motionen.',
      ),
    ).toBe('withdrawn');
    expect(withdrawn('Motionen har dragits tillbaka.')).toBe('withdrawn');
    expect(withdrawn('Motionen har dragits tillbaka.', 'Yrkandet kvarstår.')).toBe('not_stated');
  });

  it('is approved when the chair finds for the board and every point is a known yes', () => {
    const points = ['- Skattesatsen år 2027 fastställs till 21,35 per skattekrona.'];
    const title = 'Skattesats';
    expect(decided(title, points, 'Proposition', FOUND).outcome).toBe('approved');
    const against = FOUND.replace('enligt Kommunstyrelsens förslag', 'enligt Testssons yrkande');
    expect(decided(title, points, 'Proposition', against).outcome).toBe('not_stated');
  });

  it('reads the parties that reserve themselves, the local one included', () => {
    const item = motion(
      ['- Motionen avslås.'],
      'Reservation',
      'Testa Testsson (C) och Mall Mallsson (Örp) reserverar sig mot beslutet till förmån för bifallsyrkande till motionen.',
      'Exempel Exempelsson (MP) reserverar sig mot beslutet avseende motionens andra att-sats till förmån för eget yrkande.',
    );
    expect(item.reservations).toEqual(['C', 'MP', 'ÖrP']);
  });

  it('gives no parties where two reservations run into one sentence', () => {
    const item = motion(
      ['- Motionen avslås.'],
      'Reservation',
      'Testa Testsson (C) reserverar sig mot beslutet till förmån för Testssons (C), Mall Mallsson (S) reserverar sig mot beslutet.',
    );
    expect(item.reservations).toEqual([]);
  });

  it('keeps an item numbered apart, and ends the last one at an appendix', () => {
    const item = (n: number) => [
      `§ ${n} Val ${n}`,
      'Beslut',
      'Kommunfullmäktige beslutar:',
      '- Ärendet bordläggs.',
      'Reservation',
      'Testa Testsson (C) reserverar sig mot beslutet.',
    ];
    const { items } = parse(...item(10), ...item(40), '2026-12-09', '   BILAGA 1', 'Namnlista');
    expect(items.map((i) => [i.paragraph, i.outcome, i.reservations])).toEqual([
      ['10', 'tabled', ['C']],
      ['40', 'tabled', ['C']],
    ]);
  });

  const heading = (n: number) => `§ ${n} Val ${n}`;
  const council = (n: number) => [
    heading(n),
    'Beslut',
    'Kommunfullmäktige beslutar:',
    '- Ärendet bordläggs.',
  ];
  const extract = (n: number) => [heading(n), 'Beslut', 'Motionen bifalls.'];
  const read = (...lines: string[]) => {
    const { items, warnings } = parse(...lines);
    return {
      items: items.map((i) => [i.paragraph, i.outcome]),
      missing: warnings.filter((w) => w.code === 'missing_paragraph').map((w) => w.paragraph),
    };
  };
  const tabled = (...numbers: number[]) => numbers.map((n) => [String(n), 'tabled']);

  it('takes paragraphs on both sides of the longest run', () => {
    expect(read(...[5, 20, 21, 22].flatMap(council))).toEqual({
      items: tabled(5, 20, 21, 22),
      missing: [],
    });
    expect(read(...[20, 30, 31].flatMap(council)).items).toEqual(tabled(20, 30, 31));
    expect(read(...[296, 332, 333, 334].flatMap(council)).items).toEqual(
      tabled(296, 332, 333, 334),
    );
  });

  it('reports a heading with sections that it does not take, and ends the item before it', () => {
    for (const lines of [
      [...council(20), ...council(21), ...extract(300)],
      [...extract(5), ...council(20), ...council(21)],
    ]) {
      const result = read(...lines);
      expect(result.items).toEqual(tabled(20, 21));
      expect(result.missing).toHaveLength(1);
    }
  });

  it('takes no item from an appendix, however long its run of numbers', () => {
    const appended = [300, 301, 302, 303].flatMap(council);
    expect(read(...council(20), ...council(21), 'BILAGA 1', ...appended)).toEqual({
      items: tabled(20, 21),
      missing: ['300', '301', '302', '303'],
    });
  });

  it('counts a question to a member as an interpellation', () => {
    const item = decided('Enkel fråga från Testa Testsson (C) till Mall Mallsson (S) om parker', [
      '- Frångå ärendet, som därmed är färdigbehandlat.',
    ]);
    expect(item.kind).toBe('interpellation');
    expect(item.title).toBe('Enkel fråga om parker');
  });
});
