import { describe, expect, it } from 'vitest';
import {
  committeeOptions,
  countRows,
  EMPTY_FILTERS,
  hasActiveFilters,
  newestFirst,
  noTallyText,
  parseFilters,
  searchRows,
  searchText,
  serializeFilters,
  type DecisionFilters,
  type DecisionRowData,
} from './decision-filter';

const row = (id: string, patch: Partial<DecisionRowData> = {}): DecisionRowData => ({
  id,
  title: id,
  date: '2023-01-01',
  committee: 'JuU',
  designation: `2022/23:${id}`,
  outcome: 'adopted',
  promises: 0,
  votes: 0,
  text: '',
  ...patch,
});

const rows = [
  row('a', { title: 'Skärpta straff', date: '2024-05-01', promises: 2, votes: 1, split: true }),
  row('b', { title: 'Vapenlagen', date: '2023-05-01', quiet: true }),
  row('c', {
    title: 'Elnätet',
    date: '2025-05-01',
    committee: 'NU',
    promises: 5,
    text: '2024/25:28',
  }),
];

const ids = (f: Partial<DecisionFilters>) =>
  searchRows([...rows].sort(newestFirst), haystack(), {
    ...EMPTY_FILTERS,
    ...f,
  }).map((r) => r.id);
const haystack = () => [...rows].sort(newestFirst).map(searchText);

describe('searchRows', () => {
  it('lists the newest first by default', () => {
    expect(ids({})).toEqual(['c', 'a', 'b']);
  });

  it('filters on promises, votes and committee', () => {
    expect(ids({ promises: 'med' })).toEqual(['c', 'a']);
    expect(ids({ promises: 'utan' })).toEqual(['b']);
    expect(ids({ vote: 'olika' })).toEqual(['a']);
    expect(ids({ vote: 'utan' })).toEqual(['b']);
    expect(ids({ committee: 'NU' })).toEqual(['c']);
    expect(ids({ committee: 'NU', promises: 'utan' })).toEqual([]);
  });

  it('sorts', () => {
    expect(ids({ sort: 'aldst' })).toEqual(['b', 'a', 'c']);
    expect(ids({ sort: 'loften' })).toEqual(['c', 'a', 'b']);
    expect(ids({ sort: 'titel' })).toEqual(['c', 'a', 'b']);
  });

  it('searches titles, designations and proposals', () => {
    expect(ids({ q: 'vapen' })).toEqual(['b']);
    expect(ids({ q: 'skärpta STRAFF' })).toEqual(['a']);
    expect(ids({ q: '2024/25:28' })).toEqual(['c']);
    expect(ids({ q: '2022/23:b' })).toEqual(['b']);
    expect(ids({ q: 'Bet. 2022/23:b' })).toEqual(['b']);
    expect(ids({ q: 'prop.2024/25:28' })).toEqual(['c']);
  });

  it('does not match a row only through its committee name', () => {
    const list = [row('x', { title: 'Vapenlagen', committee: 'SkU', designation: '2022/23:SkU1' })];
    for (const q of ['skatt', 'skott', 'utskottet']) {
      expect(searchRows(list, list.map(searchText), { ...EMPTY_FILTERS, q })).toEqual([]);
    }
  });

  it('matches letter for letter', () => {
    const list = [row('x', { title: 'Värdepapper' }), row('y', { title: 'Nationell strategi' })];
    for (const q of ['vård', 'nato']) {
      expect(searchRows(list, list.map(searchText), { ...EMPTY_FILTERS, q })).toEqual([]);
    }
  });

  it('puts title matches first while searching', () => {
    const list = [
      row('proposal', { text: 'skatt' }),
      row('inside', { title: 'Värnskatten' }),
      row('start', { title: 'Sänkt skatt' }),
    ];
    const found = searchRows(list, list.map(searchText), { ...EMPTY_FILTERS, q: 'skatt' });
    expect(found.map((r) => r.id)).toEqual(['start', 'inside', 'proposal']);
  });

  it('orders the decisions of one day by their number', () => {
    const same = [
      row('10', { designation: '2022/23:AU10' }),
      row('2', { designation: '2022/23:AU2' }),
    ];
    expect(same.sort(newestFirst).map((r) => r.id)).toEqual(['2', '10']);
  });
});

describe('the URL', () => {
  it('round-trips the filters', () => {
    const filters: DecisionFilters = {
      q: 'straff',
      promises: 'med',
      vote: 'olika',
      committee: 'UFöU',
      sort: 'loften',
    };
    expect(parseFilters(serializeFilters(filters))).toEqual(filters);
    expect(serializeFilters(EMPTY_FILTERS)).toBe('');
    expect(hasActiveFilters({ ...EMPTY_FILTERS, sort: 'aldst' })).toBe(false);
  });

  it('ignores unknown values', () => {
    expect(parseFilters('?loften=x&omrostning=y&utskott=toString&sortera=z')).toEqual(
      EMPTY_FILTERS,
    );
  });
});

describe('noTallyText', () => {
  it('says why a row has no tally', () => {
    expect(noTallyText({ votes: 0, quiet: true })).toBe('Utan omröstning');
    expect(noTallyText({ votes: 0 })).toBe('Ingen omröstning i riksdagens öppna data');
    expect(noTallyText({ votes: 1 })).toBe('1 omröstning i ärendet');
    expect(noTallyText({ votes: 3 })).toBe('3 omröstningar i ärendet');
  });
});

describe('counts', () => {
  it('counts the decisions with promises and names the committees', () => {
    expect(countRows(rows)).toEqual({ total: 3, withPromises: 2 });
    expect(countRows([])).toEqual({ total: 0, withPromises: 0 });
    expect(committeeOptions(rows)).toEqual([
      { value: 'JuU', label: 'Justitieutskottet' },
      { value: 'NU', label: 'Näringsutskottet' },
    ]);
  });
});
