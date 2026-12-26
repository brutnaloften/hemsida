import { describe, expect, it } from 'vitest';
import { buildRecentChanges, groupByDate } from './recent-changes';

const p = (id: string, value: string, date: string, history: string[]) =>
  ({
    id,
    title: `Löfte ${id}`,
    parties: ['M'],
    roles: { M: 'government' },
    verdict: { value, date, history: history.map((v) => ({ value: v })) },
  }) as never;

describe('buildRecentChanges', () => {
  it('lists promises whose verdict moved, newest first, ties by id', () => {
    const out = buildRecentChanges([
      p('b', 'in_progress', '2026-12-04', ['unassessed']),
      p('c', 'fulfilled', '2026-12-10', ['in_progress']),
      p('a', 'in_progress', '2026-12-04', ['unassessed']),
    ]);
    expect(out.map((c) => c.id)).toEqual(['c', 'a', 'b']);
    expect(out[0]).toMatchObject({ from: 'in_progress', to: 'fulfilled', date: '2026-12-10' });
  });

  it("carries the promise's party roles, for the party chips", () => {
    const [c] = buildRecentChanges([p('a', 'fulfilled', '2026-12-10', ['in_progress'])]);
    expect(c.roles).toEqual({ M: 'government' });
  });

  it('uses only the latest transition', () => {
    const [c] = buildRecentChanges([
      p('a', 'fulfilled', '2026-12-10', ['unassessed', 'in_progress']),
    ]);
    expect(c.from).toBe('in_progress');
  });

  it('skips promises with no history or an unchanged value', () => {
    expect(
      buildRecentChanges([
        p('a', 'unassessed', '2026-11-25', []),
        p('b', 'in_progress', '2026-12-04', ['in_progress']),
      ]),
    ).toEqual([]);
  });

  it('handles an empty list', () => {
    expect(buildRecentChanges([])).toEqual([]);
  });
});

describe('groupByDate', () => {
  it('groups consecutive changes with the same date', () => {
    const changes = buildRecentChanges([
      p('a', 'in_progress', '2026-12-04', ['unassessed']),
      p('b', 'in_progress', '2026-12-04', ['unassessed']),
      p('c', 'fulfilled', '2026-12-10', ['in_progress']),
    ]);
    const groups = groupByDate(changes);
    expect(groups.map((g) => [g.date, g.changes.length])).toEqual([
      ['2026-12-10', 1],
      ['2026-12-04', 2],
    ]);
  });
});
