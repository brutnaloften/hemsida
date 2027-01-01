import { describe, expect, it } from 'vitest';
import {
  countRows,
  EMPTY_FILTERS,
  motionCount,
  parseFilters,
  partiesIn,
  resultsIn,
  searchRows,
  searchText,
  serializeFilters,
  type MotionRowData,
  MOTION_RESULT_TONES,
} from '@/lib/motion-filter';
import { PARTIES } from '@/schema/promise';

const row = (id: string, extra: Partial<MotionRowData> = {}): MotionRowData => ({
  id,
  title: 'Skatt på bensin',
  designation: id.replace('2023-24-', '2023/24:'),
  parties: ['S'],
  filed: '2023-11-01',
  result: 'avslas',
  label: 'Avslås',
  yrkanden: 1,
  promises: 0,
  text: '',
  ...extra,
});

const rows = [
  row('2023-24-3', { filed: '2024-01-10', parties: ['V'], result: 'delvis' }),
  row('2023-24-1', { title: 'Följdmotion från Socialdemokraterna', formal: 'Vård i hela landet' }),
  row('2023-24-2', { promises: 2, parties: ['C', 'S'], text: 'bensin' }),
];
const ids = (search: string) =>
  searchRows(rows, rows.map(searchText), parseFilters(search)).map((r) => r.id);

describe('motion filters', () => {
  it('round-trips through the query string', () => {
    const f = { q: 'vård', party: 'mp', result: 'avslas', sort: 'aldst' } as const;
    expect(parseFilters(serializeFilters(f))).toEqual(f);
    expect(serializeFilters(EMPTY_FILTERS)).toBe('');
  });

  it('ignores unknown values', () => {
    expect(parseFilters('?parti=xx&svar=nej&sortera=titel')).toEqual(EMPTY_FILTERS);
  });

  it('filters on party and answer, also for motions from several parties', () => {
    expect(ids('?parti=s')).toEqual(['2023-24-1', '2023-24-2']);
    expect(ids('?svar=delvis')).toEqual(['2023-24-3']);
  });

  it('searches titles and hidden text, title matches first', () => {
    expect(ids('?q=Mot.%202023%2F24%3A2')).toEqual(['2023-24-2']);
    expect(ids('?q=v%C3%A5rd')).toEqual(['2023-24-1']);
    expect(ids('?q=bensin')).toEqual(['2023-24-3', '2023-24-2']);
  });

  it('matches a number only as a whole number', () => {
    const numbered = [row('2023-24-2761'), row('2023-24-27')];
    const find = (q: string) =>
      searchRows(numbered, numbered.map(searchText), { ...EMPTY_FILTERS, q }).map((r) => r.id);
    expect(find('27')).toEqual(['2023-24-27']);
    expect(find('mot. 2023/24:2761')).toEqual(['2023-24-2761']);
    expect(find('761')).toEqual([]);
    expect(find('2023')).toHaveLength(2);
  });

  it('counts motions in the singular and the plural', () => {
    expect(motionCount(1)).toBe('1 motion');
    expect(motionCount(2)).toBe('2 motioner');
  });

  it('sorts on date and promises', () => {
    expect(ids('?sortera=senaste')).toEqual(['2023-24-3', '2023-24-1', '2023-24-2']);
    expect(ids('?sortera=loften')[0]).toBe('2023-24-2');
  });

  it('offers only the answers that occur', () => {
    expect(resultsIn(rows)).toEqual(['avslas', 'delvis']);
  });

  it('counts promises and lists the parties in order', () => {
    expect(countRows(rows)).toEqual({ total: 3, withPromises: 1 });
    expect(partiesIn(rows)).toEqual(PARTIES.filter((p) => ['S', 'V', 'C'].includes(p)));
  });
});

describe('MOTION_RESULT_TONES', () => {
  it('gives only a yes, a no and a partly an icon', () => {
    expect(MOTION_RESULT_TONES).toEqual({
      avslas: 'no',
      bifalls: 'yes',
      delvis: 'mixed',
      oavgjort: 'neutral',
      saknas: 'neutral',
    });
  });
});
