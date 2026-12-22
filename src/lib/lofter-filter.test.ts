import uFuzzy from '@leeoniya/ufuzzy';
import { describe, expect, it } from 'vitest';
import {
  countOptions,
  EMPTY_FILTERS,
  hasActiveFilters,
  matchesFilters,
  parseFilters,
  searchRows,
  searchText,
  serializeFilters,
  toggleValue,
  type LofterRow,
} from './lofter-filter';
import { AREAS } from '@/schema/areas';

describe('lofter filters in the URL', () => {
  it('round-trips', () => {
    const f = {
      q: 'skatt',
      parties: ['M', 'KD'],
      area: 'Energi',
      verdicts: ['fulfilled' as const],
      outcomes: ['included' as const],
    };
    const parsed = parseFilters(serializeFilters(f));
    expect(parsed.q).toBe('skatt');
    expect(parsed.parties.sort()).toEqual(['KD', 'M']);
    expect(parsed.area).toBe('Energi');
    expect(parsed.verdicts).toEqual(['fulfilled']);
    expect(parsed.outcomes).toEqual(['included']);
  });

  it('serialises empty state to an empty string', () => {
    expect(serializeFilters(EMPTY_FILTERS)).toBe('');
  });

  it('drops unknown values', () => {
    const f = parseFilters('?parti=XX&omrade=Nope&bedomning=bogus&parti=M');
    expect(f.parties).toEqual(['M']);
    expect(f.area).toBe('');
    expect(f.verdicts).toEqual([]);
  });

  it('reads ?q= from the start page', () => {
    expect(parseFilters('?q=lag').q).toBe('lag');
  });
});

describe('matchesFilters', () => {
  const row = { parties: ['M', 'KD'], area: 'Energi', verdict: 'unassessed' as const };
  it('matches with no filters', () => {
    expect(matchesFilters(row, EMPTY_FILTERS)).toBe(true);
    expect(hasActiveFilters(EMPTY_FILTERS)).toBe(false);
  });
  it('ORs within a group and ANDs across groups', () => {
    expect(matchesFilters(row, { ...EMPTY_FILTERS, parties: ['S', 'KD'] })).toBe(true);
    expect(
      matchesFilters(row, { ...EMPTY_FILTERS, parties: ['KD'], area: 'Klimat och miljö' }),
    ).toBe(false);
  });
  it('requires an outcome when filtering on outcome', () => {
    expect(matchesFilters(row, { ...EMPTY_FILTERS, outcomes: ['included'] })).toBe(false);
    expect(
      matchesFilters({ ...row, outcome: 'included' }, { ...EMPTY_FILTERS, outcomes: ['included'] }),
    ).toBe(true);
  });
});

describe('toggleValue', () => {
  it('adds and removes', () => {
    expect(toggleValue(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggleValue(['a', 'b'], 'a')).toEqual(['b']);
  });
});

describe('searchText and countOptions', () => {
  const row: LofterRow = {
    id: 'kd-x',
    title: 'Bygg mer',
    area: AREAS[0],
    parties: ['KD'],
    verdict: 'unassessed',
    outcome: 'not_addressed',
    text: 'järnväg',
  };

  it('covers the hidden text, party name, area and verdict label', () => {
    const s = searchText(row);
    for (const part of ['Bygg mer', 'järnväg', 'Kristdemokraterna', AREAS[0]]) {
      expect(s).toContain(part);
    }
  });

  it('counts rows per option', () => {
    expect(countOptions([row, { ...row, parties: ['KD', 'M'], outcome: undefined }])).toEqual({
      party: { KD: 2, M: 1 },
      verdict: { unassessed: 2 },
      outcome: { not_addressed: 1 },
    });
  });
});

describe('searchRows', () => {
  const make = (id: string, title: string, parties: string[]): LofterRow => ({
    id,
    title,
    parties,
    area: AREAS[0],
    verdict: 'unassessed',
    text: '',
  });
  const rows = [make('a', 'Sänk skatten', ['M']), make('b', 'Bygg järnväg', ['V'])];
  const run = (patch: Partial<typeof EMPTY_FILTERS>) =>
    searchRows(new uFuzzy({ intraMode: 1 }), rows, rows.map(searchText), {
      ...EMPTY_FILTERS,
      ...patch,
    }).map((r) => r.id);

  it('keeps row order without a query', () => {
    expect(run({})).toEqual(['a', 'b']);
  });

  it('applies the text query and the other filters together', () => {
    expect(run({ q: 'järnväg' })).toEqual(['b']);
    expect(run({ q: 'järnväg', parties: ['M'] })).toEqual([]);
  });
});
