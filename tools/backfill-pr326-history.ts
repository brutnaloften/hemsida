/**
 * One-off backfill (hemsida-bss6.9 AC4): PR #326's two revert commits (code-reviewer round 1's
 * `0b9e88ad` "drop 30 indefensible promotions", and the round-3 follow-up `8d4db3e5` "drop the
 * remaining planned-bet (NU6) evidence") are real commits already on `main`. This script re-derives
 * every (promise, document) pair they rejected — by diffing each reverted file's pre-revert
 * (the commit's own parent) against its post-revert (the commit itself) content — and appends one
 * `reviewer_revert` verdict-history entry per file via `tools/lib/data-review/history.ts`.
 *
 * Reason/categories come from `tools/data-review-eval/pr326/labels.json` (hemsida-bss6.4's eval
 * fixture), keyed by promise id; every one of the 32 reverted ids has an `expected: 'indefensible'`
 * row there with a non-empty `categories` list (checked below — this script refuses to run if that
 * ever stops being true, rather than silently falling back to a vague reason for a real file).
 *
 * `decided_at_rejection` is set explicitly to `false` for a `bet` pair on an entry whose categories
 * include `planned_not_decided` (hemsida-bss6.9 review round 1: the real revert commits say so
 * themselves, e.g. "six rest on betänkanden still marked 'planerat'") — reading TODAY's cached XML
 * instead would be wrong here, since the cache may since have been refreshed to "decided" (months
 * after the original rejection), which is not what was true AT REJECTION TIME. Every other pair
 * (not a bet, or a bet rejected for a different reason) is left `undefined`: per
 * `./lib/data-review/history.ts`'s own documented default, an entry with no recorded status blocks
 * indefinitely rather than expiring — the conservative choice when the live status at rejection
 * time genuinely is not known.
 *
 * Usage: node --experimental-strip-types tools/backfill-pr326-history.ts [--root <repo>] [--dry-run]
 * Idempotent in effect (not in file bytes): re-running appends duplicate entries, so this is meant
 * to be run exactly once against a clean history file — checked by the one-time guard below.
 */
import { parseArgs } from 'node:util';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  appendVerdictHistoryEntries,
  buildReviewerRevertEntry,
  loadVerdictHistory,
  type RejectedPair,
  type VerdictHistoryEntry,
} from './lib/data-review/history.ts';
import { findingCategorySchema, type FindingCategory } from './lib/data-review/types.ts';
import { gitAt, parseNameList } from './lib/pr.ts';
import { loadJson } from './lib/json.ts';

const { values } = parseArgs({
  options: {
    root: { type: 'string', default: resolve(dirname(fileURLToPath(import.meta.url)), '..') },
    'dry-run': { type: 'boolean', default: false },
  },
});
const root = resolve(values.root!);
const term = '2026-2030';

/** The two real revert commits on `main` this backfill is sourced from (see module doc comment). */
const REVERT_COMMITS = [
  { sha: '0b9e88ad', date: '2026-12-04' },
  { sha: '8d4db3e5', date: '2026-12-04' },
] as const;

const labels = loadJson(resolve(root, 'tools/data-review-eval/pr326/labels.json')) as readonly {
  id: string;
  expected: string;
  categories: readonly string[];
}[];
const labelsById = new Map(labels.map((l) => [l.id, l]));

/**
 * A loose (NOT `promiseSchema`-validated) read of a promise file at a given ref. Several of these
 * historical PRE-revert files fail TODAY's schema — e.g. `checkVerdictEvidence`'s
 * "cannot rest on budget-bill appropriation chapters alone" rule, added after PR #326 was reviewed
 * — by construction: an indefensible promotion is exactly the kind of thing that rule exists to
 * catch. Parsing strictly would make this backfill unable to see the very promotions it exists to
 * record, so this only reads the two fields it actually needs. */
interface LoosePromise {
  verdict?: { value?: string };
  evidence?: readonly { kind?: string; dok_id?: string; designation?: string }[];
}

