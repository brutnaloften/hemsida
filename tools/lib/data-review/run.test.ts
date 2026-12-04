import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isUndecidedBet } from '../decided-by.ts';
import { createTextFetcher } from '../riksdag-text.ts';
import { finalizeJudgement, type FileJudge, type FileJudgeResult } from './judge.ts';
import { docStatusFromXml, prepareReviewFiles, runReview } from './run.ts';

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function promise(over: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 'val2026-x',
    term: '2026-2030',
    title: 'X',
    description: 'Ett löfte.',
    source: { id: 'val2026' },
    parties: ['C'],
    roles: { C: 'government' },
    type: 'legislative',
    area: 'Arbetsmarknad',
    verdict: { value: 'unassessed', reasoning: '', date: '2026-01-01' },
    evidence: [],
    ...over,
  };
}

function evidence(over: Record<string, unknown> & { kind: string; dok_id: string }) {
  return {
    designation: `Doc ${over.dok_id}`,
    title: `Title ${over.dok_id}`,
    date: '2026-11-01',
    url: `https://data.riksdagen.se/dokument/${over.dok_id}.html`,
    relevance: 'full',
    note: null,
    ...over,
  };
}

/** A scratch git repo with a `base` branch (first commit) and `main`/HEAD (second commit), the
 * minimal fixture a `--base-ref`/`--head-ref` review run compares. */
function setup(): string {
  const root = mkdtempSync(join(tmpdir(), 'review-data-pr-run-'));
  tmpDirs.push(root);
  const write = (rel: string, data: unknown) => {
    const path = join(root, rel);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
  };

  // Clean promotion: no new bet/prop evidence quirks, nothing for preflight to flag.
  write(
    'src/data/2026-2030/promises/val2026-clean.json',
    promise({
      id: 'val2026-clean',
      verdict: { value: 'unassessed', reasoning: '', date: '2026-01-01' },
    }),
  );
  // Outcome-type promotion: will be promoted with only riksdag evidence, no statistic — hard.
  write(
    'src/data/2026-2030/promises/val2026-outcome.json',
    promise({
      id: 'val2026-outcome',
      type: 'outcome',
      verdict: { value: 'unassessed', reasoning: '', date: '2026-01-01' },
    }),
  );

  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'test');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'base');
  git(root, 'branch', 'base');

  write(
    'src/data/2026-2030/promises/val2026-clean.json',
    promise({
      id: 'val2026-clean',
      verdict: {
        value: 'in_progress',
        reasoning: 'Regeringen har tillsatt en utredning om detta.',
        date: '2026-11-01',
      },
      evidence: [evidence({ kind: 'dir', dok_id: 'D1' })],
    }),
  );
  write(
    'src/data/2026-2030/promises/val2026-outcome.json',
    promise({
      id: 'val2026-outcome',
      type: 'outcome',
      verdict: {
        value: 'in_progress',
        reasoning: 'Regeringen har lagt fram en proposition om detta.',
        date: '2026-11-01',
      },
      evidence: [evidence({ kind: 'prop', dok_id: 'P1' })],
    }),
  );
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'head');

  return root;
}

function countingJudge(): FileJudge & { calls: () => number } {
  let calls = 0;
  return {
    kind: 'fake',
    calls: () => calls,
    async judge(): Promise<FileJudgeResult> {
      calls++;
      return {
        ...finalizeJudgement({ findings: [], confidence: 'high', summary_en: 'ok' }),
        tokens: 10,
      };
    },
  };
}

describe('docStatusFromXml', () => {
  it('reports a bet as not decided when no rdbeslut note is present', () => {
    const status = docStatusFromXml(
      '<dokumentstatus><dokument><doktyp>bet</doktyp></dokument></dokumentstatus>',
    );
    expect(status.notes).toEqual([]);
  });

  it('reports a bet as decided when an rdbeslut note is present', () => {
    const xml =
      '<dokumentstatus><dokument><doktyp>bet</doktyp></dokument>' +
      '<dokuppgift><uppgift><kod>rdbeslut</kod><text>Kammaren biföll.</text></uppgift></dokuppgift>' +
      '</dokumentstatus>';
    const status = docStatusFromXml(xml);
    expect(status.notes).toHaveLength(1);
    expect(status.notes[0]!.kod).toBe('rdbeslut');
    expect(status.notes[0]!.text.trim()).not.toBe('');
  });
});

