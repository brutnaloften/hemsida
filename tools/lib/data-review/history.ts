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
 *   live every time (`isPairRejected`/`blockedDokIds`). EXPIRY IS WHOLE-ENTRY, not per pair (code
 *   review round 1 on this bead): a revert that rejects a `bet` together with the `prop`/`dir` it
 *   cites was rejected for ONE reason (the bet was still `planerat`), so once that bet's live
 *   "decided" status changes, the WHOLE entry stops blocking — including its non-`bet` pairs, which
 *   this bead's checks never track a live status for on their own and so would otherwise block
 *   forever. Concretely: an entry expires once ANY of its `rejected_pairs` has a defined
 *   `decided_at_rejection` whose live counterpart (via the caller's `currentlyDecidedOf` lookup) is
 *   now known and different, or when `termEnded` is true (the other explicit expiry signal).
 *   `active` itself is maintained separately (`markExpiredEntries` below) purely for readability of
 *   the file on disk / an audit trail ("this entry is known stale as of <date>"); it is NOT consulted
 *   by `isPairRejected`/`blockedDokIds`, so a caller that never calls `markExpiredEntries` still gets
 *   correct (re-evaluated-live) blocking behaviour.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { writeJsonAtomic } from '../json.ts';
import {
  findingCategorySchema,
  findingSchema,
  type Finding,
  type FindingCategory,
} from './types.ts';

const isoDate = /^\d{4}-\d{2}-\d{2}$/;

/** What produced this entry. `reviewer_revert` and `reviewer_retry` (epic hemsida-rbfg, design R-6a)
 * are written by `./revert.ts`; `pipeline` and `manual` are reserved so a later bead can record a
 * plain pipeline verdict transition or a hand edit in the same store, per the bead's own "reusable
 * beyond this epic" framing, without a schema change. */
export const HISTORY_ENTRY_SOURCES = [
  'reviewer_revert',
  'reviewer_retry',
  'pipeline',
  'manual',
] as const;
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
  /** `reviewer_retry` only (epic hemsida-rbfg, design R-6a): the 1-based attempt that was accepted. */
  attempt: z.number().int().min(1).optional(),
  /** `reviewer_retry` only: the first pass's own hard findings this retry was re-grounded against
   * (design R-6a), so a human reading the history later can see what the independent objection was,
   * not just that a retry happened. */
  original_findings: z.array(findingSchema).optional(),
  /** `reviewer_retry` only: what the pipeline run originally proposed for this promise, before any
   * retry — never equal to `to_verdict` by construction (a retry result identical to head is never
   * accepted, see `./retry.ts`'s `same_as_head` outcome), so a reader can tell this verdict is a
   * re-grounded, more conservative revision of head, not an equal first-pass approval (design R-6). */
  head_verdict: z.string().min(1).optional(),
  /** `reviewer_revert` only (design R-6b): how many re-grounding attempts ran before this file fell
   * back to a plain revert, when it was retry-eligible at all. Absent for a file that was never
   * retry-eligible. */
  retry_attempts: z.number().int().min(0).optional(),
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

export interface ExpiryOptions {
  /** Live "decided" status lookup (bet only in practice; see this module's own doc comment), given
   * a `dok_id`. Returns `undefined` when not known/not tracked (never treated as "confirmed not
   * decided" — a missing/unfetched document's status is UNKNOWN, not `false`, so it never
   * mistakenly expires an entry on its own). */
  currentlyDecidedOf?: (dokId: string) => boolean | undefined;
  /** The term this history belongs to is over: every entry expires, pairs or not. */
  termEnded?: boolean;
}

/** Whole-entry expiry (this module's own doc comment): true once ANY of `entry.rejected_pairs` has
 * a defined `decided_at_rejection` whose live counterpart is now known (via `currentlyDecidedOf`)
 * and different, or `termEnded` is true. */
function isEntryExpired(entry: VerdictHistoryEntry, opts: ExpiryOptions): boolean {
  if (opts.termEnded) return true;
  const currentlyDecidedOf = opts.currentlyDecidedOf ?? (() => undefined);
  return entry.rejected_pairs.some((pair) => {
    if (pair.decided_at_rejection === undefined) return false;
    const current = currentlyDecidedOf(pair.dok_id);
    return current !== undefined && current !== pair.decided_at_rejection;
  });
}

/**
 * Every `dok_id` currently blocked from being re-proposed for `promiseId`, per the history
 * (hemsida-bss6.9 AC2/AC3): the union of `rejected_pairs` across every non-expired entry for
 * `promiseId` (see `isEntryExpired` for what "expired" means — whole-entry, not per pair).
 */
export function blockedDokIds(
  history: VerdictHistoryFile,
  promiseId: string,
  opts: ExpiryOptions = {},
): Set<string> {
  const out = new Set<string>();
  for (const entry of history.entries) {
    if (entry.id !== promiseId) continue;
    if (isEntryExpired(entry, opts)) continue;
    for (const pair of entry.rejected_pairs) out.add(pair.dok_id);
  }
  return out;
}

/** Whether `(promiseId, dokId)` is currently blocked — `blockedDokIds(...).has(dokId)`, kept as its
 * own entry point for a single-pair check (`tools/apply-links.ts`'s own `dropRejectedPairs`, before
 * the fuller `blockedDokIds`-based fix also closed the `decidedBy`/sfs loophole; both are correct,
 * `blockedDokIds` is just the one a caller that needs the whole set should prefer). */
export function isPairRejected(
  history: VerdictHistoryFile,
  promiseId: string,
  dokId: string,
  opts: ExpiryOptions = {},
): boolean {
  return blockedDokIds(history, promiseId, opts).has(dokId);
}

/**
 * Pure: returns a copy of `history` with `active` set to `false` on every entry `isEntryExpired`
 * now treats as stale. Never deletes anything (this module's own "keep for audit" design);
 * maintained separately from the live re-evaluation `blockedDokIds`/`isPairRejected` already do,
 * purely so the file on disk also reflects which entries are known stale.
 */
export function markExpiredEntries(
  history: VerdictHistoryFile,
  opts: ExpiryOptions,
): VerdictHistoryFile {
  const entries = history.entries.map((entry) =>
    entry.active && isEntryExpired(entry, opts) ? { ...entry, active: false } : entry,
  );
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
  /** How many re-grounding attempts ran before this revert (design R-6b), when this file was
   * retry-eligible at all; omit for a file that was never retry-eligible. */
  retryAttempts?: number;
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
    retry_attempts: input.retryAttempts,
  });
}

