import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyRegisterPage, disagreeingActs, dueActs } from './repeals.ts';
import type { Decision } from './schema.ts';
import { matchingLaws, parseRegisterPage } from './sfs-register.ts';

// The register page of SFS 2020:32 as cached, from the search result box on.
const page = parseRegisterPage(
  readFileSync(new URL('./fixtures/sfsr-bet-2020-32.html', import.meta.url), 'utf8'),
);

const decision = (more: Partial<Decision['laws'][number]> = {}) =>
  ({
    laws: [{ sfs: '2020:32', title: 'Lag', base_sfs: '2020:32', in_force: '2020-03-01', ...more }],
  }) as Decision;

describe('a repealed act on a real register page', () => {
  it('gives the repeal date and the separate repealing act', () => {
    expect(page.base).toMatchObject({ repealed: '2024-11-01', repealedBy: '2023:802' });
    expect(page.amendments.every((a) => a.repealed === undefined)).toBe(true);
  });

  it('puts them on the laws of the store', () => {
    const [law] = matchingLaws(page, page.base.forarbeten.props[0]!, () => undefined);
    expect(law).toMatchObject({ repealed: '2024-11-01', repealed_by: '2023:802' });
  });

  it('puts them on a decision file, once', () => {
    const next = applyRegisterPage(decision(), page, { fresh: true })!;
    expect(next.laws[0]).toMatchObject({ repealed: '2024-11-01', repealed_by: '2023:802' });
    expect(applyRegisterPage(next, page, { fresh: true })).toBeNull();
  });

  it('removes a date only on a fresh page', () => {
    const open = { ...page, base: { ...page.base, repealed: undefined, repealedBy: undefined } };
    const dated = decision({ repealed: '2030-01-01' });
    expect(
      applyRegisterPage(dated, open, { fresh: false })?.laws[0]?.repealed ?? '2030-01-01',
    ).toBe('2030-01-01');
    expect(applyRegisterPage(dated, open, { fresh: true })!.laws[0]!.repealed).toBeUndefined();
  });
});

describe('dueActs', () => {
  it('takes disagreeing acts, then the never checked, then the longest unchecked', () => {
    const checked = { 'a:1': '2026-02-01', 'b:1': '2026-01-01', 'd:1': '2026-03-01' };
    expect(dueActs(['a:1', 'b:1', 'c:1', 'd:1', 'c:1'], checked, 3, ['d:1'])).toEqual([
      'd:1',
      'c:1',
      'b:1',
    ]);
  });

  it('finds acts whose files disagree on the repeal', () => {
    expect(disagreeingActs([decision(), decision({ repealed: '2024-11-01' })])).toEqual([
      '2020:32',
    ]);
    expect(disagreeingActs([decision(), decision()])).toEqual([]);
  });
});
