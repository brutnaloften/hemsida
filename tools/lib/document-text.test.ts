import { describe, expect, it } from 'vitest';
import { paragraphsToHtml, pdfPagesToParagraphs, pdfToc } from './document-text.ts';
import { annotateParagraphs, parseRiksdagText } from './riksdag-text.ts';

/** A small SOU in pypdf's raw page text: ToC, running headers, wrapped lines and a footnote. */
const pages = [
  'Delbetänkande av Utredningen \nStockholm 2026\nSOU 2026:35',
  ' \n2 \nInnehåll \nSammanfattning ........................................ 3 \n1 Författningsförslag ........................... 3 \n2 Konsekvenser av \nutredningens förslag ................................. 4 \n2.1 Kostnader ....................................... 4 ',
  ' \n3 \nSammanfattning \nUtredningen föreslår att det införs en ny lag om en ålders-\ngräns för sociala medier. \nVårdnadshavare föreslås inte kunna samtycka till barnets tillgång. \n1 Författningsförslag \nHärigenom föreskrivs följande om en åldersgräns för barns tillgång till sociala medier.',
  'SOU 2026:35 Konsekvenser \n4 \n2 Konsekvenser av \nutredningens förslag \nPost- och telestyrelsen (PTS) uppskattar kostnaden till 3,4 miljoner kronor totalt \nför det första året.1 \n \n1 Post- och telestyrelsens yttrande, 2026.',
];

describe('pdfToc', () => {
  it('reads the top-level rows, joining wrapped ones and skipping subsections', () => {
    expect(pdfToc(pages)).toEqual([
      { number: null, title: 'Sammanfattning', page: 3 },
      { number: '1', title: 'Författningsförslag', page: 3 },
      { number: '2', title: 'Konsekvenser av utredningens förslag', page: 4 },
    ]);
  });
});

describe('pdfPagesToParagraphs', () => {
  const paras = pdfPagesToParagraphs(pages);
  const texts = paras.map((p) => p.text);

  it('marks the chapters as headings and drops the ToC, page headers and footnotes', () => {
    expect(paras.filter((p) => p.heading).map((p) => p.text)).toEqual([
      'Sammanfattning',
      '1 Författningsförslag',
      '2 Konsekvenser av utredningens förslag',
    ]);
    expect(texts.join(' ')).not.toMatch(/\.{5}|SOU 2026:35 Konsekvenser|yttrande, 2026/);
  });

  it('joins wrapped lines and hyphenated words into paragraphs', () => {
    expect(texts).toContain(
      'Utredningen föreslår att det införs en ny lag om en åldersgräns för sociala medier.',
    );
    expect(texts).toContain(
      'Post- och telestyrelsen (PTS) uppskattar kostnaden till 3,4 miljoner kronor totalt för det första året.1',
    );
  });

  it('round-trips through the HTML that parseRiksdagText reads, with sections set', () => {
    const back = annotateParagraphs(parseRiksdagText(paragraphsToHtml(paras)), 'sou');
    expect(back.map((p) => p.text)).toEqual(texts);
    const cost = back.find((p) => p.text.includes('3,4 miljoner'))!;
    expect(cost.section).toBe('2 Konsekvenser av utredningens förslag');
    expect(cost.speaker.label).toBe('Utredningen');
    expect(paragraphsToHtml([{ text: 'A < B & C', heading: false }])).toContain(
      '<p>A &lt; B &amp; C</p>',
    );
  });
});
