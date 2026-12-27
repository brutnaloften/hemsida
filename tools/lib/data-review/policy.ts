/**
 * Outcome policy for the data-PR reviewer (epic hemsida-bss6, design D-7, hemsida-bss6.5): the one
 * pure function that turns a `ReviewRunReport` (`./report.ts`, written by hemsida-bss6.3's
 * `runReview`) into an action — `merge`, `revert_and_continue` or `escalate` — plus the reasons and
 * (for `revert_and_continue`) the exact plan of what to revert. `./revert.ts` carries out that plan
 * on disk; this module never touches git, the filesystem or the network, so every rule below is
 * testable without a scratch repo.
 *
 * ESCALATE (no revert commit, no merge) when ANY of (design D-7, matching
 * `.claude/skills/riksdag-pipeline-review/SKILL.md` steps 3-4, the human-run precedent this
 * replaces):
 *   - the review itself did not finish cleanly (`report.status !== 'complete'`, which already
 *     covers "any file unjudged": `runReview` only reports `status: 'complete'` when every changed
 *     promise file was judged, see `./run.ts`'s own status precedence comment);
 *   - flagged (indefensible) changed promise files are STRICTLY MORE than `escalateFraction`
 *     (default 0.5) of all changed promise files reviewed this round;
 *   - reverting every flagged file would leave zero promise changes in the PR (flagged === every
 *     reviewed promise file) — checked independently of `escalateFraction` so a caller that raises
 *     the threshold (e.g. to 1, "only escalate once literally everything is flagged") can never
 *     still auto-revert-to-empty;
 *   - there is any PR-level finding (the allow-list, `freshness.json`, `reasoning-pending.json`
 *     checks in `./checks.ts`'s `runPrChecks`);
 *   - any file the billed judge did not decide has a `hard` `other_rule_violation` finding: one
 *     from the preflight checks (an `unfulfilled`/`abandoned` transition, a verdict downgrade or a
 *     new promise file — this pipeline never does any of these automatically, so seeing one means
 *     something is off, regardless of what the revert plan would otherwise do with it). The judge's
 *     own prompt uses the same category as a catch-all for "any other rule violation", so its
 *     findings are handled like any other hard finding: the file is reverted (hemsida-5nuj);
 *   - round > 1 and this round flags a file that an earlier round of the SAME `--apply` loop already
 *     confirmed defensible (`previouslyDefensibleIds`), or a path changed on disk since the previous
 *     round outside this tool's own revert commits (`changedSincePreviousRound`) — both are signs of
 *     non-determinism or an outside edit racing the loop (design D-8).
 *
 * MERGE when nothing is flagged and nothing above fires: every reviewed promise file is
 * `defensible` and there are no PR-level findings.
 *
 * Otherwise REVERT_AND_CONTINUE: there is at least one indefensible file, but no condition above
 * forces an escalation. `revert` lists exactly the flagged files, each with the finding categories
 * seen for it and a one-line reason (the detail of its first `hard` finding, falling back to its
 * first finding of any severity) — never "per review" (AGENTS.md's own house style for a revert
 * commit; a similar, though not byte-identical, format to PR #326's own hand-written revert
 * commits).
 *
 * SURFACE, never escalate, when the PR this round is reviewing came from a pipeline run that was
 * itself partial (`opts.partialPipelineRun`, design D-7's own note: "merging a partial run is
 * allowed", hemsida-hmf2 made a partial commit safe to publish). This never changes `action` — it
 * only adds a note to `reasons` so a human reading the outcome (or hemsida-bss6.6's PR comment)
 * knows the underlying pipeline run itself did not fully finish, without this policy treating that
 * fact as a reason to stop.
 */
import type { Finding, FindingCategory } from './types.ts';
import type { FileReviewResult, ReviewRunReport } from './report.ts';

export const DEFAULT_ESCALATE_FRACTION = 0.5;
export const DEFAULT_MAX_ROUNDS = 3;

/** The literal marker `tools/lib/riksdag-incremental.ts`'s `jobSummaryLines` writes into a
 * riksdag-incremental PR's body (hemsida-hmf2) when that run committed partial progress (one or
 * more billed steps ended `budget_exceeded`/`incomplete`, but what it did finish was still safe to
 * publish). Matching on this exact sentence, rather than the less specific `## Riksdag incremental
 * pipeline: <status>` header, is deliberate: only the `committed: true` branch writes it, so this
 * never fires for a `budget_exceeded`/`incomplete` run that committed NOTHING (no PR exists for
 * this policy to even see in that case). */
const PARTIAL_PIPELINE_RUN_MARKER =
  'This run committed what it DID finish instead of discarding it';

