import { describe, expect, it } from 'vitest';
import {
  dataStatusLabel,
  defaultTerm,
  isTermEnded,
  partyRole,
  sortTerms,
  termOfFilePath,
  termPagePath,
  navTermHrefs,
} from './terms';

describe('termOfFilePath', () => {
  it('reads the term from a promise file path', () => {
    expect(termOfFilePath('src/data/2022-2026/promises/x.json')).toBe('2022-2026');
    expect(termOfFilePath('src/data/sources/x.json')).toBeUndefined();
  });
});

describe('defaultTerm', () => {
  it('is the latest term with data', () => {
    expect(
      defaultTerm([
        { id: '2026-2030', promiseCount: 0 },
        { id: '2022-2026', promiseCount: 5 },
      ]),
    ).toBe('2022-2026');
  });
  it('prefers the latest published term over a newer one with data', () => {
    expect(
      defaultTerm([
        { id: '2026-2030', promiseCount: 40 },
        { id: '2022-2026', promiseCount: 5, published: true },
      ]),
    ).toBe('2022-2026');
    expect(
      defaultTerm([
        { id: '2026-2030', promiseCount: 40, published: true },
        { id: '2022-2026', promiseCount: 5, published: true },
      ]),
    ).toBe('2026-2030');
  });
  it('falls back to the latest term when none has data', () => {
    expect(defaultTerm([{ id: '2022-2026', promiseCount: 0 }])).toBe('2022-2026');
  });
  it('throws without terms', () => {
    expect(() => defaultTerm([])).toThrow();
  });
});

describe('isTermEnded', () => {
  it('is true once a later term with a formed government exists', () => {
    const terms = [
      { id: '2022-2026', promiseCount: 5 },
      { id: '2026-2030', promiseCount: 10, rolesPending: false },
    ];
    expect(isTermEnded(terms[0], terms)).toBe(true);
    expect(isTermEnded(terms[1], terms)).toBe(false);
  });
  it('is false while the next term still awaits government formation', () => {
    const terms = [
      { id: '2022-2026', promiseCount: 5 },
      { id: '2026-2030', promiseCount: 0, rolesPending: true },
    ];
    expect(isTermEnded(terms[0], terms)).toBe(false);
  });
  it('is false for the latest term', () => {
    expect(isTermEnded({ id: 'a' }, [{ id: 'a', promiseCount: 1 }])).toBe(false);
  });
});

describe('labels and paths', () => {
  it('labels data status', () => {
    const noOthers = [{ id: 'a', promiseCount: 1 }];
    expect(dataStatusLabel({ id: 'a', promiseCount: 1 }, noOthers)).toBe('Pågående mandatperiod');
    expect(dataStatusLabel({ id: 'a', promiseCount: 0 }, noOthers)).toBe('Insamling pågår');
    expect(dataStatusLabel({ id: 'a', promiseCount: 3, complete: false }, noOthers)).toBe(
      'Pågående mandatperiod',
    );
    // Fully reviewed but still running: nothing says the term is over.
    expect(dataStatusLabel({ id: 'a', promiseCount: 3, complete: true }, noOthers)).toBe(
      'Alla löften genomgångna',
    );
  });
  it('labels an ended term regardless of completeness', () => {
    const terms = [
      { id: '2022-2026', promiseCount: 5, complete: true },
      { id: '2026-2030', promiseCount: 10, rolesPending: false },
    ];
    expect(dataStatusLabel(terms[0], terms)).toBe('Mandatperioden slut');
    const incomplete = [
      { id: '2022-2026', promiseCount: 5, complete: false },
      { id: '2026-2030', promiseCount: 10, rolesPending: false },
    ];
    expect(dataStatusLabel(incomplete[0], incomplete)).toBe('Mandatperioden slut');
  });
  it('labels the active term without data collected yet, even when superseded', () => {
    const terms = [
      { id: '2022-2026', promiseCount: 0 },
      { id: '2026-2030', promiseCount: 10, rolesPending: false },
    ];
    expect(dataStatusLabel(terms[0], terms)).toBe('Insamling pågår');
  });
  it('builds term-scoped paths', () => {
    expect(termPagePath('start', '2022-2026')).toBe('2022-2026/');
    expect(termPagePath('partier', '2022-2026')).toBe('2022-2026/partier/');
    expect(termPagePath('senaste', '2022-2026')).toBe('2022-2026/senaste/');
    expect(termPagePath('facit', '2022-2026')).toBe('2022-2026/facit/');
    expect(termPagePath('partyFacit', '2022-2026', 'MP')).toBe('2022-2026/facit/mp/');
    expect(termPagePath('party', '2022-2026', 'M')).toBe('2022-2026/partier/m/');
    expect(termPagePath('lofter', '2022-2026')).toBe('2022-2026/lofter/');
    expect(termPagePath('agreement', '2022-2026', 'tidoavtalet')).toBe(
      '2022-2026/overenskommelse/tidoavtalet/',
    );
  });
  it('sorts terms and reads roles', () => {
    expect(sortTerms([{ id: '2026-2030' }, { id: '2022-2026' }]).map((t) => t.id)).toEqual([
      '2022-2026',
      '2026-2030',
    ]);
    expect(partyRole({ roles: { M: 'government' } as never }, 'M')).toBe('government');
  });
});

describe('partyRole for a pending term', () => {
  it('returns undefined, not a default role', () => {
    expect(partyRole({ roles: {} }, 'S')).toBeUndefined();
  });
});

describe('navTermHrefs', () => {
  it('links to the page term', () => {
    expect(navTermHrefs('/', '2022-2026', '2026-2030')).toEqual({
      start: '/2022-2026/',
      partier: '/2022-2026/partier/',
      lofter: '/2022-2026/lofter/',
      beslut: '/2022-2026/beslut/',
    });
  });

  it('falls back to the default term without a page term', () => {
    expect(navTermHrefs('/x/', undefined, '2026-2030')).toEqual({
      start: '/x/',
      partier: '/x/2026-2030/partier/',
      lofter: '/x/2026-2030/lofter/',
      beslut: '/x/2026-2030/beslut/',
    });
  });
});
