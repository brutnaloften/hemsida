import { describe, expect, it } from 'vitest';
import { siteBase } from './site-base';

describe('siteBase', () => {
  it('adds a missing trailing slash', () => {
    expect(siteBase('/hemsida')).toBe('/hemsida/');
  });
  it('keeps a single trailing slash', () => {
    expect(siteBase('/hemsida/')).toBe('/hemsida/');
    expect(siteBase('/')).toBe('/');
  });
  it('treats an empty base as the root', () => {
    expect(siteBase('')).toBe('/');
  });
});