/** Whether `prBody` (a riksdag-incremental PR's body) says the run that opened it was partial
 * (design D-7: "surface (not escalate) ... merging a partial run is allowed"). Pure string match,
 * no parsing: see `PARTIAL_PIPELINE_RUN_MARKER`'s own comment for why this exact sentence. */
export function isPartialPipelineRunPrBody(prBody: string): boolean {
  return prBody.includes(PARTIAL_PIPELINE_RUN_MARKER);
}

/** The surfacing note itself (design D-7: "surface, not escalate"), shared so `./apply.ts`'s own
 * round > maxRounds early-exit (which never calls `decideOutcome` for that round at all) can append
 * the exact same note instead of maintaining a second copy of this wording. */
export function partialPipelineRunNote(): string {
  return (
    'note: the riksdag-incremental run that opened this PR was itself partial (budget_exceeded or ' +
    'incomplete); merging a partial run is allowed (hemsida-hmf2) — this is informational only and ' +
    'never escalates on its own'
  );
}

export type OutcomeAction = 'merge' | 'revert_and_continue' | 'escalate';

/** One file this round's revert plan would restore to its base-ref content. */
export interface RevertPlanItem {
  id: string;
  path: string;
  /** Every distinct finding category seen for this file this round, in finding order. */
  categories: FindingCategory[];
  /** One-line reason for the revert commit body: the first `hard` finding's detail, falling back
   * to the first finding of any severity. Never a generic "per review" (AGENTS.md). */
  reason: string;
  /** Epic hemsida-rbfg, design R-6b: set by `./apply.ts`'s retry integration once an item has gone
   * through the re-grounding attempt loop and still ended up reverted, so `./revert.ts` can record
   * it on the `reviewer_revert` history entry. Never set by `decideOutcome`/`toRevertPlanItem`
   * itself (a plain first-pass revert plan item never carries this field at all), and never read by
   * `planRetries`. */
  retry_attempts?: number;
}

export interface DecideOutcomeResult {
  action: OutcomeAction;
  /** Why this action was chosen — empty only for `revert_and_continue`'s own summary line and for
   * `merge`; every escalation always has at least one reason. */
  reasons: string[];
  /** Non-empty only for `action: 'revert_and_continue'`. */
  revert: RevertPlanItem[];
}

export interface DecideOutcomeOptions {
  /** 1-based index of this review round within the current `--apply` loop. */
  round: number;
  /** Rounds beyond this many always escalate (design D-8: "max 3 rounds, more = escalate"). */
  maxRounds?: number;
  /** Fraction of reviewed promise files flagged indefensible above which this escalates instead of
   * reverting (design D-7, strictly greater; configurable via `--escalate-fraction` /
   * `REVIEW_ESCALATE_FRACTION`). */
  escalateFraction?: number;
  /** Ids an EARLIER round of this same loop reported `defensible`. Only consulted when `round > 1`:
   * a file this round flags that is in this set is non-deterministic review, not a real finding. */
  previouslyDefensibleIds?: ReadonlySet<string>;
  /** Paths that changed on disk since the previous round's review, outside this tool's own revert
   * commit (an outside edit racing the loop). Only consulted when `round > 1`. */
  changedSincePreviousRound?: readonly string[];
  /** Whether the riksdag-incremental run that opened this PR was itself partial
   * (`isPartialPipelineRunPrBody` on the PR body). Never escalates on its own — only adds a note to
   * `reasons` (design D-7: "surface (not escalate)"). */
  partialPipelineRun?: boolean;
}

function hasHardCategory(findings: readonly Finding[], category: FindingCategory): Finding[] {
  return findings.filter((f) => f.severity === 'hard' && f.category === category);
}

/** The one line a flagged file's revert reason uses: its first `hard` finding, else its first
 * finding of any severity (mirrors `./report.ts`'s `leadFinding`, the PR-comment's own choice of
 * which finding to show per flagged file, so the revert commit and the review report agree). */
function leadReason(file: FileReviewResult): string {
  const lead = file.findings.find((f) => f.severity === 'hard') ?? file.findings[0];
  return lead?.detail ?? 'flagged indefensible with no finding recorded (internal error)';
}

function toRevertPlanItem(file: FileReviewResult): RevertPlanItem {
  return {
    id: file.id,
    path: file.path,
    categories: [...new Set(file.findings.map((f) => f.category))],
    reason: leadReason(file),
  };
}

/**
 * Pure decision function (design D-7). See the module doc comment above for the exact rule order;
 * every condition is evaluated independently (not short-circuited) so `reasons` always lists every
 * applicable cause of an escalation, not just the first one found.
 */
