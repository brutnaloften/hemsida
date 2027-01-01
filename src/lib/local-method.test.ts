import { describe, expect, it } from 'vitest';
import type { LocalMeeting } from '../schema/local-meeting';
import type { Place } from '../schema/place';
import { localMethod } from './local-method';

const place = (slug: string, extra: Partial<Place> = {}) =>
  ({
    level: 'kommun',
    slug,
    name: slug,
    officialName: `Region ${slug}`,
    terms: {},
    ...extra,
  }) as Place;

const meeting = (slug: string, date: string, items: [string, string][], term = '2026-2030') =>
  ({
    level: 'kommun',
    place: slug,
    term,
    date,
    items: items.map(([kind, method]) => ({ kind, method })),
  }) as unknown as LocalMeeting;

const access = (status: 'refused' | 'robots-disallowed') => ({
  status,
  host: 'example.se',
  checked: '2026-12-31',
});

describe('localMethod', () => {
  it('lists places from their first meeting with a decision and counts the votes', () => {
    const result = localMethod(
      [place('b'), place('a'), place('none')],
      [
        meeting('b', '2026-12-01', [['decision', 'vote']]),
        meeting('b', '2026-11-01', [
          ['motion_answer', 'no_vote'],
          ['election', 'vote'],
        ]),
        meeting('b', '2026-10-15', [['election', 'vote']]),
        meeting('a', '2026-11-15', [['decision', 'not_stated']]),
        meeting('a', '2022-11-15', [['decision', 'vote']], '2022-2026'),
        meeting('none', '2026-10-15', [['election', 'not_stated']]),
      ],
      '2026-2030',
    );
    expect(result.covered).toEqual([
      { name: 'a', since: '2026-11-15' },
      { name: 'b', since: '2026-11-01' },
    ]);
    expect(result.decisions).toBe(3);
    expect(result.voted).toBe(1);
  });

  it('keeps the two kinds of marked places apart', () => {
    const result = localMethod(
      [
        place('skane', { level: 'region', access: access('refused') }),
        place('uppsala', { level: 'region', access: access('robots-disallowed') }),
        place('kalmar', { access: access('robots-disallowed') }),
        place('open'),
      ],
      [],
      '2026-2030',
    );
    expect(result.refused).toEqual(['Region skane']);
    expect(result.disallowed).toEqual([
      { level: 'region', names: ['Region uppsala'] },
      { level: 'kommun', names: ['kalmar'] },
    ]);
    expect(result.covered).toEqual([]);
  });
});
