import { describe, expect, it } from 'vitest';
import {
  machineReadableSummary,
  outcomeLabel,
  renderReviewMarkdown,
  type FileReviewResult,
  type ReviewRunReport,
} from './report.ts';

function file(over: Partial<FileReviewResult> & { path: string; id: string }): FileReviewResult {
  return {
    head_verdict: 'in_progress',
    decision: 'defensible',
    decided_by: 'judge',
    findings: [],
    ...over,
  };
}

function report(over: Partial<ReviewRunReport> = {}): ReviewRunReport {
  return {
    status: 'complete',
    base_ref: 'origin/main',
    head_sha: 'abc1234',
    rules_hash: 'deadbeef',
    template_version: 1,
    judge_kind: 'fake',
    model: 'claude-opus-5-5',
    files: [],
    pr_findings: [],
    totals: {
      changed_paths: 0,
      reviewed_promise_files: 0,
      defensible: 0,
      indefensible: 0,
      unjudged: 0,
    },
    spend: { cap_usd: 10, spent_usd: 0, remaining_usd: 10 },
    ...over,
  };
}

describe('outcomeLabel', () => {
  it('is CLEAN when every file is defensible and nothing else was found', () => {
    const r = report({
      files: [file({ path: 'a.json', id: 'a' })],
      totals: {
        changed_paths: 1,
        reviewed_promise_files: 1,
        defensible: 1,
        indefensible: 0,
        unjudged: 0,
      },
    });
    expect(outcomeLabel(r)).toBe('CLEAN');
  });

  it('is FLAGGED when a file is indefensible, even if the run completed', () => {
    const r = report({
      files: [file({ path: 'a.json', id: 'a', decision: 'indefensible', decided_by: 'preflight' })],
      totals: {
        changed_paths: 1,
        reviewed_promise_files: 1,
        defensible: 0,
        indefensible: 1,
        unjudged: 0,
      },
    });
    expect(outcomeLabel(r)).toBe('FLAGGED');
  });

  it('is FLAGGED on a PR-level finding alone, with every file defensible', () => {
    const r = report({
      files: [file({ path: 'a.json', id: 'a' })],
      pr_findings: [{ category: 'other_rule_violation', severity: 'hard', detail: 'bad path' }],
      totals: {
        changed_paths: 2,
        reviewed_promise_files: 1,
        defensible: 1,
        indefensible: 0,
        unjudged: 0,
      },
    });
    expect(outcomeLabel(r)).toBe('FLAGGED');
  });

  it('is INCOMPLETE when the status is not complete', () => {
    expect(outcomeLabel(report({ status: 'budget_exceeded' }))).toBe('INCOMPLETE');
  });

  it('is INCOMPLETE when any file is unjudged, even with status complete', () => {
    const r = report({
      files: [
        file({ path: 'a.json', id: 'a', decision: 'unjudged', decided_by: 'unjudged', error: 'x' }),
      ],
      totals: {
        changed_paths: 1,
        reviewed_promise_files: 1,
        defensible: 0,
        indefensible: 0,
        unjudged: 1,
      },
    });
    expect(outcomeLabel(r)).toBe('INCOMPLETE');
  });
});

describe('renderReviewMarkdown', () => {
  it('renders a CLEAN header, accepted list, empty sections and the trailing JSON block', () => {
    const r = report({
      files: [file({ path: 'src/data/2026-2030/promises/a.json', id: 'a' })],
      totals: {
        changed_paths: 1,
        reviewed_promise_files: 1,
        defensible: 1,
        indefensible: 0,
        unjudged: 0,
      },
    });
    const md = renderReviewMarkdown(r);
    expect(md).toContain('## DATA REVIEW: CLEAN abc1234');
    expect(md).toContain('### Accepted (1)');
    expect(md).toContain('`src/data/2026-2030/promises/a.json`');
    // No flagged file at all: the "Flagged" section is omitted outright, not shown with a (0) count.
    expect(md).not.toContain('### Flagged');
    expect(md).toContain('### Minor findings (0)');
    expect(md).toContain('### PR-level findings (0)');
    expect(md).toContain('```json');
    const jsonBlock = md.slice(md.indexOf('```json') + 7, md.lastIndexOf('```')).trim();
    const parsed = JSON.parse(jsonBlock);
    expect(parsed).toEqual(machineReadableSummary(r));
  });

  it('renders a flagged file with its category and reason, and lists minor findings separately', () => {
    const r = report({
      files: [
        file({
          path: 'src/data/2026-2030/promises/b.json',
          id: 'b',
          decision: 'indefensible',
          decided_by: 'preflight',
          findings: [
            { category: 'outcome_type_rule', severity: 'hard', detail: 'no statistic evidence' },
            { category: 'minor', severity: 'minor', detail: 'a generous relevance call' },
          ],
        }),
      ],
      totals: {
        changed_paths: 1,
        reviewed_promise_files: 1,
        defensible: 0,
        indefensible: 1,
        unjudged: 0,
      },
    });
    const md = renderReviewMarkdown(r);
    expect(md).toContain('## DATA REVIEW: FLAGGED abc1234');
    expect(md).toContain(
      '| `src/data/2026-2030/promises/b.json` | outcome_type_rule | no statistic evidence |',
    );
    expect(md).toContain('### Minor findings (1)');
    expect(md).toContain('[minor] a generous relevance call');
  });

  it('renders INCOMPLETE and lists an unjudged file with its error', () => {
    const r = report({
      status: 'budget_exceeded',
      files: [
        file({
          path: 'src/data/2026-2030/promises/c.json',
          id: 'c',
          decision: 'unjudged',
          decided_by: 'unjudged',
          error: 'budget_exceeded',
        }),
      ],
      totals: {
        changed_paths: 1,
        reviewed_promise_files: 1,
        defensible: 0,
        indefensible: 0,
        unjudged: 1,
      },
    });
    const md = renderReviewMarkdown(r);
    expect(md).toContain('## DATA REVIEW: INCOMPLETE abc1234');
    expect(md).toContain('### Unjudged (1)');
    expect(md).toContain('`src/data/2026-2030/promises/c.json`: budget_exceeded');
  });

  it('renders PR-level findings and spend against the cap', () => {
    const r = report({
      pr_findings: [
        { category: 'other_rule_violation', severity: 'hard', detail: 'stray-file.txt' },
      ],
      spend: { cap_usd: 10, spent_usd: 1.2345, remaining_usd: 8.7655 },
    });
    const md = renderReviewMarkdown(r);
    expect(md).toContain('### PR-level findings (1)');
    expect(md).toContain('stray-file.txt');
    expect(md).toContain('Spend: $1.2345 of a $10.00 cap ($8.7655 left).');
  });
});

describe('machineReadableSummary', () => {
  it('counts every finding category across files and PR-level findings', () => {
    const r = report({
      files: [
        file({
          path: 'a.json',
          id: 'a',
          decision: 'indefensible',
          decided_by: 'preflight',
          findings: [{ category: 'unit_error', severity: 'hard', detail: 'x' }],
        }),
      ],
      pr_findings: [{ category: 'unit_error', severity: 'hard', detail: 'y' }],
    });
    expect(machineReadableSummary(r).categories).toEqual({ unit_error: 2 });
  });
});