function promiseAtCommit(sha: string, path: string): LoosePromise | undefined {
  try {
    return JSON.parse(gitAt(root, 'show', `${sha}:${path}`)) as LoosePromise;
  } catch {
    return undefined;
  }
}

/** Same idea as `./lib/data-review/revert.ts`'s `rejectedPairsFromDiff`, but against the loose,
 * unvalidated shape above instead of a `PromiseRecord` (see `LoosePromise`'s own comment on why).
 * `categories` is this entry's own finding categories (not per-pair — this eval fixture only
 * records categories for the file as a whole): when they include `planned_not_decided`, a `bet`
 * pair is recorded `decided_at_rejection: false` (see this module's own doc comment on why that is
 * safe to assert here but reading today's cache would not be). */
function rejectedPairsFromLooseDiff(
  base: LoosePromise | undefined,
  head: LoosePromise | undefined,
  categories: readonly FindingCategory[],
): RejectedPair[] {
  const baseDokIds = new Set(
    (base?.evidence ?? []).map((e) => e.dok_id).filter((id): id is string => !!id),
  );
  const wasPlannedNotDecided = categories.includes('planned_not_decided');
  return (head?.evidence ?? [])
    .filter((e) => e.dok_id && !baseDokIds.has(e.dok_id))
    .map((e) => ({
      dok_id: e.dok_id!,
      designation: e.designation,
      decided_at_rejection: wasPlannedNotDecided && e.kind === 'bet' ? false : undefined,
    }));
}

const entries: VerdictHistoryEntry[] = [];
for (const { sha, date } of REVERT_COMMITS) {
  const changedPaths = parseNameList(
    gitAt(root, 'show', '--name-only', '--format=', sha, '--', `src/data/${term}/promises/`),
  );
  for (const path of changedPaths) {
    const id = path
      .split('/')
      .pop()!
      .replace(/\.json$/, '');
    const head = promiseAtCommit(`${sha}^`, path); // pre-revert content
    const base = promiseAtCommit(sha, path); // post-revert (restored) content
    const label = labelsById.get(id);
    if (!label || label.expected !== 'indefensible' || label.categories.length === 0) {
      throw new Error(
        `backfill-pr326-history: ${id} (reverted by ${sha}) has no usable ` +
          `tools/data-review-eval/pr326/labels.json entry (expected 'indefensible' with >=1 ` +
          `category) — refusing to guess a reason for a real revert`,
      );
    }
    const categories = label.categories.map((c) => findingCategorySchema.parse(c));
    entries.push(
      buildReviewerRevertEntry({
        id,
        date,
        fromVerdict: head?.verdict?.value,
        toVerdict: base?.verdict?.value,
        rejectedPairs: rejectedPairsFromLooseDiff(base, head, categories),
        reason: `PR #326 code-reviewer revert (${sha}): ${categoryReason(categories)}`,
        categories,
        prNumber: 326,
      }),
    );
  }
}

function categoryReason(categories: readonly FindingCategory[]): string {
  return categories.join(', ');
}

const already = loadVerdictHistory(root, term);
const alreadyBackfilled = already.entries.some((e) => e.pr_number === 326);
if (alreadyBackfilled) {
  throw new Error(
    `backfill-pr326-history: src/data/${term}/verdict-history.json already has an entry with ` +
      `pr_number 326 — refusing to append a duplicate backfill; delete the existing PR #326 ` +
      `entries first if this really needs to be re-run`,
  );
}

console.log(
  `${values['dry-run'] ? '[dry-run] ' : ''}backfilling ${entries.length} entries for PR #326`,
);
for (const e of entries) {
  console.log(`  ${e.id}: ${e.from_verdict} -> ${e.to_verdict} [${e.categories.join(', ')}]`);
}
if (!values['dry-run']) {
  appendVerdictHistoryEntries(root, term, entries);
  console.log(`wrote src/data/${term}/verdict-history.json`);
}
