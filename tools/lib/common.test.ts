import { describe, expect, it } from 'vitest';
import { slugify } from './common.ts';

describe('slugify', () => {
  it('truncates at the last word boundary instead of mid-word', () => {
    // Mirrors the M 2026 manifesto bug (PR #306): a promise about "...för öl
    // och vin" ("...for beer and wine") whose slug, before this fix, was cut
    // at the hard 60-char boundary mid-word, producing the stub
    // "...-for-ol-och-vi" (losing the trailing "n" of "vin").
    const input = 'Sänkt skatt på alkohol, särskilt inför valet nu för öl och vin';
    const slug = slugify(input);

    expect(slug.length).toBeLessThanOrEqual(60);
    // The whole final word is kept or dropped entirely; never a partial word.
    expect(slug).toBe('sankt-skatt-pa-alkohol-sarskilt-infor-valet-nu-for-ol-och');
    expect(slug.endsWith('-vi')).toBe(false);
    expect(slug.endsWith('vin')).toBe(false);
  });

  it('leaves a slug at or just under the 60-char limit unchanged', () => {
    const exactly60 = 'a'.repeat(60);
    expect(slugify(exactly60)).toBe(exactly60);
    expect(slugify(exactly60).length).toBe(60);

    const justUnder60 = 'a'.repeat(59);
    expect(slugify(justUnder60)).toBe(justUnder60);
  });
});
