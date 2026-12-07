/**
 * One shared Anthropic budget per CI workflow run (hemsida-4np.21.7): the pipeline bead
 * (hemsida-4np.21.8) creates a single `createBudget(capUsd)` ledger before link-pairs, judge-sfs and
 * write-reasoning each run, calls `remaining()` to get the cap it hands that step as its own
 * `--max-cost`, then `record(stepName, costUsd)` with the real spend that step's `--summary-out` file
 * reports — so the three tools never each get an independent full-size budget.
 *
 * `record` is also the one place that catches a bug in a step's own internal `--max-cost` guard: a
 * step that reports spending more than it was given (plus a small tolerance, because the guard itself
 * only checks BEFORE sending a request, so one in-flight request can land slightly over) is a bug in
 * that step, not legitimate spend, and `record` throws instead of silently corrupting the ledger.
 */
import { dirname } from 'node:path';
import { mkdirSync } from 'node:fs';
import { z } from 'zod';
import { writeJsonAtomic } from './json.ts';

export interface BudgetEntry {
  step: string;
  /** What the step had left to spend when it was recorded (the cap it should have been given). */
  given_usd: number;
  cost_usd: number;
}

export interface BudgetSummary {
  cap_usd: number;
  spent_usd: number;
  remaining_usd: number;
  entries: BudgetEntry[];
}

export interface Budget {
  /** Cap minus everything recorded so far. */
  remaining(): number;
  /**
   * Records `costUsd` spent by `step`. Throws if `costUsd` exceeds what the ledger had left to give
   * (i.e. `remaining()` just before this call) by more than `requestEstimateUsd` (a rough size of one
   * request, defaulting to the estimate passed to `createBudget`) — that gap means the step's own cap
   * let it overspend, which is a bug in the step, not in the ledger.
   */
  record(step: string, costUsd: number, requestEstimateUsd?: number): void;
  /**
   * Records `costUsd` spent by `step` unconditionally — never throws for an overspend, only for an
   * invalid (non-finite or negative) `costUsd`, same as `record`. For callers that already decided
   * `record`'s throw is non-fatal here (the call was real money either way, so losing track of it
   * would make `summary().spent_usd` under-report true spend) and would otherwise have reached for
   * a try/catch around `record` that force-records with an infinite tolerance — use this instead of
   * that pattern.
   *
   * Caveat for a catch block around `record` that calls this unconditionally with whatever cost it
   * caught (hemsida-50gr code review, minor note 1): `record` can also throw for that SAME invalid
   * `costUsd`, not only for an overspend, and this function re-throws for exactly that reason too —
   * such a catch block would then let that throw escape, which matters for a caller documented as
   * never throwing (e.g. `judgeOne`/`tryCharge`/`recordSpend`). In practice `costUsd` here is always
   * a finite sum of real token-based pricing, so this is believed unreachable; a caller that wants to
   * be fully defensive against it should check `Number.isFinite(costUsd) && costUsd >= 0` itself
   * before calling this, and treat an invalid cost as $0 rather than let either throw propagate.
   */
  recordRegardless(step: string, costUsd: number): void;
  /** A snapshot of every recorded step, for a final report. */
  summary(): BudgetSummary;
}

/**
 * Flat fallback tolerance when a caller does not pass `requestEstimateUsd` to `record`. This is a
 * reasonable size for a small judge request, but a real per-request estimate varies a lot by tool and
 * prompt size (`judge-sfs.ts`'s prompts can be much larger than this) — hemsida-4np.21.8's pipeline
 * should pass the step's own real pre-send estimate (e.g. `estimateCostUsd`/`estimateReasoningCostUsd`)
 * rather than rely on this default, which exists only so `record` has something sensible without one.
 */
const DEFAULT_REQUEST_ESTIMATE_USD = 0.05;

/**
 * Shared validation for `record` and `recordRegardless`: both reject the same non-finite/negative
 * `costUsd` the same way, so this is the one place that check is written rather than two copies
 * that could drift apart.
 */
function assertValidCost(step: string, costUsd: number): void {
  if (!Number.isFinite(costUsd) || costUsd < 0) {
    throw new Error(
      `run-budget: step "${step}" reported a cost of ${costUsd}, which is not a non-negative number`,
    );
  }
}

/**
 * `capUsd` must be strictly positive: a zero or negative cap would let the first `record` call throw
 * immediately with a confusing message, so it is rejected up front instead.
 */
export function createBudget(
  capUsd: number,
  defaultRequestEstimateUsd = DEFAULT_REQUEST_ESTIMATE_USD,
): Budget {
  if (!Number.isFinite(capUsd) || capUsd <= 0) {
    throw new Error(`createBudget: capUsd must be a positive number, got ${capUsd}`);
  }
  let spent = 0;
  const entries: BudgetEntry[] = [];
  return {
    remaining: () => capUsd - spent,
    record(step, costUsd, requestEstimateUsd = defaultRequestEstimateUsd) {
      assertValidCost(step, costUsd);
      const given = capUsd - spent;
      if (costUsd > given + requestEstimateUsd) {
        throw new Error(
          `run-budget: step "${step}" reported spending $${costUsd.toFixed(4)}, more than the ` +
            `$${given.toFixed(4)} it had left (plus a $${requestEstimateUsd.toFixed(4)} tolerance for ` +
            `one in-flight request) — likely a bug in that step's own --max-cost guard, not legitimate spend`,
        );
      }
      spent += costUsd;
      entries.push({ step, given_usd: given, cost_usd: costUsd });
    },
    recordRegardless(step, costUsd) {
      assertValidCost(step, costUsd);
      const given = capUsd - spent;
      spent += costUsd;
      entries.push({ step, given_usd: given, cost_usd: costUsd });
    },
    summary: () => ({
      cap_usd: capUsd,
      spent_usd: spent,
      remaining_usd: capUsd - spent,
      entries: [...entries],
    }),
  };
}

/**
 * The shape every Anthropic-billed tool writes to `--summary-out`, read back by the ledger
 * (hemsida-4np.21.8) rather than cast unchecked from `JSON.parse`.
 *
 * `total`/`remaining` are optional (a dry run or an early budget-exceeded return never fills them)
 * but every billed tool that actually plans a set of requests fills both, consistently defined as
 * `remaining = total - cached - sent`: requests this invocation neither found cached nor completed
 * (whether skipped on a transient error or never attempted because the cap was hit). The recovery
 * bead (hemsida-4np.21.9) reads them to show done/remaining counts in the job summary of an
 * interrupted run, without re-deriving that count from each tool's own run-output files.
 */
export const stepSummarySchema = z.object({
  status: z.enum(['complete', 'incomplete', 'budget_exceeded', 'failed']),
  cost_usd: z.number(),
  sent: z.number(),
  cached: z.number(),
  skipped: z.number(),
  total: z.number().optional(),
  remaining: z.number().optional(),
});
export type StepSummary = z.infer<typeof stepSummarySchema>;

/**
 * Writes a step's `--summary-out` file. Callers write this from a `try`/`finally` around the whole
 * run so it is always written with the real outcome, even when the step throws before finishing.
 */
export function writeStepSummary(path: string, summary: StepSummary): void {
  mkdirSync(dirname(path), { recursive: true });
  writeJsonAtomic(path, stepSummarySchema.parse(summary));
}
