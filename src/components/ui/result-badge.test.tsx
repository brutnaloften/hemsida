import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ResultBadge } from './result-badge';

describe('ResultBadge', () => {
  it('has an icon hidden from screen readers for yes, no and partly', () => {
    const marks = (['yes', 'no', 'mixed'] as const).map((tone) => {
      const out = renderToStaticMarkup(<ResultBadge tone={tone} label="Utslag" />);
      expect(out).toContain(`data-tone="${tone}"`);
      expect(out).toContain('aria-hidden="true"');
      expect(out).toMatch(/<\/svg>Utslag<\/span>$/);
      return out.slice(out.indexOf('<svg'), out.indexOf('</svg>'));
    });
    expect(new Set(marks).size).toBe(3);
  });

  it('has no icon for a neutral outcome', () => {
    const out = renderToStaticMarkup(<ResultBadge tone="neutral" label="Besvarad" />);
    expect(out).toBe('<span class="result-tag" data-tone="neutral">Besvarad</span>');
  });

  it('is marked only in the larger size', () => {
    const out = renderToStaticMarkup(<ResultBadge tone="neutral" label="Besvarad" size="box" />);
    expect(out).toContain('data-size="box"');
  });
});
