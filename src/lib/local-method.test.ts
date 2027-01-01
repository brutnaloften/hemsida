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

const meeting = (slug: string, date: string, kinds: string[], term = '2026-2030') =>
  ({
    level: 'kommun',
    place: slug,
    term,
    date,
    items: kinds.map((kind) => ({ kind })),
  }) as unknown as LocalMeeting;

const access = (status: 'refused' | 'robots-disallowed') => ({
  status,
  host: 'example.se',
  checked: '2026-12-31',
});

describe('localMethod', () => {
  it('lists places from their first meeting with a decision', () => {
    const result = localMethod(
      [place('b'), place('a'), place('none')],
      [
        meeting('b', '2026-12-01', ['decision']),
        meeting('b', '2026-11-01', ['motion_answer', 'election']),
        meeting('b', '2026-10-15', ['election']),
        meeting('a', '2026-11-15', ['decision']),
        meeting('a', '2022-11-15', ['decision'], '2022-2026'),
        meeting('none', '2026-10-15', ['election']),
      ],
      '2026-2030',
    );
    expect(result.covered).toEqual([
      { name: 'a', since: '2026-11-15' },
      { name: 'b', since: '2026-11-01' },
    ]);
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
