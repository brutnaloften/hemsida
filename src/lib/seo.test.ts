import { describe, expect, it } from 'vitest';
import {
  AI_REVIEW_NOTICE,
  breadcrumbLd,
  claimReviewLd,
  organizationLd,
  partyDescription,
  promiseDescription,
  promiseTitle,
  serializeJsonLd,
  truncate,
} from './seo';

const site = 'https://example.se';

describe('titles and descriptions', () => {
  it('adds the site name only to short titles', () => {
    expect(promiseTitle(['M'], 'Sänk skatten', 'fulfilled')).toBe(
      'M: Sänk skatten – Uppfyllt | Brutna Löften',
    );
    expect(promiseTitle(['M'], 'x'.repeat(60), 'fulfilled')).not.toContain('Brutna Löften');
  });

  it('truncates at a word boundary', () => {
    expect(truncate('ett två tre', 100)).toBe('ett två tre');
    expect(truncate('ett två, tre fyra', 11)).toBe('ett två…');
  });

  it('leads with the verdict and marks AI assessments', () => {
    const d = promiseDescription({
      parties: ['M', 'KD'],
      term: '2022-2026',
      description: 'Mer pengar till vården. '.repeat(20),
      verdict: 'expired',
      ai: true,
    });
    expect(d).toMatch(
      /^Löpt ut \(AI-bedömning\)\. Moderaterna och Kristdemokraterna lovade 2022-2026:/,
    );
    expect(d.length).toBeLessThanOrEqual(160);
  });

  it('counts a party’s verdicts', () => {
    expect(partyDescription('M', '2022-2026', ['fulfilled', 'fulfilled', 'unassessed'])).toBe(
      'Moderaterna har 3 löften under mandatperioden 2022-2026. Av dem är 2 uppfyllda. Se bedömningar och källor.',
    );
    expect(
      partyDescription('M', '2022-2026', ['fulfilled', 'in_progress', 'in_progress', 'expired']),
    ).toBe(
      'Moderaterna har 4 löften under mandatperioden 2022-2026. Av dem är 1 uppfyllt, 2 pågår och 1 har löpt ut. Se bedömningar och källor.',
    );
    expect(partyDescription('M', '2022-2026', ['unassessed'])).toContain('har 1 löfte under');
    expect(partyDescription('M', '2030-2034', [])).toBe(
      'Vi har inte samlat in några löften från Moderaterna för mandatperioden 2030-2034 ännu.',
    );
  });
});

describe('JSON-LD', () => {
  const promise = {
    title: 'Sänk skatten',
    path: 'lofte/a',
    parties: ['M'],
    verdict: { value: 'fulfilled' as const, assessedBy: 'ai', date: '2026-01-02' },
    reasoning: 'Lagen är beslutad.',
    source: { title: 'Valmanifest', date: '2022-08-01', url: 'https://m.se/v.pdf' },
  };

  it('labels a ClaimReview as automated, authored by the site, without a numeric rating', () => {
    const ld = claimReviewLd(promise, site)!;
    expect(ld).toMatchObject({
      url: 'https://example.se/lofte/a/',
      author: { name: 'Brutna Löften' },
      reviewRating: { alternateName: 'Uppfyllt' },
      itemReviewed: { author: [{ name: 'Moderaterna' }], datePublished: '2022-08-01' },
    });
    expect(ld.reviewBody).toBe(`${AI_REVIEW_NOTICE} Lagen är beslutad.`);
    expect(JSON.stringify(ld)).not.toContain('ratingValue');
  });

  it('emits a ClaimReview for final verdicts', () => {
    for (const value of ['fulfilled', 'partially_fulfilled', 'broken'] as const) {
      expect(
        claimReviewLd({ ...promise, verdict: { ...promise.verdict, value } }, site),
      ).toBeDefined();
    }
  });

  it('emits no ClaimReview without a final AI assessment of the claim', () => {
    for (const value of [
      'unassessed',
      'no_evidence',
      'in_progress',
      'not_assessable',
      'expired',
    ] as const) {
      expect(
        claimReviewLd({ ...promise, verdict: { ...promise.verdict, value } }, site),
      ).toBeUndefined();
    }
    expect(
      claimReviewLd({ ...promise, verdict: { value: 'fulfilled', date: '2026-01-02' } }, site),
    ).toBeUndefined();
  });

  it('builds breadcrumbs from the start page', () => {
    const ld = breadcrumbLd([['Partier', '2022-2026/partier']], site);
    expect(ld.itemListElement).toEqual([
      { '@type': 'ListItem', position: 1, name: 'Start', item: 'https://example.se/' },
      {
        '@type': 'ListItem',
        position: 2,
        name: 'Partier',
        item: 'https://example.se/2022-2026/partier/',
      },
    ]);
  });

  it('names the funder and contact address of the organisation', () => {
    expect(organizationLd(site)).toMatchObject({
      email: 'hello@pearprogramming.se',
      funder: { name: 'Pear Programming', url: 'https://pearprogramming.se' },
    });
  });

  it('describes the organisation and cannot break out of a script tag', () => {
    expect(organizationLd(site)).toMatchObject({ logo: 'https://example.se/icon-512.png' });
    expect(serializeJsonLd({ a: '</script>' })).not.toContain('<');
  });
});
