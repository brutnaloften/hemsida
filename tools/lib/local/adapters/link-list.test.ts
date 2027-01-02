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

describe('linklist, Region Jönköpings län', () => {
  const ROOT = 'https://www.rjl.se/Demokrati/handlingar-och-protokoll/regionfullmaktige2/';
  const FILES = '/globalassets/rjl/demokrati/regionfullmaktige/2026';
  const NOV = `${FILES}/rf-2026-11-10/protokoll-regionfullmaktige-2026-11-10-sign.pdf`;
  const DEC = `${FILES}/rf-2026-12-01_02/protokoll-regionfullmaktige-2026-12-01_02-sign.pdf`;
  const html = `
    <a href="${NOV}">Protokoll (pdf-fil, 3618 kB)</a>
    <a href="${FILES}/rf-2026-11-10/kallelse-regionfullmaktige-2026-11-10.pdf">Kallelse</a>
    <a href="${FILES}/rf-2026-11-10/beslut-rf-2026-11-10-biljetter.pdf">§ 9 Beslut</a>
    <a href="${DEC}"><span>Protokoll</span></a>
    <a href="${FILES}/rf-2027-02-02/justerade-paragrafer-2027-02-02.pdf">Protokoll § 3</a>
    <a href="${ROOT}regionfullmaktige2025/">2025</a>
    <a href="${ROOT}regionfullmaktige-2026/">2026</a>`;

  it('takes a meeting per date from the minutes it links, the first day of a two-day one', () => {
    const found = linklist.listMeetings(html, ROOT);
    expect(found.map((m) => [m.url, m.date, m.documents!.map((d) => d.url)])).toEqual([
      [`${ROOT}#2026-11-10`, '2026-11-10', [`https://www.rjl.se${NOV}`]],
      [`${ROOT}#2026-12-01`, '2026-12-01', [`https://www.rjl.se${DEC}`]],
    ]);
    for (const m of found) for (const d of m.documents!) expect(isClearUrl(d.url)).toBe(true);
  });

  it('names a meeting by the start page also from a year’s own page', () => {
    const found = linklist.listMeetings(html, `${ROOT}regionfullmaktige-2026/`);
    expect(found[0]!.url).toBe(`${ROOT}#2026-11-10`);
  });

  it('follows the year pages of the term and reports minutes it does not understand', () => {
    expect(linklist.moreLists!(html, ROOT, '2026-2030')).toEqual([
      `${ROOT}regionfullmaktige-2026/`,
    ]);
    expect(linklist.unread!(html, ROOT)).toEqual(['2027-02-02']);
  });
});

describe('linklist, Region Kalmar län', () => {
  const START = 'https://regionkalmar.se/politik-och-demokrati/moten-och-handlingar/protokoll/';
  const FOLDER =
    '/globalassets/dokument/politik-och-paverkan/demokrati-och-insyn/protokoll/regionfullmaktige';
  const link = (name: string, folder = FOLDER) =>
    `<a class="folder-list__item__content pdf" href="${folder}/${name}" download>${name}</a>`;

  it('takes a meeting per date, with the paragraphs adjusted at once, and no other body', () => {
    const html = [
      link('2026-11-25-26---regionfullmaktige-protokoll-signed.pdf'),
      link('2026-05-28-protokoll-regionfullmaktige-signed.pdf'),
      link('2026-05-28-regionfullmaktige-protokoll-63-75-omedelbart-justerade--signed.pdf'),
      link(
        '2026-12-01-protokoll-beredningen-signed.pdf',
        FOLDER.replace('regionfullmaktige', 'beredning-e-halsa'),
      ),
    ].join('\n');
    const meetings = linklist.listMeetings(html, START);
    expect(meetings.map((m) => [m.date, m.url, m.documents!.length])).toEqual([
      ['2026-11-25', `${START}#2026-11-25`, 1],
      ['2026-05-28', `${START}#2026-05-28`, 2],
    ]);
    for (const meeting of meetings) {
      for (const { url } of meeting.documents!) expect(isClearUrl(url, ['Kalmar'])).toBe(true);
    }
    expect(linklist.moreLists!(html, START, '2026-2030')).toEqual([]);
    expect(linklist.unread!(html, START)).toEqual([]);
  });
});
