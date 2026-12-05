import { describe, expect, it } from 'vitest';
import { renderOutcomeMarkdown, type Outcome } from './outcome.ts';

function baseOutcome(overrides: Partial<Outcome> = {}): Outcome {
  return {
    action: 'merge',
    final_head_sha: 'abc123',
    rounds: [
      {
        round: 1,
        status: 'complete',
        head_sha: 'abc123',
        totals: {
          changed_paths: 2,
          reviewed_promise_files: 2,
          defensible: 2,
          indefensible: 0,
          unjudged: 0,
        },
        policy_action: 'merge',
        policy_reasons: ['nothing flagged'],
      },
    ],
    reverted: [],
    reasons: ['nothing flagged'],
    shadow: false,
    pipeline_run_partial: false,
    retry_mode: 'off',
    retried: [],
    ...overrides,
  };
}

describe('renderOutcomeMarkdown', () => {
  it('headers a clean merge outcome and includes the final head SHA', () => {
    const md = renderOutcomeMarkdown(baseOutcome());
    expect(md).toContain('DATA REVIEW: MERGE');
    expect(md).toContain('`abc123`');
    expect(md).toContain('**Reverted:** none.');
  });

  it('headers a shadow merge as "would merge" and notes nothing was pushed', () => {
    const md = renderOutcomeMarkdown(baseOutcome({ shadow: true }));
    expect(md).toContain('WOULD MERGE (shadow');
    expect(md).toMatch(/nothing was.*pushed or merged/);
  });

  it('lists every reverted file with its round, categories and reason', () => {
    const md = renderOutcomeMarkdown(
      baseOutcome({
        action: 'escalate',
        reverted: [
          {
            round: 1,
            id: 'tido-example',
            path: 'src/data/2022-2026/promises/tido-example.json',
            categories: ['planned_not_decided'],
            reason: 'the cited bet is still planned, not decided',
            commit_sha: 'def456',
          },
        ],
        reasons: ['round 2 exceeds the max of 1 rounds for one --apply loop'],
      }),
    );
    expect(md).toContain('DATA REVIEW: ESCALATE');
    expect(md).toContain('tido-example');
    expect(md).toContain('planned_not_decided');
    expect(md).toContain('the cited bet is still planned, not decided');
  });

  it('notes a partial pipeline run without changing the header', () => {
    const md = renderOutcomeMarkdown(baseOutcome({ pipeline_run_partial: true }));
    expect(md).toContain('DATA REVIEW: MERGE');
    expect(md).toContain('itself partial');
  });

  it('ends with a fenced JSON block carrying the full outcome', () => {
    const outcome = baseOutcome();
    const md = renderOutcomeMarkdown(outcome);
    const match = /```json\n([\s\S]+)\n```\s*$/.exec(md);
    expect(match).not.toBeNull();
    expect(JSON.parse(match![1]!)).toEqual(outcome);
  });

  it('reports nothing_to_do and multi-round totals', () => {
    const md = renderOutcomeMarkdown(
      baseOutcome({
        action: 'nothing_to_do',
        rounds: [
          baseOutcome().rounds[0]!,
          {
            round: 2,
            status: 'complete',
            head_sha: 'ghi789',
            totals: {
              changed_paths: 0,
              reviewed_promise_files: 0,
              defensible: 0,
              indefensible: 0,
              unjudged: 0,
            },
            policy_action: 'merge',
            policy_reasons: [],
          },
        ],
      }),
    );
    expect(md).toContain('DATA REVIEW: NOTHING TO DO');
    expect(md).toContain('Rounds (2)');
  });
});
