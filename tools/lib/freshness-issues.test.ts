import { describe, expect, it } from 'vitest';
import { issueBody, issueDatasetId, issueTitle, planActions } from './freshness-issues.ts';

const today = '2026-11-01';
const stale = { id: 'riksdag-2022-2026', stale: true, reason: 'never ingested' };
const fresh = { id: 'budget', stale: false, reason: 'up to date' };

describe('planActions', () => {
  it('creates an issue for a stale dataset without one', () => {
    const [a] = planActions([stale], [], today);
    expect(a).toMatchObject({ type: 'create', title: issueTitle(stale.id) });
  });

  it('does nothing when the open issue is already up to date', () => {
    const open = [{ number: 3, title: issueTitle(stale.id), body: issueBody(stale) }];
    expect(planActions([stale], open, today)).toEqual([]);
  });

  it('updates when the reason changed', () => {
    const body = issueBody({ ...stale, reason: 'latest period 2024, expected 2025' });
    const open = [{ number: 3, title: issueTitle(stale.id), body }];
    expect(planActions([stale], open, today)).toMatchObject([{ type: 'update', number: 3 }]);
  });

  it('does not update when only the age and the run date changed', () => {
    const aged = (days: number) => ({
      ...stale,
      reason: `last fetched 2026-09-01, ${days} days ago (max 30)`,
    });
    const open = [{ number: 3, title: issueTitle(stale.id), body: issueBody(aged(61)) }];
    expect(planActions([aged(68)], open, '2026-11-08')).toEqual([]);
  });

  it('closes the issue of a dataset that is no longer tracked', () => {
    const open = [{ number: 6, title: issueTitle('gone'), body: '' }];
    expect(planActions([fresh], open, today)).toMatchObject([
      { type: 'close', id: 'gone', number: 6 },
    ]);
  });

  it('matches by title when the marker is missing', () => {
    const open = [{ number: 4, title: issueTitle(stale.id), body: 'hand edited' }];
    expect(planActions([stale], open, today)).toMatchObject([{ type: 'update', number: 4 }]);
  });

  it('closes the issue when the dataset is fresh', () => {
    const open = [{ number: 5, title: issueTitle('budget'), body: issueBody(fresh) }];
    expect(planActions([fresh], open, today)).toMatchObject([{ type: 'close', number: 5 }]);
  });

  it('collapses duplicates onto the oldest issue', () => {
    const body = issueBody(stale);
    const open = [
      { number: 9, title: issueTitle(stale.id), body },
      { number: 7, title: issueTitle(stale.id), body },
    ];
    expect(planActions([stale], open, today)).toMatchObject([{ type: 'close', number: 9 }]);
  });

  it('ignores unrelated issues', () => {
    const open = [{ number: 1, title: 'Something else', body: '' }];
    expect(issueDatasetId(open[0])).toBeUndefined();
    expect(planActions([fresh], open, today)).toEqual([]);
  });
});
