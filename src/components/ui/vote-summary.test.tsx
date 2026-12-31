import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { VoteSummary } from './vote-summary';

const html = (totals: number[], sides: string[][]) =>
  renderToStaticMarkup(<VoteSummary totals={totals} sides={sides} roles={{ M: 'government' }} />);

describe('VoteSummary', () => {
  it('has a row per side that has votes, with its figure and parties', () => {
    const out = html([176, 129, 0, 44], [['M'], ['S'], []]);
    expect(out).toContain('aria-label="176 ja, 129 nej, 0 avstår, 44 frånvarande"');
    expect(out.match(/<dt/g)).toHaveLength(2);
    expect(out).toMatch(/Ja<\/dt><dd[^>]*>176<\/dd>/);
    expect(out).not.toContain('Avstår</dt>');
    expect(out).not.toContain('Frånvarande</dt>');
  });

  it('keeps absent members in the bar', () => {
    expect(html([1, 0, 0, 2], [[], [], []])).toContain('data-vote="absent"');
  });
});