/** Builds one `reviewer_retry` entry (`source: 'reviewer_retry'`, `active: true`) — epic
 * hemsida-rbfg, design R-6a: a re-grounded, independently-re-reviewed candidate that was ACCEPTED
 * and committed (`--retry-mode on`), never a candidate that failed and fell back to a plain revert
 * (`buildReviewerRevertEntry` with `retryAttempts` covers that case). `rejectedPairs` are the
 * documents this candidate dropped relative to head — the SAME rejection-memory mechanism
 * `buildReviewerRevertEntry`'s entries already give `isPairRejected`/`blockedDokIds` (which do not
 * branch on `source`), so a later pipeline run does not re-add a document this retry's blind review
 * already found unsupportable. */
export function buildReviewerRetryEntry(input: {
  id: string;
  date: string;
  attempt: number;
  fromVerdict?: string;
  toVerdict?: string;
  headVerdict?: string;
  rejectedPairs: readonly RejectedPair[];
  originalFindings: readonly Finding[];
  reason: string;
  categories: readonly FindingCategory[];
  prNumber?: number;
}): VerdictHistoryEntry {
  return verdictHistoryEntrySchema.parse({
    id: input.id,
    date: input.date,
    source: 'reviewer_retry',
    from_verdict: input.fromVerdict,
    to_verdict: input.toVerdict,
    head_verdict: input.headVerdict,
    rejected_pairs: input.rejectedPairs,
    original_findings: input.originalFindings,
    attempt: input.attempt,
    reason: input.reason,
    categories: [...new Set(input.categories)],
    pr_number: input.prNumber,
    active: true,
  });
}
