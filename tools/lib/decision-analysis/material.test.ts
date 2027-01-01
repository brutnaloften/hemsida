import { describe, expect, it } from 'vitest';
import type { Paragraph } from '../riksdag-text.ts';
import { CUT, reservations } from './material.ts';

const para = (text: string, heading = false) => ({ text, heading }) as Paragraph;
const reservation = (title: string, proposal: string, reasons: string[]) => [
  para(title, true),
  para('av Anna Andersson (C).'),
  para('Förslag till riksdagsbeslut', true),
  para(proposal),
  para('Ställningstagande', true),
  ...reasons.map((r) => para(r)),
];
const long = 'Vi anser att skälen är många. '.repeat(300);

describe('reservations', () => {
  it('keeps the proposed decision and the end of a long reservation and marks the cut', () => {
    const { text, parties } = reservations(
      reservation('Regeringens lagförslag, punkt 1 (S, C)', 'Riksdagen antar den ena lagen.', [
        long,
        'Med hänvisning till det anförda bör den andra lagen avslås.',
      ]),
      1,
    );
    expect(parties).toEqual(['S', 'C']);
    expect(text).toContain('Förslag till beslut: Riksdagen antar den ena lagen.');
    expect(text).toContain('bör den andra lagen avslås.');
    expect(text).toContain(CUT);
    expect(text.length).toBeLessThan(3200);
  });

  it('still says what a reservation past the total proposes', () => {
    const many = Array.from({ length: 8 }, (_, i) =>
      reservation(`Rubrik, punkt ${i + 2} (V)`, `Förslag nummer ${i}.`, [long]),
    ).flat();
    const { text } = reservations(many, 1);
    for (let i = 0; i < 8; i++) expect(text).toContain(`Förslag nummer ${i}.`);
    expect(text).toContain(`Motivering: ${CUT}`);
  });
});
