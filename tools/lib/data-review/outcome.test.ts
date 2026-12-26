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

  it('mode off renders no re-grounding section at all, even if retried were somehow non-empty', () => {
    const md = renderOutcomeMarkdown(
      baseOutcome({
        retry_mode: 'off',
        retried: [
          {
            id: 'tido-example',
            path: 'src/data/2022-2026/promises/tido-example.json',
            outcome: 'accepted',
            attempts: 1,
            original_categories: ['unit_error'],
            dropped: [],
            spend_usd: 0.1,
            applied: false,
          },
        ],
      }),
    );
    expect(md).not.toContain('Re-grounded');
    expect(md).not.toContain('Re-grounding attempted');
  });

  it('mode on lists accepted and reverted retries, with attempt, original categories and dropped docs', () => {
    const md = renderOutcomeMarkdown(
      baseOutcome({
        retry_mode: 'on',
        retried: [
          {
            id: 'tido-accepted',
            path: 'src/data/2022-2026/promises/tido-accepted.json',
            outcome: 'accepted',
            attempts: 2,
            original_categories: ['evidence_mismatch'],
            dropped: ['doc-42'],
            review_summary: 'The remaining documents\nsupport the verdict.',
            spend_usd: 0.12,
            applied: true,
          },
          {
            id: 'tido-reverted',
            path: 'src/data/2022-2026/promises/tido-reverted.json',
            outcome: 'reverted',
            attempts: 2,
            original_categories: ['unit_error'],
            dropped: [],
            spend_usd: 0.2,
            applied: false,
            reason: 'rejected at confidence medium on the last attempt',
          },
        ],
        retry_spend: { cap_usd: 5, spent_usd: 0.32 },
      }),
    );
    expect(md).toContain('**Re-grounded:**');
    expect(md).toContain('tido-accepted');
    expect(md).toContain('evidence_mismatch');
    expect(md).toContain('dropped: doc-42');
    expect(md).toContain('  - Review: The remaining documents support the verdict.');
    expect(md).toContain('**Re-grounding attempted, reverted:**');
    expect(md).toContain('tido-reverted');
    expect(md).toContain('rejected at confidence medium on the last attempt');
    expect(md).toContain('Retry spend: $0.3200 of a $5.00 cap.');
    expect(md).not.toMatch(/not applied, DATA_REVIEW_RETRY=shadow/);
  });

  it('mode shadow shows the "would have re-grounded, not applied" heading', () => {
    const md = renderOutcomeMarkdown(
      baseOutcome({
        retry_mode: 'shadow',
        retried: [
          {
            id: 'tido-shadow',
            path: 'src/data/2022-2026/promises/tido-shadow.json',
            outcome: 'accepted',
            attempts: 1,
            original_categories: ['date_inconsistency'],
            dropped: [],
            spend_usd: 0.14,
            applied: false,
          },
        ],
        retry_spend: { cap_usd: 5, spent_usd: 0.14 },
      }),
    );
    expect(md).toContain('would have re-grounded (not applied, DATA_REVIEW_RETRY=shadow)');
    expect(md).toContain('tido-shadow');
  });

  it('carries retry_mode and the retried array into the trailing JSON block', () => {
    const outcome = baseOutcome({
      retry_mode: 'on',
      retried: [
        {
          id: 'tido-accepted',
          path: 'src/data/2022-2026/promises/tido-accepted.json',
          outcome: 'accepted',
          attempts: 1,
          original_categories: [],
          dropped: [],
          spend_usd: 0.1,
          applied: true,
        },
      ],
      retry_spend: { cap_usd: 5, spent_usd: 0.1 },
    });
    const md = renderOutcomeMarkdown(outcome);
    const match = /```json\n([\s\S]+)\n```\s*$/.exec(md);
    const parsed = JSON.parse(match![1]!);
    expect(parsed.retry_mode).toBe('on');
    expect(parsed.retried).toHaveLength(1);
    expect(parsed.retry_spend).toEqual({ cap_usd: 5, spent_usd: 0.1 });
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
