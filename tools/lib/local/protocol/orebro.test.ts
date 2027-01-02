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

  it('counts a question to a member as an interpellation', () => {
    const item = decided('Enkel fråga från Testa Testsson (C) till Mall Mallsson (S) om parker', [
      '- Frångå ärendet, som därmed är färdigbehandlat.',
    ]);
    expect(item.kind).toBe('interpellation');
    expect(item.title).toBe('Enkel fråga om parker');
  });
});