describe('prepareReviewFiles', () => {
  it('classifies changed promise files and flags the outcome promotion as a hard finding', async () => {
    const root = setup();
    const result = await prepareReviewFiles({
      root,
      baseRef: 'base',
      headRef: 'HEAD',
      fetchText: async () => null,
    });
    expect(result.promiseFiles.map((f) => f.id).sort()).toEqual([
      'val2026-clean',
      'val2026-outcome',
    ]);
    const outcome = result.promiseFiles.find((f) => f.id === 'val2026-outcome')!;
    expect(outcome.hasHardFinding).toBe(true);
    expect(outcome.preflightFindings.some((f) => f.category === 'outcome_type_rule')).toBe(true);
    const clean = result.promiseFiles.find((f) => f.id === 'val2026-clean')!;
    expect(clean.hasHardFinding).toBe(false);
    expect(result.terms).toEqual(['2026-2030']);
  });

  it('reports a non-allow-listed changed path as a PR-level finding, via runPrLevelChecks', async () => {
    const root = setup();
    writeFileSync(join(root, 'stray-file.txt'), 'not allowed here');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'stray file');
    const result = await prepareReviewFiles({
      root,
      baseRef: 'base',
      headRef: 'HEAD',
      fetchText: async () => null,
    });
    expect(result.changedPaths).toContain('stray-file.txt');
  });
});

describe('runReview', () => {
  it('never sends a file with a hard preflight finding to the judge (AC3)', async () => {
    const root = setup();
    const judge = countingJudge();
    const report = await runReview({
      root,
      baseRef: 'base',
      headRef: 'HEAD',
      fetchText: async () => null,
      judge,
      judgeKind: 'fake',
      model: 'claude-haiku-5-5',
      rulesText: '#### Evidence constraints on the verdict\n\nTest rules.\n',
      maxCostUsd: 10,
      concurrency: 1,
    });
    // Only the clean promotion (no hard preflight finding) ever reaches the judge; the outcome
    // promotion's hard `outcome_type_rule` finding decides it without a model call.
    expect(judge.calls()).toBe(1);
    const outcome = report.files.find((f) => f.id === 'val2026-outcome')!;
    expect(outcome.decision).toBe('indefensible');
    expect(outcome.decided_by).toBe('preflight');
    const clean = report.files.find((f) => f.id === 'val2026-clean')!;
    expect(clean.decision).toBe('defensible');
    expect(clean.decided_by).toBe('judge');
    expect(report.status).toBe('complete');
    expect(report.totals).toEqual({
      changed_paths: 2,
      reviewed_promise_files: 2,
      defensible: 1,
      indefensible: 1,
      unjudged: 0,
    });
  });

  it('reports a file as unjudged (never defensible) when the budget cannot cover it (AC2)', async () => {
    const root = setup();
    const judge = countingJudge();
    const report = await runReview({
      root,
      baseRef: 'base',
      headRef: 'HEAD',
      fetchText: async () => null,
      judge,
      judgeKind: 'fake',
      model: 'claude-haiku-5-5',
      rulesText: '#### Evidence constraints on the verdict\n\nTest rules.\n',
      maxCostUsd: 0.0000001,
      concurrency: 1,
    });
    expect(judge.calls()).toBe(0);
    const clean = report.files.find((f) => f.id === 'val2026-clean')!;
    expect(clean.decision).toBe('unjudged');
    expect(clean.decided_by).toBe('unjudged');
    expect(clean.error).toBe('budget_exceeded');
    expect(report.status).toBe('budget_exceeded');
  });
});

/** A scratch repo with a single promise whose verdict is UNCHANGED but which adds one new `bet`
 * evidence entry — the one case `checkPlannedNotDecided` (hemsida-bss6.1) can flag regardless of
 * any verdict promotion. */
