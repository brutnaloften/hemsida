/**
 * Per-term verdict history (epic hemsida-bss6, hemsida-bss6.9; re-scoped 2026-12-04 from a narrow
 * rejection-only list to a GENERAL verdict-history store — see that bead's description for the
 * user's own framing: "anything that has happened on a promise verdict should have some sort of
 * history, so it's remembered. Not necessarily as a rejection list, but as a history. It doesn't
 * necessarily need to be shown in the UI.").
 *
 * DESIGN DECISIONS (left to the implementer by the bead, recorded here):
 *
 * - WHERE IT LIVES: one committed file per term, `src/data/<term>/verdict-history.json`
 *   (`verdictHistoryPath` below), not a `tools/out`-style gitignored store. The history has to
 *   survive across separate pipeline/CI runs (apply-links on a LATER run must see what an EARLIER
 *   review-and-revert round rejected), so it must be tracked in git the same way
 *   `reasoning-pending.json` already is — a gitignored `tools/out` path would not be visible to a
 *   later run that only has a fresh checkout.
 * - WHO WRITES IT: only the review/revert step (`./revert.ts`'s `revertFiles`) appends entries
 *   today. The normal riksdag-incremental pipeline (`tools/riksdag-incremental.ts`,
 *   `tools/apply-links.ts`) only ever READS this file (`isPairRejected` below) — it is deliberately
 *   kept off that pipeline's own write path, so a plain pipeline run (no review involved) never
 *   touches it. `tools/lib/riksdag-incremental.ts`'s `ALLOWED_STAGING_PATTERNS` admits this one path
 *   so a revert commit CAN stage it, same as it already admits `reasoning-pending.json`.
 * - EXPIRY: an entry is never deleted (kept for audit purposes, per the bead's own lean) and its
 *   `active` flag is not required to be flipped before the blocking check itself re-evaluates expiry
 *   live every time (`isPairRejected`): a rejected pair only still blocks a later proposal while the
 *   cited document's live "decided" status matches what it was AT REJECTION TIME
 *   (`decided_at_rejection`, recorded only for documents this bead's checks can track, i.e. a `bet`
 *   whose decided status `./checks.ts`'s `isBetDecided`-style signal can report). Once that status
 *   has changed (a planned bet becomes decided) the pair no longer blocks, regardless of `active`.
 *   `active` itself is maintained separately (`markExpiredEntries` below) purely for readability of
 *   the file on disk / an audit trail ("this entry is known stale as of <date>"); it is NOT consulted
 *   by `isPairRejected`, so a caller that never calls `markExpiredEntries` still gets correct
 *   (re-evaluated-live) blocking behaviour. A document kind this bead cannot track the live status of
 *   (anything but a `bet`) has no `decided_at_rejection` and so never expires this way — it still
 *   expires at `termEnded`, the other explicit signal `isPairRejected`/`markExpiredEntries` accept.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { writeJsonAtomic } from '../json.ts';
import { findingCategorySchema, type FindingCategory } from './types.ts';

const isoDate = /^\d{4}-\d{2}-\d{2}$/;

/** What produced this entry. Only `reviewer_revert` is written today (`./revert.ts`); `pipeline` and
 * `manual` are reserved so a later bead can record a plain pipeline verdict transition or a hand
 * edit in the same store, per the bead's own "reusable beyond this epic" framing, without a schema
 * change. */
export const HISTORY_ENTRY_SOURCES = ['reviewer_revert', 'pipeline', 'manual'] as const;
export const historyEntrySourceSchema = z.enum(HISTORY_ENTRY_SOURCES);
export type HistoryEntrySource = z.infer<typeof historyEntrySourceSchema>;

/** One (promise, document) pair this entry's revert rejected. */
export const rejectedPairSchema = z.strictObject({
  dok_id: z.string().min(1),
  designation: z.string().min(1).optional(),
  /** Whether the document's live "decided" status (bet only; see `./checks.ts`'s `isDecided`-style
   * signal) was `true` at the moment this pair was rejected. Left `undefined` when not applicable
   * (not a bet) or not known (a backfilled historical entry, see `tools/backfill-pr326-history.ts`).
   * Only a defined value here ever lets `isPairRejected` treat a later status CHANGE as expiry. */
  decided_at_rejection: z.boolean().optional(),
});
export type RejectedPair = z.infer<typeof rejectedPairSchema>;

export const verdictHistoryEntrySchema = z.strictObject({
  /** Promise id (filename without `.json`). */
  id: z.string().min(1),
  date: z.string().regex(isoDate, 'expected YYYY-MM-DD'),
  source: historyEntrySourceSchema,
  from_verdict: z.string().min(1).optional(),
  to_verdict: z.string().min(1).optional(),
  /** Every (promise, document) pair this entry's revert rejected, empty when the revert was about
   * the verdict/reasoning alone with no new evidence pair to reject. */
  rejected_pairs: z.array(rejectedPairSchema),
  /** Why, in English, never a generic "per review" (AGENTS.md's own house style for a revert). */
  reason: z.string().min(1),
  categories: z.array(findingCategorySchema),
  /** The PR this entry's revert happened on, when known (absent for a local `--apply` run not yet
   * tied to a real GitHub PR). */
  pr_number: z.number().int().positive().optional(),
  /** `false` once `markExpiredEntries` has found this entry stale. Kept (never deleted) for audit
   * purposes even once inactive — see this module's own doc comment. Not consulted by
   * `isPairRejected`, which re-evaluates expiry live instead. */
  active: z.boolean(),
});
export type VerdictHistoryEntry = z.infer<typeof verdictHistoryEntrySchema>;

