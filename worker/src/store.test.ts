import { describe, expect, it } from 'vitest';
import { MemoryKv, SubmissionStoreLogic, MAX_REPLIES, REPLY_RECORD_DAYS } from './store.ts';

const T0 = Date.parse('2026-12-25T12:00:00Z');
const DAY = 86_400_000;
const limits = { perIpPerMinute: 3, perIpPerDay: 5, globalPerDay: 20 };

function store() {
  const kv = new MemoryKv();
  return { kv, logic: new SubmissionStoreLogic(kv) };
}

describe('SubmissionStoreLogic', () => {
  it('counts per UTC day, so a new day starts fresh', async () => {
    const { logic } = store();
    const lim = { ...limits, perIpPerDay: 1 };
    const a = await logic.reserve({
      nowMs: T0,
      ipHash: 'h',
      turnstileHash: 't1',
      dupHash: 'd1',
      limits: lim,
    });
    expect(a.ok).toBe(true);
    const b = await logic.reserve({
      nowMs: T0 + 120_000,
      ipHash: 'h',
      turnstileHash: 't2',
      dupHash: 'd2',
      limits: lim,
    });
    expect(b).toEqual({ ok: false, error: 'ip_daily_limit' });
    const c = await logic.reserve({
      nowMs: T0 + DAY,
      ipHash: 'h',
      turnstileHash: 't3',
      dupHash: 'd3',
      limits: lim,
    });
    expect(c.ok).toBe(true);
  });

  it('a refused reservation records nothing', async () => {
    const { kv, logic } = store();
    await logic.reserve({ nowMs: T0, ipHash: 'h', turnstileHash: 't1', dupHash: 'd1', limits });
    const before = JSON.stringify([...kv.map]);
    await logic.reserve({ nowMs: T0, ipHash: 'h', turnstileHash: 't2', dupHash: 'd1', limits });
    expect(JSON.stringify([...kv.map])).toBe(before);
  });

  it('refuses a second follow-up while one is in flight, and frees it after a timeout', async () => {
    const { logic } = store();
    await logic.createReplyRecord({ tokenKey: 'k', issue: 1, kind: 'evidence', nowMs: T0 });
    expect(await logic.beginFollowup({ tokenKey: 'k', kind: 'reply', nowMs: T0 })).toBe('ok');
    expect(await logic.beginFollowup({ tokenKey: 'k', kind: 'reply', nowMs: T0 })).toBe('busy');
    expect(
      await logic.beginFollowup({ tokenKey: 'k', kind: 'reply', nowMs: T0 + 3 * 60_000 }),
    ).toBe('ok');
    expect((await logic.getReplyRecord('k', T0))!.replies).toBe(MAX_REPLIES);
    expect(
      await logic.beginFollowup({ tokenKey: 'k', kind: 'reply', nowMs: T0 + 10 * 60_000 }),
    ).toBe('limit');
    // Retries have their own count.
    expect(
      await logic.beginFollowup({ tokenKey: 'k', kind: 'retry', nowMs: T0 + 10 * 60_000 }),
    ).toBe('ok');
    expect(await logic.beginFollowup({ tokenKey: 'nope', kind: 'reply', nowMs: T0 })).toBe(
      'not_found',
    );
  });

  it('a withdrawn record allows no follow-up', async () => {
    const { logic } = store();
    await logic.createReplyRecord({ tokenKey: 'k', issue: 7, kind: 'evidence', nowMs: T0 });
    expect(await logic.markWithdrawn({ tokenKey: 'k', nowMs: T0 })).toEqual([7]);
    expect(await logic.beginFollowup({ tokenKey: 'k', kind: 'reply', nowMs: T0 })).toBe(
      'withdrawn',
    );
    expect(await logic.getIssueInfo(7, T0)).toMatchObject({ withdrawn: true });
  });

  it('purges counters and used tokens after two days and reply records after a year', async () => {
    const { kv, logic } = store();
    await logic.reserve({ nowMs: T0, ipHash: 'h', turnstileHash: 't', dupHash: 'd', limits });
    await logic.createReplyRecord({ tokenKey: 'k', issue: 1, kind: 'evidence', nowMs: T0 });
    await logic.completeFollowup({ tokenKey: 'k', previousIssue: 1, newIssue: 2, nowMs: T0 });
    expect(await logic.purge(T0 + DAY)).toBe(0);
    await logic.purge(T0 + 2 * DAY);
    expect([...kv.map.keys()].sort()).toEqual(['iss:1', 'iss:2', 'tok:k']);
    await logic.purge(T0 + REPLY_RECORD_DAYS * DAY);
    expect([...kv.map.keys()]).toEqual([]);
    expect(await logic.getReplyRecord('k', T0 + REPLY_RECORD_DAYS * DAY)).toBeNull();
  });

  // The privacy page promises deletion within three days, with the alarm running once a day.
  it('keeps no counter or hash for three days, whenever the daily alarm falls', async () => {
    for (const offset of [0, DAY / 2, DAY - 1]) {
      const { kv, logic } = store();
      const at = Date.UTC(2026, 9, 1) + offset;
      await logic.reserve({ nowMs: at, ipHash: 'h', turnstileHash: 't', dupHash: 'd', limits });
      for (const alarm of [at + DAY - 1, at + 2 * DAY - 1, at + 3 * DAY - 1]) {
        await logic.purge(alarm);
      }
      expect([...kv.map.keys()]).toEqual([]);
    }
  });
});
