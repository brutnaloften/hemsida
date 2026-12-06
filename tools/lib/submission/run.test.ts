import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createBudget } from '../run-budget.ts';
import { createReviewMemoryCache } from '../data-review/cache.ts';
import { buildSubmissionKey, processSubmission, type ProcessSubmissionDeps } from './run.ts';

function unusedJudgeStub(): never {
  throw new Error('this judge must not be called on this code path');
}

function fakeDeps(
  root: string,
  overrides: Partial<ProcessSubmissionDeps> = {},
): ProcessSubmissionDeps {
  return {
    root,
    today: '2026-12-06',
    sourceDeps: {
      root,
      riksdagTextCacheDir: resolve(root, 'tools/out/riksdag-text'),
      submissionCacheDir: resolve(root, 'tools/out/submission-cache'),
    },
    fetchText: async () => null,
    reviewCache: createReviewMemoryCache(),
    budget: createBudget(2),
    judgeKind: 'fake',
    draftModel: 'claude-sonnet-5-5',
    reviewerModel: 'claude-opus-5-5',
    evidenceDrafterJudge: { kind: 'fake', relabel: unusedJudgeStub },
    fileReviewerJudge: { kind: 'fake', judge: unusedJudgeStub },
    promiseDrafterJudge: { kind: 'fake', judge: unusedJudgeStub },
    promiseReviewerJudge: { kind: 'fake', judge: unusedJudgeStub },
    reasoningJudge: { kind: 'fake', writeReasoning: unusedJudgeStub } as never,
    ...overrides,
  };
}

const EVIDENCE_BODY = (promiseId: string, dokId: string) =>
  [
    '### Typ av inskick',
    '',
    'Nytt belägg för ett befintligt löfte',
    '',
    '### Löfte (länk till löftessidan eller löftets id)',
    '',
    promiseId,
    '',
    '### Källor (en URL eller ett dok_id per rad, högst 5)',
    '',
    dokId,
    '',
    '### Citat, kopierat ordagrant ur källan',
    '',
    '_No response_',
    '',
    '### Övrigt',
    '',
    '_No response_',
  ].join('\n');

describe('buildSubmissionKey', () => {
  it('for evidence: sorted dok_ids under one promise id', () => {
    const key = buildSubmissionKey({
      type: 'evidence',
      promiseId: 'p1',
      refs: [
        { kind: 'riksdag', dokId: 'H2' },
        { kind: 'riksdag', dokId: 'H1' },
      ],
    });
    expect(key).toBe('promise=p1 dok=H1,H2');
  });

  it('for a new promise: no promise id yet, sorted source refs', () => {
    const key = buildSubmissionKey({
      type: 'promise',
      party: 'C',
      refs: [{ kind: 'url', url: 'https://example.org/manifesto.pdf' }],
      quote: 'A quote that is definitely at least forty characters long.',
    });
    expect(key).toBe('promise=(new) dok=https://example.org/manifesto.pdf');
  });
});

describe('processSubmission', () => {
  const tmpDirs: string[] = [];
  afterEach(() => {
    for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('rejects with no spend when the target promise does not exist', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'process-submission-run-'));
    tmpDirs.push(dir);
    mkdirSync(resolve(dir, 'src/data/2026-2030/promises'), { recursive: true });
    writeFileSync(
      resolve(dir, 'src/data/2026-2030/term.json'),
      JSON.stringify({
        id: '2026-2030',
        roles: {},
        rolesPending: false,
        published: true,
        agreements: [],
        role_changes: [],
      }),
    );
    const deps = fakeDeps(dir);
    const outcome = await processSubmission(
      { issueNumber: 1, issueBody: EVIDENCE_BODY('missing-promise', 'H1A1') },
      deps,
    );
    expect(outcome.action).toBe('reject');
    expect(outcome.reasons.join(' ')).toMatch(/kunde inte hittas/);
    expect(outcome.spend.spent_usd).toBe(0);
  });

  it('rejects when the issue body itself fails to parse', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'process-submission-run-'));
    tmpDirs.push(dir);
    const deps = fakeDeps(dir);
    const outcome = await processSubmission({ issueNumber: 2, issueBody: 'not a form body' }, deps);
    expect(outcome.action).toBe('reject');
    expect(outcome.reasons.length).toBeGreaterThan(0);
  });
});
