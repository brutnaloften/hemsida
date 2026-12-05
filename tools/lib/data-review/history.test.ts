import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  appendVerdictHistoryEntries,
  blockedDokIds,
  buildReviewerRevertEntry,
  isPairRejected,
  loadVerdictHistory,
  markExpiredEntries,
  verdictHistoryPath,
  type VerdictHistoryFile,
} from './history.ts';

/** `currentlyDecidedOf` lookup from a plain object, for test readability. */
function decidedOf(statuses: Record<string, boolean>): (dokId: string) => boolean | undefined {
  return (dokId) => statuses[dokId];
}

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tmpRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'verdict-history-'));
  tmpDirs.push(root);
  return root;
}

const entry = buildReviewerRevertEntry({
  id: 'val2026-a',
  date: '2026-12-01',
  fromVerdict: 'in_progress',
  toVerdict: 'unassessed',
  rejectedPairs: [{ dok_id: 'B1', designation: 'Bet. 1', decided_at_rejection: false }],
  reason: 'B1 is still planerat',
  categories: ['planned_not_decided'],
  prNumber: 326,
});

describe('loadVerdictHistory / appendVerdictHistoryEntries', () => {
  it('returns an empty history when no file exists yet', () => {
    const root = tmpRoot();
    expect(loadVerdictHistory(root, '2026-2030')).toEqual({ entries: [] });
  });

  it('writes a new file and returns it, Zod-validated', () => {
    const root = tmpRoot();
    mkdirSync(join(root, 'src/data/2026-2030'), { recursive: true });
    const result = appendVerdictHistoryEntries(root, '2026-2030', [entry]);
    expect(result.entries).toEqual([entry]);
    const onDisk = JSON.parse(readFileSync(verdictHistoryPath(root, '2026-2030'), 'utf8'));
    expect(onDisk.entries).toHaveLength(1);
  });

  it('appends to an existing file without dropping earlier entries', () => {
    const root = tmpRoot();
    mkdirSync(join(root, 'src/data/2026-2030'), { recursive: true });
    appendVerdictHistoryEntries(root, '2026-2030', [entry]);
    const second = buildReviewerRevertEntry({
      id: 'val2026-b',
      date: '2026-12-02',
      rejectedPairs: [],
      reason: 'other reason',
      categories: ['unit_error'],
    });
    const result = appendVerdictHistoryEntries(root, '2026-2030', [second]);
    expect(result.entries.map((e) => e.id)).toEqual(['val2026-a', 'val2026-b']);
  });

  it('is a no-op (does not create a file) when given no entries', () => {
    const root = tmpRoot();
    appendVerdictHistoryEntries(root, '2026-2030', []);
    expect(loadVerdictHistory(root, '2026-2030')).toEqual({ entries: [] });
  });
});

describe('isPairRejected', () => {
  const history: VerdictHistoryFile = { entries: [entry] };

  it('blocks a pair this promise has a matching rejected entry for', () => {
    expect(isPairRejected(history, 'val2026-a', 'B1')).toBe(true);
  });

  it('never blocks a different promise or a different document', () => {
    expect(isPairRejected(history, 'val2026-other', 'B1')).toBe(false);
    expect(isPairRejected(history, 'val2026-a', 'B2')).toBe(false);
  });

  it('expires once the document is now decided, unlike when it was rejected (AC3)', () => {
    expect(
      isPairRejected(history, 'val2026-a', 'B1', { currentlyDecidedOf: decidedOf({ B1: false }) }),
    ).toBe(true);
    expect(
      isPairRejected(history, 'val2026-a', 'B1', { currentlyDecidedOf: decidedOf({ B1: true }) }),
    ).toBe(false);
  });

  it('never expires on an UNKNOWN current status (missing cache != confirmed not decided)', () => {
    // No `currentlyDecidedOf` at all, and one that returns `undefined` for B1, must behave the
    // same: a document whose live status could not be checked this run (e.g. its cached XML is
    // missing) must never be treated as "confirmed not decided", or an entry correctly recorded as
    // decided_at_rejection: true would wrongly look expired.
    expect(isPairRejected(history, 'val2026-a', 'B1')).toBe(true);
    expect(
      isPairRejected(history, 'val2026-a', 'B1', { currentlyDecidedOf: () => undefined }),
    ).toBe(true);
  });

  it('blocks indefinitely (no decided_at_rejection known) for a backfilled/non-bet pair', () => {
    const noStatus: VerdictHistoryFile = {
      entries: [
        buildReviewerRevertEntry({
          id: 'val2026-a',
          date: '2026-12-01',
          rejectedPairs: [{ dok_id: 'P1' }],
          reason: 'backfilled, no live status recorded',
          categories: ['other_rule_violation'],
        }),
      ],
    };
    expect(
      isPairRejected(noStatus, 'val2026-a', 'P1', { currentlyDecidedOf: decidedOf({ P1: true }) }),
    ).toBe(true);
    expect(isPairRejected(noStatus, 'val2026-a', 'P1')).toBe(true);
  });

  it('never blocks once the term has ended (AC3)', () => {
    expect(isPairRejected(history, 'val2026-a', 'B1', { termEnded: true })).toBe(false);
  });
});

