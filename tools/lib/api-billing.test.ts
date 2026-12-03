import { describe, expect, it } from 'vitest';
import { assertCiApiBilling, costUsdFromUsage, priceForModel } from './api-billing.ts';

const allConditions = {
  flag: true,
  env: {
    BRUTNA_CI_API_BILLING: '1',
    GITHUB_ACTIONS: 'true',
    ANTHROPIC_API_KEY: 'sk-x',
  },
};

describe('assertCiApiBilling', () => {
  it('passes only when all four conditions hold', () => {
    expect(() => assertCiApiBilling(allConditions)).not.toThrow();
  });

  it('throws when the --ci-api-billing flag is missing', () => {
    expect(() => assertCiApiBilling({ ...allConditions, flag: false })).toThrow(
      /--ci-api-billing was not passed/,
    );
  });

  it('throws when BRUTNA_CI_API_BILLING is absent', () => {
    const env = { ...allConditions.env, BRUTNA_CI_API_BILLING: undefined };
    expect(() => assertCiApiBilling({ flag: true, env })).toThrow(/BRUTNA_CI_API_BILLING/);
  });

  it("throws when BRUTNA_CI_API_BILLING is not '1'", () => {
    const env = { ...allConditions.env, BRUTNA_CI_API_BILLING: 'yes' };
    expect(() => assertCiApiBilling({ flag: true, env })).toThrow(/BRUTNA_CI_API_BILLING/);
  });

  it('throws when GITHUB_ACTIONS is unset', () => {
    const env = { ...allConditions.env, GITHUB_ACTIONS: undefined };
    expect(() => assertCiApiBilling({ flag: true, env })).toThrow(/GITHUB_ACTIONS/);
  });

  it("throws when GITHUB_ACTIONS is not 'true'", () => {
    const env = { ...allConditions.env, GITHUB_ACTIONS: '1' };
    expect(() => assertCiApiBilling({ flag: true, env })).toThrow(/GITHUB_ACTIONS/);
  });

  it('throws when ANTHROPIC_API_KEY is not set', () => {
    const env = { ...allConditions.env, ANTHROPIC_API_KEY: undefined };
    expect(() => assertCiApiBilling({ flag: true, env })).toThrow(/ANTHROPIC_API_KEY/);
  });

  it('throws when ANTHROPIC_API_KEY is an empty string', () => {
    const env = { ...allConditions.env, ANTHROPIC_API_KEY: '' };
    expect(() => assertCiApiBilling({ flag: true, env })).toThrow(/ANTHROPIC_API_KEY/);
  });

  it('defaults env to process.env when omitted', () => {
    // No conditions hold in the test process environment, so this must throw, not crash.
    expect(() => assertCiApiBilling({ flag: false })).toThrow();
  });
});

describe('priceForModel / costUsdFromUsage', () => {
  it('throws for an unlisted model', () => {
    expect(() => priceForModel('claude-made-up')).toThrow(/no price table entry/);
  });

  it('computes cost from input, output and cache tokens at the model price', () => {
    // claude-sonnet-5-5: $2/$10 per MTok input/output; cache read 10%, cache write 125% of input.
    const cost = costUsdFromUsage('claude-sonnet-5-5', {
      input_tokens: 1_000_000,
      output_tokens: 1_000_000,
      cache_read_input_tokens: 1_000_000,
      cache_creation_input_tokens: 1_000_000,
    });
    expect(cost).toBeCloseTo(2 + 10 + 0.2 + 2.5);
  });

  it('treats missing cache fields as zero', () => {
    const cost = costUsdFromUsage('claude-haiku-5-5', {
      input_tokens: 1_000_000,
      output_tokens: 0,
    });
    expect(cost).toBeCloseTo(0.1);
  });

  it('handles null cache fields the same as missing', () => {
    const cost = costUsdFromUsage('claude-haiku-5-5', {
      input_tokens: 1_000_000,
      output_tokens: 0,
      cache_read_input_tokens: null,
      cache_creation_input_tokens: null,
    });
    expect(cost).toBeCloseTo(0.1);
  });
});
