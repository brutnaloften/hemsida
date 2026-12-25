import { describe, expect, it } from 'vitest';
import { inPageHref } from './in-page-link';

describe('inPageHref', () => {
  it("keeps the page's own path", () => {
    expect(inPageHref('/lofte/x/', 'tidslinje')).toBe('/lofte/x/#tidslinje');
    expect(inPageHref('/', 'innehall')).toBe('/#innehall');
  });

  it('points the 404 page at the built file', () => {
    expect(inPageHref('/404/', 'innehall')).toBe('/404.html#innehall');
    expect(inPageHref('/404', 'innehall')).toBe('/404.html#innehall');
  });
});