export function decideOutcome(
  report: ReviewRunReport,
  opts: DecideOutcomeOptions,
): DecideOutcomeResult {
  const escalateFraction = opts.escalateFraction ?? DEFAULT_ESCALATE_FRACTION;
  const maxRounds = opts.maxRounds ?? DEFAULT_MAX_ROUNDS;
  const reasons: string[] = [];

  if (opts.round > maxRounds) {
    reasons.push(`round ${opts.round} exceeds the max of ${maxRounds} rounds for one --apply loop`);
  }

  if (opts.round > 1) {
    const flaggedIds = report.files.filter((f) => f.decision === 'indefensible').map((f) => f.id);
    const regressed = opts.previouslyDefensibleIds
      ? flaggedIds.filter((id) => opts.previouslyDefensibleIds!.has(id))
      : [];
    if (regressed.length > 0) {
      reasons.push(
        `non-deterministic review: ${regressed.join(', ')} were confirmed defensible in an ` +
          `earlier round of this loop but are flagged indefensible in round ${opts.round}`,
      );
    }
    if (opts.changedSincePreviousRound && opts.changedSincePreviousRound.length > 0) {
      reasons.push(
        `path(s) changed since the previous round outside this tool's own revert commit: ` +
          opts.changedSincePreviousRound.join(', '),
      );
    }
  }

  if (report.status !== 'complete') {
    reasons.push(
      `review status is '${report.status}', not 'complete' (a round must judge every changed ` +
        `promise file before this policy can decide anything but escalate)`,
    );
  }

  const reviewed = report.totals.reviewed_promise_files;
  const flaggedFiles = report.files.filter((f) => f.decision === 'indefensible');
  const flagged = flaggedFiles.length;
  if (reviewed > 0) {
    const fraction = flagged / reviewed;
    if (fraction > escalateFraction) {
      reasons.push(
        `${flagged} of ${reviewed} changed promise files (${(fraction * 100).toFixed(0)}%) are ` +
          `flagged indefensible, above the ${(escalateFraction * 100).toFixed(0)}% escalation ` +
          `threshold — this run looks systemically broken, not just imperfect`,
      );
    }
    if (flagged === reviewed) {
      reasons.push(
        `reverting every flagged file would leave zero promise changes in this PR (all ` +
          `${reviewed} reviewed file(s) are flagged)`,
      );
    }
  }

  if (report.pr_findings.length > 0) {
    reasons.push(
      `${report.pr_findings.length} PR-level finding(s): ` +
        report.pr_findings.map((f) => `[${f.severity}] ${f.category}`).join(', '),
    );
  }

  // Not the judge's own: a file with a hard preflight finding is never sent to the judge.
  const hardOtherRuleViolations = report.files
    .filter((f) => f.decided_by !== 'judge')
    .flatMap((f) =>
      hasHardCategory(f.findings, 'other_rule_violation').map(
        (finding) => `${f.id}: ${finding.detail}`,
      ),
    );
  if (hardOtherRuleViolations.length > 0) {
    reasons.push(
      `hard other_rule_violation finding(s) (a transition this pipeline never sets automatically, ` +
        `a downgrade or a new promise file): ${hardOtherRuleViolations.join('; ')}`,
    );
  }

  // Surfacing note (design D-7): never changes `action`, only appended to whichever `reasons` this
  // call ends up returning, so a human/the outcome JSON always knows about a partial pipeline run
  // regardless of how this round itself turned out.
  const surfaceNotes: string[] = opts.partialPipelineRun ? [partialPipelineRunNote()] : [];

  if (reasons.length > 0) {
    return { action: 'escalate', reasons: [...reasons, ...surfaceNotes], revert: [] };
  }

  if (flagged === 0) {
    return {
      action: 'merge',
      reasons: ['no indefensible files and no PR-level findings', ...surfaceNotes],
      revert: [],
    };
  }

  return {
    action: 'revert_and_continue',
    reasons: [
      `${flagged} of ${reviewed} changed promise file(s) flagged indefensible, below the ` +
        `${(escalateFraction * 100).toFixed(0)}% escalation threshold`,
      ...surfaceNotes,
    ],
    revert: flaggedFiles.map(toRevertPlanItem),
  };
}

// ---- Re-grounding eligibility (epic hemsida-rbfg, design R-3) ----

