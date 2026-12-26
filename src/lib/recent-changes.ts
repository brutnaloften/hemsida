/**
 * "Recently changed" feed: promises whose verdict moved to a new value, newest first.
 *
 * Pure functions over the promise records, so they can be tested without Astro. A change is the
 * latest transition of a promise: its current verdict value differs from the last entry of its
 * `verdict.history`. Promises with no history, or whose latest history entry has the same value
 * (a re-written reasoning, not a new verdict), are not changes.
 */
import type { ROLES, VERDICTS } from '@/schema/promise';

type VerdictValue = (typeof VERDICTS)[number];
type Role = (typeof ROLES)[number];

export interface RecentChange {
  id: string;
  title: string;
  parties: string[];
  /** The promise's own party roles; a party is missing while its role is pending. */
  roles: Partial<Record<string, Role>>;
  from: VerdictValue;
  to: VerdictValue;
  /** ISO date of the current verdict. */
  date: string;
}

interface PromiseLike {
  id: string;
  title: string;
  parties: readonly string[];
  roles: Readonly<Partial<Record<string, Role>>>;
  verdict: {
    value: VerdictValue;
    date: string;
    history: readonly { value: VerdictValue }[];
  };
}

/** Every verdict change, newest first (ties broken by id so the build is deterministic). */
export function buildRecentChanges(promises: readonly PromiseLike[]): RecentChange[] {
  const changes: RecentChange[] = [];
  for (const p of promises) {
    const previous = p.verdict.history.at(-1);
    if (!previous || previous.value === p.verdict.value) continue;
    changes.push({
      id: p.id,
      title: p.title,
      parties: [...p.parties],
      roles: { ...p.roles },
      from: previous.value,
      to: p.verdict.value,
      date: p.verdict.date,
    });
  }
  return changes.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
}

/** Groups already-sorted changes by date, keeping the newest-first order. */
export function groupByDate(
  changes: readonly RecentChange[],
): { date: string; changes: RecentChange[] }[] {
  const groups: { date: string; changes: RecentChange[] }[] = [];
  for (const c of changes) {
    const last = groups.at(-1);
    if (last?.date === c.date) last.changes.push(c);
    else groups.push({ date: c.date, changes: [c] });
  }
  return groups;
}
