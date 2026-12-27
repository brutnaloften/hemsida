import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PartyChip, isFilledRole } from './party-chip';

describe('PartyChip', () => {
  it('fills government and support only', () => {
    expect(isFilledRole('government')).toBe(true);
    expect(isFilledRole('support')).toBe(true);
    expect(isFilledRole('opposition')).toBe(false);
  });
  it('renders no role for a pending term, never opposition', () => {
    expect(isFilledRole(undefined)).toBe(false);
    const html = renderToStaticMarkup(<PartyChip party="S" />);
    expect(html).not.toContain('data-role');
    expect(html).toContain('border-dashed');
    expect(html).toContain('Roll ej fastställd');
  });
  it('keeps data-role when a role is known', () => {
    expect(renderToStaticMarkup(<PartyChip party="S" role="opposition" />)).toContain(
      'data-role="opposition"',
    );
  });
  it('keeps the letters out of the text when the name stands next to the chip', () => {
    const html = renderToStaticMarkup(<PartyChip party="C" role="opposition" decorative />);
    expect(html).toContain('data-letters="C"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('></span>');
  });
  it('keeps the label of a decorative chip without a role', () => {
    const html = renderToStaticMarkup(<PartyChip party="S" decorative />);
    expect(html).toContain('aria-label="S, roll ej fastställd"');
    expect(html).not.toContain('aria-hidden');
  });
  it('is the link itself when given a href', () => {
    const html = renderToStaticMarkup(
      <PartyChip party="S" role="opposition" href="/s/" aria-label="S Socialdemokraterna" />,
    );
    expect(html).toContain('<a href="/s/"');
    expect(html).toContain('aria-label="S Socialdemokraterna"');
    expect(html).toContain('>S</a>');
  });
});