/**
 * Hard finding categories a re-grounding retry (epic hemsida-rbfg) may attempt to fix (design R-3):
 * all about evidence the relabel/apply-links steps can re-ground or reasoning text write-reasoning
 * can rewrite. Deliberately excludes `outcome_type_rule` (needs statistic evidence a retry cannot
 * add), `budget_direction_contradicts` (dropping counter-evidence would hide it, the "Motverkar"
 * rule) and `other_rule_violation`/`minor` (the former is either a preflight finding, which
 * `decideOutcome` escalates, or the judge's catch-all, with no specific objection a retry is known
 * to fix; the latter never reverts in the first place). Overridable via
 * `PlanRetriesOptions.retryableCategories` ("the decision bead may change the list").
 */
export const RETRYABLE_CATEGORIES: ReadonlySet<FindingCategory> = new Set([
  'evidence_mismatch',
  'false_absence_claim',
  'unit_error',
  'false_decision_claim',
  'date_inconsistency',
  'planned_not_decided',
  'continuing_budget_line',
]);

/** A `RevertPlanItem` `planRetries` decided was NOT retry-eligible, with why. */
export interface NotRetryablePlanItem extends RevertPlanItem {
  not_retryable_reason: string;
}

export interface PlanRetriesResult {
  /** Eligible for re-grounding (design R-3); every entry is also present in the `decision.revert`
   * this was given, unchanged. */
  retry: RevertPlanItem[];
  /** Not retry-eligible: reverted immediately, same as today's behaviour, with the reason recorded
   * (never silently reverted — design R-6's "never hidden" spirit applies here too). */
  revertNow: NotRetryablePlanItem[];
}

export interface PlanRetriesOptions {
  /** Whether the pipeline head added `sfs` evidence to this promise file (design R-3: laws need
   * judge-sfs, out of scope for v1 retries). Pure callback so this module never has to know the
   * `PromiseRecord`/`Evidence` shape. */
  headAddsSfs: (id: string) => boolean;
  /** Overridable retry-eligible category list, default `RETRYABLE_CATEGORIES`. */
  retryableCategories?: ReadonlySet<FindingCategory>;
}

/**
 * Partitions a `decideOutcome` revert plan (design R-3) into what is retry-eligible and what must
 * revert immediately, never adding or removing an item — only called when `decision.action ===
 * 'revert_and_continue'`, so `decision.revert` is exactly `decision.revert` and the caller's
 * escalation logic (design R-2v) never sees this function at all. A flagged file is eligible iff
 * ALL hold: it exists on base (`report.files` carries a `base_verdict` for it); head adds no `sfs`
 * evidence to it; it has at least one `hard` finding (a `defensible`-at-`low`-confidence downgrade
 * has no objection to retry against, so it reverts); and every `hard` finding's category is in
 * `retryableCategories`. Pure: `report` is only ever read, `decision.revert` only ever read.
 */
export function planRetries(
  decision: DecideOutcomeResult,
  report: ReviewRunReport,
  opts: PlanRetriesOptions,
): PlanRetriesResult {
  const retryableCategories = opts.retryableCategories ?? RETRYABLE_CATEGORIES;
  const byId = new Map(report.files.map((f) => [f.id, f]));
  const retry: RevertPlanItem[] = [];
  const revertNow: NotRetryablePlanItem[] = [];

  for (const item of decision.revert) {
    const file = byId.get(item.id);
    const reasons: string[] = [];

    if (!file) {
      reasons.push(
        `internal error: ${item.id} is in the revert plan but has no entry in this report's files`,
      );
    } else if (file.base_verdict === undefined) {
      reasons.push(
        'the file is new on head (no base_verdict): a retry needs an existing base promise to ' +
          're-ground against',
      );
    }
    if (opts.headAddsSfs(item.id)) {
      reasons.push(
        'head adds sfs evidence to this promise (laws need judge-sfs; out of scope for v1 ' +
          'retries)',
      );
    }
    const hardFindings = file ? file.findings.filter((f) => f.severity === 'hard') : [];
    if (hardFindings.length === 0) {
      reasons.push(
        'no hard finding to retry against (a defensible-at-low-confidence downgrade has no ' +
          'objection for the producer to re-ground against)',
      );
    } else {
      const nonRetryable = [
        ...new Set(hardFindings.map((f) => f.category).filter((c) => !retryableCategories.has(c))),
      ];
      if (nonRetryable.length > 0) {
        reasons.push(
          `hard finding categor${nonRetryable.length === 1 ? 'y' : 'ies'} not retryable: ` +
            nonRetryable.join(', '),
        );
      }
    }

    if (reasons.length > 0) {
      revertNow.push({ ...item, not_retryable_reason: reasons.join('; ') });
    } else {
      retry.push(item);
    }
  }

  return { retry, revertNow };
}
