import { describe, expect, it } from 'vitest';
import { isClearUrl } from './slugs.ts';

const at = (path: string) => `https://meetings.example.se${path}`;

describe('a URL that may be stored or logged', () => {
  it.each([
    '/committees/kommunfullmaktige/mote-2026-11-25/protocol/signerat-protokoll-kf-2026-11-25pdf?downloadMode=open',
    '/committees/kommunfullmaktige/mote-2026-10-19/protocol/kommunfulllmaktiges-protokoll-2026-10-19pdf',
    '/welcome-sv/namnder-styrelsen/regionfullmaktige/mote-2026-11-10/protocol/protokoll-omedelbar-justering-ss-57pdf-97279',
  ])('%s', (path) => expect(isClearUrl(at(path))).toBe(true));

  it.each([
    '/committees/kf/mote-1/protocol/protokollsutdrag-avsagelse-anna-anderssonpdf',
    '/committees/kf/mote-1/protocol/protokoll-P%C3%A4r-%C3%85kessonpdf',
    '/committees/kf/mote-1/protocol/protokoll-800101-1234pdf',
    '/committees/kf/mote-1/protocol/protokoll-198001011234pdf',
    '/committees/kf/avsked-erik',
    '/committees/kf/mote-1?who=erik',
  ])('not %s', (path) => expect(isClearUrl(at(path))).toBe(false));

  it("takes the place's own words", () => {
    const url = at('/committees/kf/mote-malmo');
    expect(isClearUrl(url)).toBe(false);
    expect(isClearUrl(url, ['Malmö'])).toBe(true);
  });
});

describe('Göteborg’s document database', () => {
  const base = 'https://www4.goteborg.se/prod/Intraservice/Namndhandlingar/SamrumPortal.nsf';
  const id = '0123456789ABCDEF0123456789ABCDEF';

  it('allows a document and its minutes, and no file named with other words', () => {
    expect(isClearUrl(`${base}/${id.toLowerCase()}/${id.toLowerCase()}!OpenDocument`)).toBe(true);
    expect(isClearUrl(`${base}/${id}/$File/KF_protokoll_20261126.pdf?OpenElement`)).toBe(true);
    expect(isClearUrl(`${base}/${id}/$File/Motion_Testsson.pdf?OpenElement`)).toBe(false);
  });
});
