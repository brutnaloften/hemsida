import { describe, expect, it } from 'vitest';
import { parseMinutes } from './parse.ts';
import { minutesProfile } from './profile.ts';

const profile = minutesProfile('region/jonkopings-lan');

/** A page as the minutes print one, with its header and footer. Invented text and names. */
const page = (body: string) =>
  `PROTOKOLL \nRegionfullmäktige \n\nSammanträdesdatum \n\n 2026-11-10 \n\nProtokollsutdrag, bestyrkande \n\n${body}\n\nSida 2 av 9\nSignature reference: 0000-aaaa`;

const item = (n: number, title: string, body: string) =>
  `§ ${n} \n\n${title} \nDiarienummer: RJL 2026/${n} \n${body}\n`;

const decision = (points: string) => `Beslut \nRegionfullmäktige \n${points} \n`;

const read = (...pages: string[]) => parseMinutes({ pages: pages.map(page) }, profile);

const motion = (n: number, points: string, rest = '') =>
  item(n, 'Motion – Stärk kollektivtrafiken', `${decision(points)}${rest}`);

describe('Region Jönköpings län minutes', () => {
  it('reads a yes under the lead-in, as bullets or numbered points', () => {
    const { items } = read(
      item(1, 'Skattesats 2027', decision('• Fastställer en skattesats om 11,00 kronor.')),
      item(
        2,
        'Reglemente för krisledningsnämnden',
        decision(
          '1. Fastställer nytt reglemente för krisledningsnämnden.\n2. Det nya reglementet gäller från och med 2027-01-01.',
        ),
      ),
    );
    expect(items.map((i) => i.outcome)).toEqual(['approved', 'approved']);
    expect(items[0]!.diarienummer).toBe('RJL 2026/1');
  });

  it('gives no yes where the sentence limits it or goes on to another decision', () => {
    const { items } = read(
      item(1, 'Taxor', decision('• Godkänner taxan men avslår avgiften.')),
      item(2, 'Taxor', decision('• Godkänner taxan utom avsnitt två.')),
      item(3, 'Taxor', decision('• Godkänner att ärendet utgår.')),
      item(4, 'Taxor', decision('• Godkänner rapporten och uppdrar att utreda den.')),
    );
    expect(items.map((i) => i.outcome)).toEqual(Array(4).fill('not_stated'));
  });

  it('keeps a lead-in and a finding that many pages repeat', () => {
    const body = decision('• Godkänner förslaget.');
    const end = 'Beslutsgång \nPå ordförandens fråga godkänner regionfullmäktige förslaget.';
    const { items } = read(...[1, 2, 3, 4].map((n) => item(n, 'Taxor', `${body}${end}`)));
    expect(items.map((i) => [i.outcome, i.method])).toEqual(Array(4).fill(['approved', 'no_vote']));
  });

  it('reads the points of a motion, and two different ones as other', () => {
    const { items } = read(
      motion(1, '• Avslår motionen.'),
      motion(
        2,
        '1. Anser motionens första och andra att-satser vara besvarade.\n2. Avslår motionens tredje att-sats.',
      ),
      motion(3, '• Avslår motionen i den del den rör bussar.'),
    );
    expect(items.map((i) => i.outcome)).toEqual(['rejected', 'other', 'not_stated']);
  });

  it('reads the parties that reserved themselves, the local one included', () => {
    const { items } = read(
      motion(
        1,
        '• Avslår motionen.',
        'Reservation \nSamtliga tjänstgörande ledamöter och ersättare för Vårddemokraterna och \nKristdemokraterna reserverar sig mot beslutet till förmån för motionen. \nSammanfattning \nText.',
      ),
    );
    expect(items[0]!.reservations).toEqual(['KD', 'VD']);
  });

  it('reads a vote: its two figure sentences, what they stand for and the appended list', () => {
    const vote = motion(
      1,
      '• Avslår motionen.',
      'Beslutsgång \nVotering begärs. \nOmröstningsresultat \nJA - för att avslå motionen röstar 2 ledamöter. \nNEJ - för bifall till motionen röstar 1 ledamöter. \nBilaga 3, voteringslista 2 \n',
    );
    const list = (rows: string) => `  Voteringslista 2, bilaga 3 \n${rows}`;
    // An item follows: the last one ends where an appendix is named.
    const { items, warnings } = read(
      vote,
      item(2, 'Avslutning', ''),
      list('14:41  Ja - 2 \n  Nej - 1 \n  Avstår - 0 \n Test Testsson (S) Ja '),
      list(' Prov Provsson (M) ersatt av Mall Mallsson (M) \nJa \n Exempel Exempelsson (VD) Nej '),
    );
    expect(items[0]!.method).toBe('vote');
    expect(items[0]!.votes).toEqual([
      {
        detail: 'per_party',
        meaning: { yes: 'att avslå motionen', no: 'bifall till motionen' },
        totals: [2, 1, 0, null],
        parties: { S: [1, 0, 0, null], M: [1, 0, 0, null], VD: [0, 1, 0, null] },
      },
    ]);
    expect(warnings.filter((w) => w.code.startsWith('vote_'))).toEqual([]);
  });

  it('takes no vote from a secret ballot', () => {
    const { items } = read(
      item(
        1,
        'Val av vice ordförande',
        'Omröstningsresultat \n 2 ledamöter röstar för Test Testsson (M). \nBilaga 2, voteringslista 1 \n',
      ),
      '  Voteringslista 1, Bilaga 2 \n09:19  Test Testsson (M) - 2 \n  Avstår - 0 \n Prov Provsson (S) Anonym ',
    );
    expect(items[0]!.votes).toEqual([]);
    expect(items[0]!.method).toBe('not_stated');
  });
});