export const verdictHistoryFileSchema = z.strictObject({
  entries: z.array(verdictHistoryEntrySchema),
});
export type VerdictHistoryFile = z.infer<typeof verdictHistoryFileSchema>;

export const EMPTY_HISTORY: VerdictHistoryFile = { entries: [] };

/** Repo-relative path, e.g. `src/data/2026-2030/verdict-history.json`. */
export function verdictHistoryRelPath(term: string): string {
  return `src/data/${term}/verdict-history.json`;
}

export function verdictHistoryPath(root: string, term: string): string {
  return resolve(root, verdictHistoryRelPath(term));
}

/** `EMPTY_HISTORY` when the file does not exist yet (every term starts with no history). */
export function loadVerdictHistory(root: string, term: string): VerdictHistoryFile {
  const path = verdictHistoryPath(root, term);
  if (!existsSync(path)) return EMPTY_HISTORY;
  return verdictHistoryFileSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
}

/**
 * Appends `entries` to the term's history file on disk (creating it if needed) and returns the
 * merged file. Never de-duplicates or drops anything already there — every past entry is kept, per
 * this module's own "never delete, keep for audit" design.
 */
export function appendVerdictHistoryEntries(
  root: string,
  term: string,
  entries: readonly VerdictHistoryEntry[],
): VerdictHistoryFile {
  if (entries.length === 0) return loadVerdictHistory(root, term);
  const current = loadVerdictHistory(root, term);
  const next = verdictHistoryFileSchema.parse({ entries: [...current.entries, ...entries] });
  writeJsonAtomic(verdictHistoryPath(root, term), next);
  return next;
}

/**
 * Whether `(promiseId, dokId)` is currently blocked from being re-proposed, per the history
 * (hemsida-bss6.9 AC2/AC3). A pair is blocked when SOME entry for `promiseId` has a
 * `rejected_pairs` row for `dokId` whose `decided_at_rejection` either (a) is undefined (never
 * tracked / a backfilled historical entry — blocks indefinitely, the conservative default) or
 * (b) still matches `currentlyDecided`. It stops blocking once (a) `currentlyDecided` is defined
 * and differs from a defined `decided_at_rejection` (the document's status changed since
 * rejection — design's "a planerat bet becomes decided" example), or (b) `termEnded` is true (the
 * term this history belongs to is over; design's other explicit expiry signal).
 */
export function isPairRejected(
  history: VerdictHistoryFile,
  promiseId: string,
  dokId: string,
  opts: { currentlyDecided?: boolean; termEnded?: boolean } = {},
): boolean {
  if (opts.termEnded) return false;
  for (const entry of history.entries) {
    if (entry.id !== promiseId) continue;
    for (const pair of entry.rejected_pairs) {
      if (pair.dok_id !== dokId) continue;
      if (
        pair.decided_at_rejection !== undefined &&
        opts.currentlyDecided !== undefined &&
        pair.decided_at_rejection !== opts.currentlyDecided
      ) {
        continue; // expired: the document's decided status has changed since rejection
      }
      return true;
    }
  }
  return false;
}

/**
 * Pure: returns a copy of `history` with `active` set to `false` on every entry that
 * `isPairRejected`-style expiry would now treat as stale — i.e. every one of its `rejected_pairs`
 * has either expired by decided-status change (per `decidedByDokId`) or `termEnded` is true.
 * Never deletes anything (this module's own "keep for audit" design); maintained separately from
 * the live re-evaluation `isPairRejected` already does, purely so the file on disk also reflects
 * which entries are known stale. An entry with an empty `rejected_pairs` (a verdict-only revert, no
 * pair to expire) is left untouched by status-change expiry, but still deactivated at `termEnded`.
 */
export function markExpiredEntries(
  history: VerdictHistoryFile,
  opts: { decidedByDokId?: ReadonlyMap<string, boolean>; termEnded?: boolean },
): VerdictHistoryFile {
  const decidedByDokId = opts.decidedByDokId ?? new Map<string, boolean>();
  const entries = history.entries.map((entry) => {
    if (!entry.active) return entry;
    const expired = opts.termEnded
      ? true
      : entry.rejected_pairs.length > 0 &&
        entry.rejected_pairs.every((pair) => {
          if (pair.decided_at_rejection === undefined) return false;
          const current = decidedByDokId.get(pair.dok_id);
          return current !== undefined && current !== pair.decided_at_rejection;
        });
    return expired ? { ...entry, active: false } : entry;
  });
  return { entries };
}

/** Builds one `reviewer_revert` entry (`source: 'reviewer_revert'`, `active: true`). Shared by
 * `./revert.ts` and `tools/backfill-pr326-history.ts` so both construct the exact same shape. */
export function buildReviewerRevertEntry(input: {
  id: string;
  date: string;
  fromVerdict?: string;
  toVerdict?: string;
  rejectedPairs: readonly RejectedPair[];
  reason: string;
  categories: readonly FindingCategory[];
  prNumber?: number;
}): VerdictHistoryEntry {
  return verdictHistoryEntrySchema.parse({
    id: input.id,
    date: input.date,
    source: 'reviewer_revert',
    from_verdict: input.fromVerdict,
    to_verdict: input.toVerdict,
    rejected_pairs: input.rejectedPairs,
    reason: input.reason,
    categories: [...new Set(input.categories)],
    pr_number: input.prNumber,
    active: true,
  });
}