describe('blockedDokIds (whole-entry expiry)', () => {
  // The bead's own canonical example, generalized: a revert that rejects a `bet` (planerat at the
  // time) TOGETHER with a `prop` it cites was rejected for one reason, so once the bet is decided
  // the whole entry -- including the prop pair, whose live status this bead never tracks on its
  // own -- stops blocking.
  const mixedEntry = buildReviewerRevertEntry({
    id: 'val2026-a',
    date: '2026-12-01',
    rejectedPairs: [
      { dok_id: 'B1', designation: 'Bet. 1', decided_at_rejection: false },
      { dok_id: 'P1', designation: 'Prop. 1' }, // no live status tracked for a prop
    ],
    reason: 'B1 (and the prop it decides) is still planerat',
    categories: ['planned_not_decided'],
  });
  const history: VerdictHistoryFile = { entries: [mixedEntry] };

  it('blocks every pair in the entry while the bet is still not decided (or unknown)', () => {
    expect(blockedDokIds(history, 'val2026-a')).toEqual(new Set(['B1', 'P1']));
    expect(
      blockedDokIds(history, 'val2026-a', { currentlyDecidedOf: decidedOf({ B1: false }) }),
    ).toEqual(new Set(['B1', 'P1']));
  });

  it('unblocks BOTH pairs together once the bet is decided, even though P1 has no tracked status', () => {
    expect(
      blockedDokIds(history, 'val2026-a', { currentlyDecidedOf: decidedOf({ B1: true }) }),
    ).toEqual(new Set());
  });
});

describe('markExpiredEntries', () => {
  it('deactivates an entry whose pair has expired by decided-status change, keeps it otherwise', () => {
    const history: VerdictHistoryFile = { entries: [entry] };
    const stillBlocking = markExpiredEntries(history, {
      currentlyDecidedOf: decidedOf({ B1: false }),
    });
    expect(stillBlocking.entries[0]!.active).toBe(true);

    const nowExpired = markExpiredEntries(history, {
      currentlyDecidedOf: decidedOf({ B1: true }),
    });
    expect(nowExpired.entries[0]!.active).toBe(false);
    // Never deleted, kept for audit purposes.
    expect(nowExpired.entries[0]!.rejected_pairs).toEqual(entry.rejected_pairs);
  });

  it('deactivates everything at term end, pairs or not', () => {
    const verdictOnly: VerdictHistoryFile = {
      entries: [
        buildReviewerRevertEntry({
          id: 'val2026-a',
          date: '2026-12-01',
          rejectedPairs: [],
          reason: 'verdict-only revert',
          categories: ['other_rule_violation'],
        }),
      ],
    };
    expect(markExpiredEntries(verdictOnly, { termEnded: true }).entries[0]!.active).toBe(false);
  });

  it('leaves an already-inactive entry untouched', () => {
    const history: VerdictHistoryFile = { entries: [{ ...entry, active: false }] };
    const result = markExpiredEntries(history, { currentlyDecidedOf: decidedOf({ B1: true }) });
    expect(result.entries[0]).toEqual(history.entries[0]);
  });

  it('never expires on an unknown current status', () => {
    const history: VerdictHistoryFile = { entries: [entry] };
    const result = markExpiredEntries(history, {});
    expect(result.entries[0]!.active).toBe(true);
  });
});
