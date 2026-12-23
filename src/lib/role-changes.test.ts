import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { termSchema } from '@/schema/term';
import {
  hasRoleChange,
  partyRoleAt,
  partyRoleHistory,
  roleChangeSentences,
  roleHistoryShort,
  roleHistoryText,
} from './role-changes';

const term = {
  roles: { S: 'government', MP: 'government', C: 'support', L: 'support', M: 'opposition' },
  role_changes: [
    { date: '2021-11-30', party: 'MP', role: 'opposition', note: 'MP lämnade.' },
    { date: '2021-07-07', party: 'L', role: 'opposition' },
    { date: '2021-07-07', party: 'C', role: 'opposition', note: 'C lämnade.' },
  ],
} as const;

const plain = { roles: { S: 'government', M: 'opposition' }, role_changes: [] } as const;

describe('partyRoleAt', () => {
  it('is the starting role before the change and the new role from its date', () => {
    expect(partyRoleAt(term, 'L', '2019-01-21')).toBe('support');
    expect(partyRoleAt(term, 'L', '2021-07-06')).toBe('support');
    expect(partyRoleAt(term, 'L', '2021-07-07')).toBe('opposition');
    expect(partyRoleAt(term, 'MP', '2021-08-01')).toBe('government');
    expect(partyRoleAt(term, 'MP', '2022-09-01')).toBe('opposition');
  });
  it('keeps the starting role for parties without changes', () => {
    expect(partyRoleAt(term, 'S', '2022-01-01')).toBe('government');
    expect(partyRoleAt(plain, 'M', '2025-01-01')).toBe('opposition');
  });
  it('is undefined for a party the record has no role for', () => {
    expect(partyRoleAt({ roles: {} }, 'S', '2025-01-01')).toBeUndefined();
  });
  it('applies several changes in date order', () => {
    const t = {
      roles: { C: 'support' },
      role_changes: [
        { date: '2022-01-01', party: 'C', role: 'support' },
        { date: '2021-01-01', party: 'C', role: 'opposition' },
      ],
    } as const;
    expect(partyRoleAt(t, 'C', '2021-06-01')).toBe('opposition');
    expect(partyRoleAt(t, 'C', '2022-06-01')).toBe('support');
    expect(roleHistoryText(t, 'C')).toBe(
      'Stödparti, i opposition från den 1 januari 2021, stödparti från den 1 januari 2022',
    );
  });
});

describe('partyRoleHistory', () => {
  it('lists the starting role, then each change with its date and note', () => {
    expect(partyRoleHistory(term, 'C')).toEqual([
      { role: 'support' },
      { role: 'opposition', from: '2021-07-07', note: 'C lämnade.' },
    ]);
    expect(partyRoleHistory(term, 'L')).toEqual([
      { role: 'support' },
      { role: 'opposition', from: '2021-07-07' },
    ]);
    expect(partyRoleHistory(plain, 'S')).toEqual([{ role: 'government' }]);
    expect(partyRoleHistory({ roles: {} }, 'S')).toEqual([]);
  });
  it('flags parties whose role changed', () => {
    expect(hasRoleChange(term, 'MP')).toBe(true);
    expect(hasRoleChange(term, 'S')).toBe(false);
  });
});

describe('role texts', () => {
  it('describes the change in full and in short', () => {
    expect(roleHistoryText(term, 'L')).toBe('Stödparti, i opposition från den 7 juli 2021');
    expect(roleHistoryText(term, 'MP')).toBe(
      'Regeringsparti, i opposition från den 30 november 2021',
    );
    expect(roleHistoryShort(term, 'L')).toBe('Stödparti, sedan opposition');
    const t = {
      roles: { M: 'opposition', KD: 'opposition' },
      role_changes: [
        { date: '2023-01-01', party: 'M', role: 'government' },
        { date: '2023-02-01', party: 'KD', role: 'support' },
      ],
    } as const;
    expect(roleHistoryText(t, 'M')).toBe('Opposition, regeringsparti från den 1 januari 2023');
    expect(roleHistoryText(t, 'KD')).toBe('Opposition, stödparti från den 1 februari 2023');
  });
  it('is undefined without a change, so pages keep their plain label', () => {
    expect(roleHistoryText(term, 'S')).toBeUndefined();
    expect(roleHistoryShort(plain, 'M')).toBeUndefined();
  });
});

describe('roleChangeSentences', () => {
  it('groups changes by date and role, oldest first, in party order', () => {
    expect(roleChangeSentences(term)).toEqual([
      'Den 7 juli 2021 gick Centerpartiet och Liberalerna i opposition.',
      'Den 30 november 2021 gick Miljöpartiet i opposition.',
    ]);
  });
  it('can be limited to some parties', () => {
    expect(roleChangeSentences(term, ['S', 'L'])).toEqual([
      'Den 7 juli 2021 gick Liberalerna i opposition.',
    ]);
  });
  it('words the other roles', () => {
    const t = {
      roles: { M: 'opposition', KD: 'opposition', SD: 'opposition' },
      role_changes: [
        { date: '2023-01-01', party: 'M', role: 'government' },
        { date: '2023-02-01', party: 'KD', role: 'support' },
        { date: '2023-02-01', party: 'SD', role: 'support' },
      ],
    } as const;
    expect(roleChangeSentences(t)).toEqual([
      'Den 1 januari 2023 gick Moderaterna in i regeringen.',
      'Den 1 februari 2023 blev Sverigedemokraterna och Kristdemokraterna stödpartier.',
    ]);
  });
  it('is empty for a term without changes', () => {
    expect(roleChangeSentences(plain)).toEqual([]);
    expect(roleChangeSentences({ roles: {} })).toEqual([]);
  });
});

describe('term records', () => {
  const read = (id: string) =>
    termSchema.parse(
      JSON.parse(readFileSync(new URL(`../data/${id}/term.json`, import.meta.url), 'utf8')),
    );
  it('2022-2026 and 2026-2030 have no role changes, so their pages render as before', () => {
    for (const id of ['2022-2026', '2026-2030']) expect(roleChangeSentences(read(id))).toEqual([]);
  });
  it('2018-2022 renders its recorded changes', () => {
    expect(roleChangeSentences(read('2018-2022')).length).toBeGreaterThan(0);
  });
});
