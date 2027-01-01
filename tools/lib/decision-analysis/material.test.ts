import { describe, expect, it } from 'vitest';
import type { Paragraph } from '../riksdag-text.ts';
import type { Decision } from '../schema.ts';
import type { LinkedPromise } from './data.ts';
import { decisionMaterial, expenditureArea, splitReservations, statements } from './material.ts';

const para = (text: string, heading = false) =>
  ({ text, heading, speaker: { kind: 'other', parties: [], label: '' } }) as unknown as Paragraph;
const reservation = (title: string, proposal: string, reasons: string[]) => [
  para(title, true),
  para('av Anna Andersson (C).'),
  para('Förslag till riksdagsbeslut', true),
  para(proposal),
  para('Ställningstagande', true),
  ...reasons.map((r) => para(r)),
];
const middle = 'Vi vill dessutom ha mer tandvård.';
const long = 'Vi anser att skälen är många. '.repeat(300);

describe('statements', () => {
  it('keeps a long reservation whole', () => {
    const { text, parties } = statements(
      reservation('Regeringens lagförslag, punkt 1 (S, C)', 'Riksdagen antar den ena lagen.', [
        long,
        middle,
        long,
      ]),
      1,
      'Reservation',
    );
    expect(parties).toEqual(['S', 'C']);
    expect(text).toContain('[Reservation (S, C)');
    expect(text).toContain('Förslag till beslut: Riksdagen antar den ena lagen.');
    expect(text).toContain(middle);
  });

  it('cuts off reservations and särskilda yttranden into their own parts', () => {
    const split = splitReservations([
      para('Utskottets text.'),
      para('Reservationer', true),
      para('Vi säger nej.'),
      para('Särskilda yttranden', true),
      para('Vi stöder aborträtten.'),
      para('Bilaga 1', true),
      para('Lagtext.'),
    ]);
    expect(split.committee).toHaveLength(1);
    expect(split.reservations.map((p) => p.text)).toContain('Vi säger nej.');
    expect(split.statements.map((p) => p.text)).toEqual([
      'Särskilda yttranden',
      'Vi stöder aborträtten.',
    ]);
  });
});

describe('expenditureArea', () => {
  it('takes one utgiftsområde of a budget bill', () => {
    const bill = [
      'Finansplan',
      'Utgiftsområde 8 – Migration',
      'Åtta.',
      'Utgiftsområde 9 – Hälsovård',
      'Nio.',
      'Utgiftsområde 9 – Hälsovård',
      'Mer nio.',
      'Utgiftsområde 10 – Trygghet',
    ].map((t) => para(t));
    expect(expenditureArea(bill, 9).map((p) => p.text)).toEqual([
      'Utgiftsområde 9 – Hälsovård',
      'Nio.',
      'Utgiftsområde 9 – Hälsovård',
      'Mer nio.',
    ]);
    expect(expenditureArea(bill, 22)).toHaveLength(bill.length);
  });
});

describe('decisionMaterial', () => {
  it('leaves government parties out of the opposition', async () => {
    const d = {
      id: '2026-27-x1',
      term: '2026-2030',
      dok_id: 'B1',
      rm: '2026/27',
      beteckning: 'X1',
      title: 'Beslut',
      date: '2026-11-01',
      summary: [],
      laws: [],
      points: [
        { punkt: 1, rubrik: 'R', vote: { against: ['M', 'S'], parties: {}, totals: [1, 2, 0, 0] } },
      ],
      proposals: [],
      motions: [],
      main_point: 1,
    } as unknown as Decision;
    const body = `<html>&lt;p&gt;${'Utskottet föreslår. '.repeat(20)}&lt;/p&gt;</html>`;
    const m = await decisionMaterial(
      d,
      [] as LinkedPromise[],
      async () => `<dokumentstatus><dokument>${body}</dokument></dokumentstatus>`,
      new Set(['M']),
    );
    if ('missing' in m) throw new Error('no text');
    expect(m.opposing).toEqual(['S']);
    expect(m.checkText).toContain('hela texten');
    expect(m.checkText).toContain('Utskottet föreslår.');
  });
});
