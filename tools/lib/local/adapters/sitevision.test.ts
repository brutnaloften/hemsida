import { describe, expect, it } from 'vitest';
import { isClearUrl } from '../slugs.ts';
import { sitevision } from './sitevision.ts';

const LIST = 'https://www.orebro.se/kommun--politik/politik--beslut/kommunfullmaktige.html';
const NODE = '18.0123456789abcdef012345';

const file = (name: string) => ({
  name,
  url: `https://www.orebro.se/download/${NODE}/1793354007065/${encodeURIComponent(name)}`,
});

const page = (...lists: string[][]) =>
  lists
    .map(
      (names, i) =>
        `<script>AppRegistry.registerBootstrapData('12.${i}',{});
AppRegistry.registerInitialState('12.${i}',${JSON.stringify({ files: names.map(file), folderId: 'a}{"' })});</script>`,
    )
    .join('') + `<script>AppRegistry.registerInitialState('12.9',{"settings":{}});</script>`;

describe('sitevision', () => {
  it('makes one meeting of the files of a date, split and two-day minutes included', () => {
    const html = page(
      [
        '2026-12-08 och 2026-12-09 Kommunfullmäktige.pdf',
        '2026-10-21 Kommunfullmäktige.pdf',
        '2026-10-21 Kommunfullmäktige § 296, 332.pdf',
      ],
      ['2024-11-20 Kommunfullmäktige § 367-377 och § 379-408.pdf'],
    );
    const meetings = sitevision.listMeetings(html, LIST);
    expect(meetings.map((m) => [m.date, m.url, m.documents?.length])).toEqual([
      ['2026-12-08', `${LIST}#2026-12-08`, 1],
      ['2026-10-21', `${LIST}#2026-10-21`, 2],
      ['2024-11-20', `${LIST}#2024-11-20`, 1],
    ]);
    for (const { documents } of meetings) {
      for (const d of documents!) expect(isClearUrl(d.url)).toBe(true);
    }
  });

  it('takes two days joined by a dash, and a paragraph adjusted at once', () => {
    const html = page([
      '2024-06-10 - 2024-06-11 Kommunfullmäktige.pdf',
      '2024-05-14 Kommunfullmäktige omedelbart justerat § 124.pdf',
    ]);
    expect(sitevision.listMeetings(html, LIST).map((m) => m.date)).toEqual([
      '2024-06-10',
      '2024-05-14',
    ]);
    expect(sitevision.unread!(html, LIST)).toEqual([]);
  });

  it('gives the date of a file of the council that it does not understand', () => {
    const html = page([
      '2026-10-21 Kommunfullmäktige extra Testa Testsson.pdf',
      '2026-10-21 Kommunfullmäktiges valberedning.pdf',
      '2026-11-17 Kommunfullmäktige.pdf',
    ]);
    expect(sitevision.unread!(html, LIST)).toEqual(['2026-10-21']);
  });

  it('takes the council’s minutes only', () => {
    const html = page([
      '2026-10-21 Kommunfullmäktige kallelse.pdf',
      '2026-10-21 Kommunfullmäktiges valberedning.pdf',
      '2026-10-21 Motion från Testa Testsson.pdf',
      'Kommunfullmäktige 2026-10-21.pdf',
    ]);
    expect(sitevision.listMeetings(html, LIST)).toEqual([]);
  });

  it('still refuses a name or a long number in a download path', () => {
    const at = (rest: string) => `https://www.orebro.se/download/${rest}`;
    expect(isClearUrl(at(`${NODE}/1793354007065/svar-fran-testa-testsson.pdf`))).toBe(false);
    expect(isClearUrl(at(`${NODE}/1793354007065/protokoll-198001011234.pdf`))).toBe(false);
    expect(isClearUrl(at('testsson/1793354007065/protokoll.pdf'))).toBe(false);
    expect(isClearUrl(`https://www.orebro.se/x/${NODE}/1793354007065/protokoll.pdf`)).toBe(false);
  });
});