function setupPlannedBet(): string {
  const root = mkdtempSync(join(tmpdir(), 'review-data-pr-refetch-'));
  tmpDirs.push(root);
  const write = (rel: string, data: unknown) => {
    const path = join(root, rel);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
  };
  write(
    'src/data/2026-2030/promises/val2026-bet.json',
    promise({
      id: 'val2026-bet',
      verdict: {
        value: 'in_progress',
        reasoning: 'Ett förslag har lagts fram.',
        date: '2026-01-01',
      },
      evidence: [evidence({ kind: 'dir', dok_id: 'D0' })],
    }),
  );
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'test');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'base');
  git(root, 'branch', 'base');

  write(
    'src/data/2026-2030/promises/val2026-bet.json',
    promise({
      id: 'val2026-bet',
      verdict: {
        value: 'in_progress',
        reasoning: 'Ett förslag har lagts fram.',
        date: '2026-01-01',
      },
      evidence: [
        evidence({ kind: 'dir', dok_id: 'D0' }),
        evidence({ kind: 'bet', dok_id: 'B9', designation: 'Bet. 2026/27:X9' }),
      ],
    }),
  );
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'head');
  return root;
}

const UNDECIDED_BET_XML =
  '<dokumentstatus><dokument><doktyp>bet</doktyp></dokument></dokumentstatus>';
const DECIDED_BET_XML =
  '<dokumentstatus><dokument><doktyp>bet</doktyp></dokument>' +
  '<dokuppgift><uppgift><kod>rdbeslut</kod><text>Kammaren biföll.</text></uppgift></dokuppgift>' +
  '</dokumentstatus>';

describe('createTextFetcher + isUndecidedBet (the refetchIf wiring tools/review-data-pr.ts uses)', () => {
  it('refetches a cached-but-undecided bet and no longer flags it as planned_not_decided once the refetch shows it decided', async () => {
    const root = setupPlannedBet();
    const cacheDir = join(root, 'tools/out/riksdag-text');
    mkdirSync(cacheDir, { recursive: true });
    // The cached copy (e.g. restored from an older riksdag-text cache archive) is stale: the real
    // document has since been decided, but this review run's own cache still shows it planned.
    writeFileSync(join(cacheDir, 'B9.xml'), UNDECIDED_BET_XML);

    let fetchCalls = 0;
    const fetchText = createTextFetcher({
      cacheDir,
      refetchIf: (_dokId, cachedXml) => isUndecidedBet(cachedXml),
      fetch: async () => {
        fetchCalls++;
        return { ok: true, text: async () => DECIDED_BET_XML } as unknown as Response;
      },
      sleep: async () => undefined,
    });

    const prepared = await prepareReviewFiles({
      root,
      baseRef: 'base',
      headRef: 'HEAD',
      fetchText,
    });
    expect(fetchCalls).toBe(1);
    // The on-disk cache is updated too, same as `tools/fetch-riksdag-text.ts` leaves it.
    expect(readFileSync(join(cacheDir, 'B9.xml'), 'utf8')).toBe(DECIDED_BET_XML);

    const file = prepared.promiseFiles.find((f) => f.id === 'val2026-bet')!;
    expect(file.preflightFindings.some((f) => f.category === 'planned_not_decided')).toBe(false);
    expect(file.hasHardFinding).toBe(false);
  });

  it('without refetchIf, a stale cached-undecided bet keeps producing a false planned_not_decided finding', async () => {
    const root = setupPlannedBet();
    const cacheDir = join(root, 'tools/out/riksdag-text');
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(join(cacheDir, 'B9.xml'), UNDECIDED_BET_XML);
    // No refetchIf: the stale cached copy is used as is, exactly the bug this test guards against.
    const fetchText = createTextFetcher({ cacheDir });

    const prepared = await prepareReviewFiles({
      root,
      baseRef: 'base',
      headRef: 'HEAD',
      fetchText,
    });
    const file = prepared.promiseFiles.find((f) => f.id === 'val2026-bet')!;
    expect(file.preflightFindings.some((f) => f.category === 'planned_not_decided')).toBe(true);
    expect(file.hasHardFinding).toBe(true);
  });
});
