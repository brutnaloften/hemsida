import { describe, expect, it } from 'vitest';
import {
  buildDocumentBrief,
  findPassages,
  parseAmounts,
  scopeTerms,
  sentenceExcerpt,
} from './eval-brief.ts';
import { annotateParagraphs, parseRiksdagText } from './riksdag-text.ts';
import {
  HA01SKU1_UPPBORD_PARAGRAPH,
  HA01UBU1_SPECIALLARARE_PARAGRAPH,
  HC01SOU1_AMOUNT_PARAGRAPH,
  HD01SOU1_TEXT,
} from './riksdag-text.fixtures.ts';

const hd = annotateParagraphs(parseRiksdagText(HD01SOU1_TEXT), 'bet');

// HC01SoU1: the anslag 1:6 sentence sits among many paragraphs that mention the terms more often.
const noise = Array.from({ length: 8 }, (_, i) => ({
  text: `Tillkännagivandet gäller förlossningsvård och kvinnors hälsa, punkt ${i}. Regionerna har fått medel för förlossningsvård och förlossning.`,
  heading: false,
}));
const hc = annotateParagraphs(
  [
    {
      text: 'Tillkännagivanden som redovisas som slutbehandlade i proposition 2024/25:1',
      heading: true,
    },
    ...noise,
    { text: 'Anslaget 1:6 Bidrag till folkhälsa och sjukvård', heading: true },
    { text: HC01SOU1_AMOUNT_PARAGRAPH, heading: false },
  ],
  'bet',
);

describe('amount-bearing passages', () => {
  it('shows the 1.6 bn sentence of HC01SoU1 although other paragraphs match more terms', () => {
    const terms = ['förlossningsvård', 'förlossning', 'kvinnors hälsa'];
    const passages = findPassages(hc, terms, 4, ['förlossningsvård']);
    expect(passages.some((p) => p.text.includes('1 600 000 000 kronor för förlossningsvård'))).toBe(
      true,
    );
  });

  it('shows the 1 000 000 000 sentence of HD01SoU1 (term in the sentence before the amount)', () => {
    const passages = findPassages(hd, ['mödravård', 'förlossningsvård'], 2, ['mödravård']);
    expect(passages.some((p) => p.text.includes('För 2026 avsätts 1 000 000 000 kronor.'))).toBe(
      true,
    );
  });

  it('finds last year via scope terms taken from the current document', () => {
    const current = buildDocumentBrief(
      { document_id: 'x', document_type: 'bet', title: '', rm: '', date: '', url: '' },
      hd,
      ['mödravård', 'kvinnors och flickors hälsa'],
      6,
      ['mödravård', 'kvinnors och flickors hälsa'],
    );
    expect(scopeTerms(current)).toContain('mödravård');
    const prior = findPassages(hc, ['förlossningsvård', 'kvinnors hälsa'], 4, ['kvinnors hälsa']);
    expect(
      prior.some((p) => p.amounts.some((a) => a.kronor === 1_600_000_000 && a.year === 2024)),
    ).toBe(true);
  });
});

describe('year attribution (hemsida-wzb2, real-data finding)', () => {
  it('attributes 800 000 000 kronor to 2025, not the nearer-but-wrong 2024 (HA01UbU1)', () => {
    // Real committee passage: "...700 000 000 kronor för 2024 och 800 000 000 kronor för
    // 2025." Each amount has its own year; the heuristic must not pick the textually nearer
    // year across the "och" when that year belongs to the neighbouring clause's amount.
    const amounts = parseAmounts(HA01UBU1_SPECIALLARARE_PARAGRAPH);
    expect(amounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kronor: 400_000_000, year: 2023 }),
        expect.objectContaining({ kronor: 700_000_000, year: 2024 }),
        expect.objectContaining({ kronor: 800_000_000, year: 2025 }),
      ]),
    );
  });

  it('does not attach a year across a comma', () => {
    const [amount] = parseAmounts('Anslaget för 2024 ökar, regeringen föreslår 5 000 000 kronor.');
    expect(amount).toMatchObject({ kronor: 5_000_000, year: null });
  });

  it('treats a decimal comma as part of the amount, not as a clause boundary', () => {
    expect(parseAmounts('Stödet för 2024 är 1,5 miljoner kronor.')).toMatchObject([
      { kronor: 1_500_000, year: 2024 },
    ]);
  });

  it('findPassages never cites a figure its own displayed quote does not contain (HA01SkU1)', () => {
    // Real government passage: long enough that the excerpt shown is a window around the
    // matched term, not the whole paragraph. The "793 miljarder kronor" sentence sits well
    // outside that window, so it must not appear in `amounts` unless it is also in `text`.
    const paragraphs = annotateParagraphs(
      [{ text: HA01SKU1_UPPBORD_PARAGRAPH, heading: false }],
      'bet',
    );
    const passages = findPassages(paragraphs, ['skatter', 'avgifter'], 4);
    expect(passages.length).toBeGreaterThan(0);
    for (const p of passages) {
      for (const a of p.amounts) {
        expect(parseAmounts(p.text)).toEqual(expect.arrayContaining([a]));
      }
    }
    // The 793-miljarder figure sits outside the shown excerpt, so it must be absent from
    // `amounts` rather than shown with a quote that doesn't contain it.
    const has793 = passages.some((p) => p.amounts.some((a) => a.kronor === 793_000_000_000));
    const quoteHas793 = passages.some((p) => p.text.includes('793 miljarder'));
    expect(has793).toBe(quoteHas793);
  });
});

describe('sentenceExcerpt', () => {
  it('keeps the matching sentence visible in a long paragraph', () => {
    const filler = 'Detta är en mening utan betydelse för saken. '.repeat(40);
    const target =
      'För 2024 avsattes 1 600 000 000 kronor för förlossningsvård och kvinnors hälsa.';
    const text = `${filler}${target} För 2025 avsätts motsvarande belopp. ${filler}`;
    const out = sentenceExcerpt(text, text.indexOf(target));
    expect(out).toContain(target);
    expect(out.length).toBeLessThanOrEqual(710);
    expect(out.startsWith('… ')).toBe(true);
  });

  it('falls back to a plain excerpt for one very long sentence', () => {
    expect(sentenceExcerpt('ord '.repeat(500), 1000).length).toBeLessThan(720);
  });
});
