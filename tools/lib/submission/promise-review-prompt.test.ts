import { describe, expect, it } from 'vitest';
import {
  buildPromiseReviewSystemPrompt,
  buildPromiseReviewUserMessage,
  type PromiseReviewContext,
} from './promise-review-prompt.ts';
import { NO_CREDENTIALS_RULE, UNTRUSTED_DATA_RULE } from './untrusted.ts';

describe('buildPromiseReviewSystemPrompt', () => {
  it('includes UNTRUSTED_DATA_RULE and NO_CREDENTIALS_RULE and every finding category', () => {
    const prompt = buildPromiseReviewSystemPrompt();
    expect(prompt).toContain(UNTRUSTED_DATA_RULE);
    expect(prompt).toContain(NO_CREDENTIALS_RULE);
    for (const category of [
      'quote_not_a_commitment',
      'overreach',
      'wrong_party',
      'wrong_type_or_area',
      'duplicate',
      'compound',
      'other',
    ]) {
      expect(prompt).toContain(category);
    }
  });

  it('never mentions a user submission (blindness, epic S-2)', () => {
    const prompt = buildPromiseReviewSystemPrompt();
    expect(prompt.toLowerCase()).not.toContain('submission');
    expect(prompt.toLowerCase()).not.toContain('submit');
    expect(prompt.toLowerCase()).not.toContain('inskick');
  });
});

function baseContext(over: Partial<PromiseReviewContext> = {}): PromiseReviewContext {
  return {
    candidate: {
      title: 'Bygg fler bostäder',
      description: 'Partiet vill bygga fler bostäder i hela landet.',
      type: 'other_action',
      area: 'Bostäder och samhällsbyggnad',
      committee: 'CU',
      parties: ['M'],
      roles: { M: 'government' },
    },
    source: { title: 'M:s valmanifest 2022', kind: 'manifesto', date: '2022-08-01' },
    page: 5,
    pageText: 'Detta är sidans text med ett åtagande om att bygga fler bostäder i hela landet.',
    nearestPromises: [],
    ...over,
  };
}

describe('buildPromiseReviewUserMessage', () => {
  it('states candidate/source metadata in plain text and wraps the page text as untrusted', () => {
    const msg = buildPromiseReviewUserMessage(baseContext());
    expect(msg).toContain('Title: Bygg fler bostäder');
    expect(msg).toContain('Type: other_action');
    expect(msg).toContain('Area: Bostäder och samhällsbyggnad');
    expect(msg).toContain('Committee: CU');
    expect(msg).toContain('Parties: M');
    expect(msg).toContain('Roles: M: government');
    expect(msg).toContain('M:s valmanifest 2022');
    expect(msg).toContain('<untrusted label="source p.5">');
    expect(msg).toContain(baseContext().pageText);
  });

  it('includes a neighbouring page when provided, also wrapped as untrusted', () => {
    const msg = buildPromiseReviewUserMessage(
      baseContext({ neighbour: { label: 'sida 4', text: 'Föregående sidas text.' } }),
    );
    expect(msg).toContain('Föregående sidas text.');
    expect(msg).toContain('<untrusted label="source sida 4">');
  });

  it('lists the nearest existing promises with their score, for the duplicate check', () => {
    const msg = buildPromiseReviewUserMessage(
      baseContext({
        nearestPromises: [
          {
            id: 'val2022-m-existing',
            title: 'Existing title',
            description: 'Existing desc',
            score: 0.82,
          },
        ],
      }),
    );
    expect(msg).toContain('val2022-m-existing');
    expect(msg).toContain('0.820');
    expect(msg).toContain('Existing title');
  });

  it('reports "(none)" when there are no nearby existing promises', () => {
    const msg = buildPromiseReviewUserMessage(baseContext());
    expect(msg).toMatch(/duplicate check.*\(none\)/s);
  });

  it('omits the committee line when absent', () => {
    const context = baseContext();
    const msg = buildPromiseReviewUserMessage({
      ...context,
      candidate: { ...context.candidate, committee: undefined },
    });
    expect(msg).not.toContain('Committee:');
  });
});
