import { describe, expect, it } from 'vitest';
import { isClearUrl } from '../slugs.ts';
import { linklist } from './link-list.ts';

const LIST = 'https://www.uppsala.se/kommun-och-politik/organisation/ledning/kommunfullmaktige/';
const PATH = '/kommun-och-politik/organisation/ledning/kommunfullmaktige/moten/2026';
const ASSET = '/contentassets/0123456789abcdef0123456789abcdef';
const PDF = `${ASSET}/protokoll-kommunfullmaktige-2026-12-14.pdf`;

describe('linklist, Uppsala', () => {
  it('reads the day of each meeting page, the first day of a two-day meeting', () => {
    const html = `
      <a href="${PATH}/19-oktober/">19 oktober</a>
      <a class="x" href="${PATH}/14---15-december-2026/">14–15 december</a>
      <a href="https://www.uppsala.se/anslagstavla/2026/kommunfullmaktige-9-november/">Anslag</a>
      <a href="${PATH}/19-oktober/protokoll-kommunfullmaktige-2026-10-19/">Dokumentsida</a>`;
    expect(linklist.listMeetings(html, LIST)).toEqual([
      { url: `https://www.uppsala.se${PATH}/19-oktober/`, date: '2026-10-19' },
      { url: `https://www.uppsala.se${PATH}/14---15-december-2026/`, date: '2026-12-14' },
    ]);
  });

  it('takes the council’s minutes only, once each', () => {
    const html = `
      <a href="${PDF}">Ladda ner</a>
      <a href="https://docreader.readspeaker.com/docreader/?url=https://www.uppsala.se${PDF}">Lyssna</a>
      <a href="${ASSET}/0.-kallelse-kommunfullmaktige-2026-12-14.pdf">Kallelse</a>
      <a href="${ASSET}/protokoll-kommunfullmaktiges-valberedning-2026-12-10.pdf">Valberedning</a>
      <a href="${ASSET}/protokoll-kommunfullmaktige-2026-12-14-----3.pdf">§ 3</a>`;
    const found = linklist.minutes(html, `https://www.uppsala.se${PATH}/14---15-december-2026/`);
    expect(found.map((d) => d.id)).toEqual([
      'protokoll-kommunfullmaktige-2026-12-14.pdf',
      'protokoll-kommunfullmaktige-2026-12-14-----3.pdf',
    ]);
    for (const { url } of found) expect(isClearUrl(url)).toBe(true);
    expect(isClearUrl(`https://www.uppsala.se${PATH}/14---15-december-2026/`)).toBe(true);
    expect(isClearUrl(`https://www.uppsala.se${ASSET}/svar-fran-anna-andersson.pdf`)).toBe(false);
  });

  it('gives nothing for a host it does not know', () => {
    expect(
      linklist.listMeetings(`<a href="/moten/2026/1-maj/">1 maj</a>`, 'https://a.se/'),
    ).toEqual([]);
  });
});
