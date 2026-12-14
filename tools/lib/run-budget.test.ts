import { describe, expect, it } from 'vitest';
import { createBudget } from './run-budget.ts';

describe('createBudget', () => {
  it('rejects a zero cap at creation', () => {
    expect(() => createBudget(0)).toThrow(/positive/);
  });

  it('rejects a negative cap at creation', () => {
    expect(() => createBudget(-5)).toThrow(/positive/);
  });

  it('rejects a non-finite cap at creation', () => {
    expect(() => createBudget(NaN)).toThrow(/positive/);
  });

  it('remaining() starts at the cap and decreases by recorded spend', () => {
    const budget = createBudget(10);
    expect(budget.remaining()).toBe(10);
    budget.record('step-a', 3);
    expect(budget.remaining()).toBe(7);
    budget.record('step-b', 2.5);
    expect(budget.remaining()).toBeCloseTo(4.5);
  });

  it('summary() reports cap, spent, remaining and every recorded entry', () => {
    const budget = createBudget(10);
    budget.record('step-a', 3);
    budget.record('step-b', 1);
    const summary = budget.summary();
    expect(summary.cap_usd).toBe(10);
    expect(summary.spent_usd).toBe(4);
    expect(summary.remaining_usd).toBe(6);
    expect(summary.entries).toEqual([
      { step: 'step-a', given_usd: 10, cost_usd: 3 },
      { step: 'step-b', given_usd: 7, cost_usd: 1 },
    ]);
  });

  it('throws when a step reports spending more than it had left, beyond tolerance', () => {
    const budget = createBudget(1, 0.05);
    budget.record('step-a', 0.9); // remaining is now 0.1
    expect(() => budget.record('step-b', 0.2)).toThrow(/reported spending/);
  });

  it('allows a step to go slightly over its remaining budget within the request-estimate tolerance', () => {
    const budget = createBudget(1, 0.05);
    budget.record('step-a', 0.9); // remaining is now 0.1
    expect(() => budget.record('step-b', 0.14)).not.toThrow();
  });

  it('accepts a per-call tolerance override', () => {
    const budget = createBudget(1, 0.05);
    budget.record('step-a', 0.9); // remaining is now 0.1
    expect(() => budget.record('step-b', 0.3, 0.3)).not.toThrow();
  });

  it('does not corrupt the ledger when record throws: spend is not added', () => {
    const budget = createBudget(1, 0);
    budget.record('step-a', 0.9);
    expect(() => budget.record('step-b', 5)).toThrow();
    expect(budget.remaining()).toBeCloseTo(0.1);
  });

  it('rejects a NaN cost', () => {
    const budget = createBudget(1);
    expect(() => budget.record('step-a', NaN)).toThrow(/not a non-negative number/);
    expect(budget.remaining()).toBe(1);
  });

  it('rejects a negative cost', () => {
    const budget = createBudget(1);
    expect(() => budget.record('step-a', -0.01)).toThrow(/not a non-negative number/);
    expect(budget.remaining()).toBe(1);
  });

  it('a fake three-step chain stays within cap: step 3 is skipped when remaining is too low', () => {
    // Acceptance criterion: cap 1.00, three steps each want 0.6. Each fake step spends
    // min(wanted, given) to simulate the step's own --max-cost guard capping it at what it was given.
    const budget = createBudget(1.0);
    const MIN_USEFUL_USD = 0.1;
    const wanted = 0.6;
    const spends: number[] = [];
    const givens: number[] = [];

    function runStep(name: string): void {
      const given = budget.remaining();
      if (given < MIN_USEFUL_USD) {
        // Step skipped entirely: never called, never recorded.
        return;
      }
      givens.push(given);
      const spend = Math.min(wanted, given);
      spends.push(spend);
      budget.record(name, spend);
    }

    runStep('step-1');
    runStep('step-2');
    runStep('step-3');

    expect(spends.length).toBe(2); // step 3 skipped
    expect(givens).toEqual([1.0, 0.4]); // step 1 given the full cap, step 2 given the 0.4 left
    expect(spends).toEqual([0.6, 0.4]); // step 2 can only spend what it was given
    const total = budget.summary().spent_usd;
    expect(total).toBeLessThanOrEqual(1.0);
    expect(budget.remaining()).toBeCloseTo(1.0 - total);
  });

  describe('recordRegardless', () => {
    it('records the real cost of a call that would have overspent the cap (hemsida-50gr repro)', () => {
      // Reproduces the bead's own scenario: a $1.00 cap mostly spent, then a call that was really
      // billed $1.00 lands as a caught overspend. Before the fix, catching `record`'s throw without
      // recording anything left the ledger showing $0.20 spent while $1.00 was actually billed.
      const budget = createBudget(1, 0);
      budget.record('step-a', 0.2); // remaining is now 0.8
      expect(() => budget.record('step-b', 1.0)).toThrow(/reported spending/);
      // Caught at the call site, as every real caller does — then recorded via the non-throwing
      // path instead of being silently lost.
      budget.recordRegardless('step-b', 1.0);
      expect(budget.summary().spent_usd).toBeCloseTo(1.2);
      expect(budget.remaining()).toBeCloseTo(-0.2);
    });

    it('never throws for an overspend, unlike record', () => {
      const budget = createBudget(1, 0);
      budget.record('step-a', 0.9);
      expect(() => budget.recordRegardless('step-b', 5)).not.toThrow();
      expect(budget.summary().spent_usd).toBeCloseTo(5.9);
    });

    it('still rejects a NaN or negative cost, same as record', () => {
      const budget = createBudget(1);
      expect(() => budget.recordRegardless('step-a', NaN)).toThrow(/not a non-negative number/);
      expect(() => budget.recordRegardless('step-a', -0.01)).toThrow(/not a non-negative number/);
      expect(budget.remaining()).toBe(1);
    });

    it('adds a normal entry (step, given_usd, cost_usd) to summary().entries', () => {
      const budget = createBudget(1, 0);
      budget.record('step-a', 0.9); // remaining is now 0.1
      budget.recordRegardless('step-b', 0.5);
      const entries = budget.summary().entries;
      expect(entries[0]).toEqual({ step: 'step-a', given_usd: 1, cost_usd: 0.9 });
      expect(entries[1].step).toBe('step-b');
      expect(entries[1].given_usd).toBeCloseTo(0.1);
      expect(entries[1].cost_usd).toBe(0.5);
    });

    it("does not change record's own throwing behavior for a genuinely fatal overspend", () => {
      const budget = createBudget(1, 0);
      budget.record('step-a', 0.9);
      expect(() => budget.record('step-b', 5)).toThrow(/reported spending/);
      // record still did not add the failed call's cost (recordRegardless is a distinct opt-in).
      expect(budget.remaining()).toBeCloseTo(0.1);
    });
  });
});
