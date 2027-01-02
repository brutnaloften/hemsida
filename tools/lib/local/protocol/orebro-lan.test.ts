/** The shapes of Region Örebro län's minutes, with invented members. */
import { describe, expect, it } from 'vitest';
import { parseMinutes } from './parse.ts';
import { minutesProfile } from './profile.ts';

const parse = (...lines: string[]) =>
  parseMinutes({ pages: [lines.join('\n')] }, minutesProfile('region/orebro-lan'));

const item = (title: string, ...rest: string[]) =>
  parse(`§ 1 ${title}`, 'Diarienummer: 26RS1', ...rest).items[0]!;

const decided = (title: string, ...points: string[]) =>
  item(title, 'Beslut', 'Regionfullmäktige beslutar', ...points, 'Paragrafen är justerad');

describe('Region Örebro län', () => {
  it('reads each "att" point on its own', () => {
    const read = decided(
      'Årsredovisningar för samordningsförbunden 2025',
      'att   godkänna Samordningsförbundet Norr årsredovisning för 2025,',
      'att   i enlighet med revisorernas tillstyrkan bevilja styrelsen för Samordningsförbundet Norr',
      'ansvarsfrihet för verksamhetsåret 2025, samt',
      'att   ta anmälan till protokollet.',
    );
    expect(read.outcome).toBe('approved');
    expect(read.diarienummer).toBe('26RS1');
  });

  it('reads a motion that is approved, sent back or delegated', () => {
    const title = 'Besvarande av motion från Testa Testsson (M) om fler bänkar';
    const approved = decided(title, 'att   bifalla motionen.');
    expect(approved.outcome).toBe('approved');
    expect(approved.title).toBe('Besvarande av motion om fler bänkar');
    expect(
      decided(
        title,
        'att   motionen ska återremitteras till regionstyrelsen med stöd av reglerna om',
        'minoritetsåterremiss (2017:725) 5 kap. 50§ i kommunallagen.',
      ).outcome,
    ).toBe('referred');
    expect(decided(title, 'att   överlåta till trafiknämnden att besluta i ärendet.').outcome).toBe(
      'referred',
    );
  });

  it('does not read a point that says more than a known one', () => {
    expect(decided('Taxor', 'att   fastställa taxan men inte för barn.').outcome).toBe(
      'not_stated',
    );
    expect(decided('Motion om bänkar', 'att   godkänna svaret.').outcome).toBe('not_stated');
  });

  it('gives the parties of a reservation, also around a misplaced comma', () => {
    const read = item(
      'Taxor',
      'Reservationer',
      'Testa Testsson (SD), Prova Provsson, (SD) Mock Mocksson (M) och Fejk Fejksson (Örp)',
      'reserverar sig mot regionfullmäktiges beslut till förmån för sina respektive partiers',
      'yrkanden.',
      'Reservationer',
      'Lova Lovsson (L) reserverar sig mot regionfullmäktiges beslut till förmån för Lova Lovssons (L)',
      'yrkande om att avsluta debatten efter att företrädarna har talat.',
    );
    expect(read.reservations).toEqual(['L', 'M', 'SD', 'ÖrP']);
  });

  it('ends a title without a case number where the text begins', () => {
    const read = parse(
      '§ 1 Sammanträdets öppnande',
      'Regionfullmäktiges ordförande öppnar sammanträdet.',
    ).items[0]!;
    expect(read.title).toBe('Sammanträdets öppnande');
  });

  it.each([
    ['Sammanträdets öppnande', 'Regionfullmäktiges ålderspresident, Testa Testsson (S), öppnar'],
    ['Aktuell regioninformation', 'Ordföranden meddelar att det inte finns någon information vid'],
    ['Avslutning', 'Ordföranden avslutade sammanträdet klockan 11.45.'],
    [
      'Utdelning av kulturpris och kulturstipendier 2026',
      'Region Örebro län har beslutat att utse Testa Testsson till mottagare av kulturpriset',
    ],
  ])('ends "%s" before its text', (title, body) => {
    const read = parse(`§ 1 ${title}`, body, 'Paragrafen är justerad').items[0]!;
    expect(read.title).toBe(title);
  });

  it('keeps a title with a job title abbreviated in a parenthesis', () => {
    const read = parse(
      '§ 1 Anmälan av medborgarförslag om att inrätta en oberoende',
      'Chief Compliance Officer (CCO) för att förebygga och',
      'upptäcka oegentligheter',
      'Diarienummer: 26RS1',
    ).items[0]!;
    expect(read.title).toBe(
      'Anmälan av medborgarförslag om att inrätta en oberoende Chief Compliance Officer (CCO) för att förebygga och upptäcka oegentligheter',
    );
  });

  it('still leaves out a name before that abbreviation or before a party', () => {
    for (const mark of ['(CCO)', '(M)']) {
      const read = decided(`Svar om Testa Testsson ${mark} och bänkar`, 'att   godkänna svaret.');
      expect(read.title).not.toContain('Test');
    }
  });
});
