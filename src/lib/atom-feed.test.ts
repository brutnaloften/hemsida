import { describe, expect, it } from 'vitest';
import { absoluteUrl, buildAtomFeed, escapeXml } from './atom-feed';
import type { RecentChange } from './recent-changes';

const change = (id: string, date: string, title = id): RecentChange => ({
  id,
  title,
  parties: ['S'],
  roles: {},
  from: 'unassessed',
  to: 'in_progress',
  date,
});
const opts = (changes: RecentChange[], limit?: number) => ({
  siteUrl: 'https://x.se',
  base: '/',
  title: 'Brutna Löften – senaste ändringar (2026-2030)',
  selfUrl: 'https://x.se/2026-2030/senaste.xml',
  pageUrl: 'https://x.se/2026-2030/senaste',
  promiseUrl: (id: string) => `https://x.se/lofte/${id}`,
  changes,
  limit,
});

describe('atom feed', () => {
  it('escapes XML', () => {
    expect(escapeXml(`a&b<c>"d"'e'`)).toBe('a&amp;b&lt;c&gt;&quot;d&quot;&apos;e&apos;');
  });

  it('builds absolute urls', () => {
    expect(absoluteUrl('https://x.se/', '/', '/a/b')).toBe('https://x.se/a/b');
    expect(absoluteUrl('https://x.se', '/sub/', 'a')).toBe('https://x.se/sub/a');
  });

  it('renders Swedish titles, escaped text and stable ids', () => {
    const xml = buildAtomFeed(opts([change('a', '2026-12-01', 'Skatt & <moms>')]));
    expect(xml).toContain('xml:lang="sv"');
    expect(xml).toContain('<author><name>Brutna Löften</name><uri>https://x.se/</uri></author>');
    expect(xml).toContain('<title>Skatt &amp; &lt;moms&gt;: Inte bedömt → Pågår</title>');
    expect(xml).toContain('<id>https://x.se/lofte/a#2026-12-01</id>');
    expect(xml).toContain('<updated>2026-12-01T00:00:00Z</updated>');
  });

  it('keeps entry ids free of the trailing slash the link has', () => {
    const xml = buildAtomFeed({
      ...opts([change('a', '2026-12-01')]),
      promiseUrl: (id) => `https://x.se/lofte/${id}/`,
    });
    expect(xml).toContain('<id>https://x.se/lofte/a#2026-12-01</id>');
    expect(xml).toContain('href="https://x.se/lofte/a/"/>');
  });

  it('gives a later change to the same promise a new id', () => {
    const a = buildAtomFeed(opts([change('a', '2026-12-01')]));
    const b = buildAtomFeed(opts([change('a', '2026-12-02')]));
    expect(a).not.toContain('#2026-12-02');
    expect(b).toContain('#2026-12-02');
  });

  it('caps entries and is deterministic', () => {
    const many = Array.from({ length: 60 }, (_, i) => change(`p${i}`, '2026-12-01'));
    const xml = buildAtomFeed(opts(many));
    expect(xml.match(/<entry>/g)).toHaveLength(50);
    expect(buildAtomFeed(opts(many))).toBe(xml);
  });

  it('emits a valid empty feed', () => {
    const xml = buildAtomFeed(opts([]));
    expect(xml).not.toContain('<entry>');
    expect(xml).toContain('<author><name>Brutna Löften</name><uri>https://x.se/</uri></author>');
    expect(xml).toContain('<updated>1970-01-01T00:00:00Z</updated>');
  });
});
