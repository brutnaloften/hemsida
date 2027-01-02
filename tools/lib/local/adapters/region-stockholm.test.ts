import { describe, expect, it } from 'vitest';
import { isClearUrl } from '../slugs.ts';
import { regionStockholm } from './region-stockholm.ts';

const LIST =
  'https://www.regionstockholm.se/demokrati-politik/protokoll-och-handlingar/hitta-politiska-sammantradeshandlingar/arkiv---leta-bland-aldre-handlingar/regionfullmaktiges-arkiv-for-moteshandlingar/';
const ID = '0123456789abcdef0123';
const folder = (path: string, text: string) =>
  `<h2 class="mb-0"><a class="text-link" href="?path=${path}">${text}</a></h2>`;

const DOC =
  'https://docs.netpublicator.com/api/public/r01124007/document/0123456789abcdef0123-0a1b-2c3d-4e5f-0123456789ab';
const file = (url: string, text: string) => `<a href="${url}?hash=${ID}&amp;x=1">${text}</a>`;

describe('region-stockholm', () => {
  it('goes from the years to the meetings of the term', () => {
    const top = folder(`${ID}-a`, '2027') + folder(`${ID}-b`, '2026') + folder(`${ID}-c`, '2022');
    expect(regionStockholm.moreLists!(top, LIST, '2026-2030')).toEqual([
      `${LIST}?path=${ID}-a`,
      `${LIST}?path=${ID}-b`,
    ]);
    expect(regionStockholm.listMeetings(top, LIST)).toEqual([]);

    const year = folder(`${ID}-b-1`, '2026-11-03') + '<a href="/annat">2026-11-04</a>';
    expect(regionStockholm.listMeetings(year, `${LIST}?path=${ID}-b`)).toEqual([
      { url: `${LIST}?path=${ID}-b-1`, date: '2026-11-03' },
    ]);
  });

  it('follows the next page of the same folder', () => {
    const next = (path: string) =>
      `<a href="?query=&amp;path=${path}&amp;skip=20&amp;take=20#results"><span>Nästa Sida</span></a>`;
    const here = `${LIST}?path=${ID}`;
    expect(regionStockholm.moreLists!(next(ID) + next('other'), here, '2026-2030')).toEqual([
      `${LIST}?query=&path=${ID}&skip=20&take=20`,
    ]);
  });

  it('finds the folder of minutes, and none while there is none', () => {
    const body = folder(`${ID}-1`, 'Protokoll') + folder(`${ID}-2`, '1. Inledning');
    expect(regionStockholm.minutesPage!(body, `${LIST}?path=${ID}`)).toBe(`${LIST}?path=${ID}-1`);
    expect(regionStockholm.minutesPage!(folder(`${ID}-2`, '1. X'), LIST)).toBeUndefined();
  });

  it('takes the council’s minutes only', () => {
    const body = [
      file(DOC, 'Regionfullmäktiges protokoll från sammanträdet den 8-9 december 2026'),
      file(`${DOC}0`, 'Protokoll omedelbar justering regionfullmäktige 9 december 2026, §325'),
      file(`${DOC}1`, 'Protokollsutdrag regionfullmäktige'),
      file(`${DOC}2`, 'Kallelse till regionfullmäktige'),
      file(`${DOC}3`, 'Protokoll regionfullmäktiges beredning'),
      file('https://other.example.se/x', 'Regionfullmäktiges protokoll'),
    ].join('');
    const found = regionStockholm.minutes(body, LIST);
    expect(found.map((d) => d.url)).toEqual([`${DOC}?hash=${ID}&x=1`, `${DOC}0?hash=${ID}&x=1`]);
  });

  it('has links that may be stored', () => {
    const hash = `${ID}-${ID}`;
    expect(isClearUrl(`${LIST}?path=${hash}`)).toBe(true);
    expect(isClearUrl(`${DOC}?hash=${hash}`)).toBe(true);
    expect(isClearUrl(`${LIST}?path=testsson`)).toBe(false);
    expect(isClearUrl(`${LIST}?path=${hash}&who=testsson`)).toBe(false);
    expect(isClearUrl(`${DOC}?hash=testsson`)).toBe(false);
  });
});
