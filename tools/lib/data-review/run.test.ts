import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createReviewTextFetcher } from './text-fetcher.ts';
import { writeJsonAtomic } from '../json.ts';
import { createTextFetcher } from '../riksdag-text.ts';
import { createBudget } from '../run-budget.ts';
import { promiseSchema } from '../schema.ts';
import { createReviewFileCache } from './cache.ts';
import {
  finalizeJudgement,
  FileJudgementError,
  reviewCacheKey,
  type FileJudge,
  type FileJudgeResult,
} from './judge.ts';
import { buildReviewSystemPrompt, rulesHash } from './prompt.ts';
import {
  docStatusFromXml,
  prepareFile,
  prepareReviewFiles,
  reviewCandidate,
  runReview,
  showAt,
} from './run.ts';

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

/** A scratch repo with `n` clean promotions (no preflight hard findings, so every file reaches the
 * judge), for the `judgeFiles`/`runReview` budget tests below — same shape as `setup()`'s
 * `val2026-clean` file, repeated `n` times with distinct ids/paths. */
function setupManyClean(n: number): string {
  const root = mkdtempSync(join(tmpdir(), 'review-data-pr-run-many-'));
  tmpDirs.push(root);
  const write = (rel: string, data: unknown) => {
    const path = join(root, rel);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
  };
  const idFor = (i: number) => `val2026-many-${String(i).padStart(2, '0')}`;
  const pathFor = (i: number) => `src/data/2026-2030/promises/${idFor(i)}.json`;

  for (let i = 0; i < n; i++) {
    write(
      pathFor(i),
      promise({
        id: idFor(i),
        verdict: { value: 'unassessed', reasoning: '', date: '2026-01-01' },
      }),
    );
  }
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'test');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'base');
  git(root, 'branch', 'base');

  for (let i = 0; i < n; i++) {
    write(
      pathFor(i),
      promise({
        id: idFor(i),
        verdict: {
          value: 'in_progress',
          reasoning: 'Regeringen har tillsatt en utredning om detta.',
          date: '2026-11-01',
        },
        evidence: [evidence({ kind: 'dir', dok_id: `D${i}` })],
      }),
    );
  }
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

  it('does not report a NEW-promise-file finding when the base file exists but fails schema parsing', async () => {
    // A base file that fails the (possibly since-tightened) promise schema also leaves `base`
    // undefined, same as a genuinely new file — but it must NOT get the new-file hard finding
    // (code review on hemsida-rbfg.2: `isNewFile` must come from `baseText === undefined`, never
    // from `base === undefined`, which this invalid-but-present base would otherwise trigger).
    const root = mkdtempSync(join(tmpdir(), 'review-data-pr-invalid-base-'));
    tmpDirs.push(root);
    const write = (rel: string, data: unknown) => {
      const p = join(root, rel);
      mkdirSync(join(p, '..'), { recursive: true });
      writeFileSync(p, JSON.stringify(data, null, 2));
    };
    const path = 'src/data/2026-2030/promises/val2026-invalid-base.json';
    write(
      path,
      promise({
        id: 'val2026-invalid-base',
        // Not a value `verdictValueSchema` accepts: fails `promiseSchema.safeParse`, so `base`
        // stays undefined even though the base file itself exists on disk.
        verdict: { value: 'this-is-not-a-real-verdict', reasoning: '', date: '2026-01-01' },
      }),
    );
    git(root, 'init', '-q');
    git(root, 'config', 'user.email', 'test@example.com');
    git(root, 'config', 'user.name', 'test');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'base');
    git(root, 'branch', 'base');
    write(
      path,
      promise({
        id: 'val2026-invalid-base',
        verdict: { value: 'unassessed', reasoning: '', date: '2026-02-01' },
      }),
    );
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'head');

    const result = await prepareReviewFiles({
      root,
      baseRef: 'base',
      headRef: 'HEAD',
      fetchText: async () => null,
    });
    const file = result.promiseFiles.find((f) => f.id === 'val2026-invalid-base')!;
    expect(file.base).toBeUndefined();
    expect(
      file.preflightFindings.some(
        (f) => f.category === 'other_rule_violation' && f.detail.includes('NEW promise file'),
      ),
    ).toBe(false);
    expect(file.hasHardFinding).toBe(false);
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

  it(
    'stops sending/billing further files once a BILLED judge error overruns the cap, and reports ' +
      'status budget_exceeded rather than incomplete (code review round 4 on hemsida-rbfg.5: a ' +
      'judge that throws a FileJudgementError with a real cost must not let judgeFiles keep ' +
      'sending every later file regardless of the cap)',
    async () => {
      const root = setupManyClean(5);
      let calls = 0;
      // Every call SUCCEEDS (a real, valid judgement) but reports a real cost well above its own
      // pre-send estimate — the "success-path overspend" the round-4 review traced the bug to
      // (run.ts's `judgeOne`, the `opts.budget.record` call right after a successful `judge()`).
      const costlyJudge: FileJudge = {
        kind: 'fake-costly',
        async judge(): Promise<FileJudgeResult> {
          calls++;
          return {
            ...finalizeJudgement({ findings: [], confidence: 'high', summary_en: 'ok' }),
            tokens: 10,
            cost_usd: 0.2,
          };
        },
      };
      const report = await runReview({
        root,
        baseRef: 'base',
        headRef: 'HEAD',
        fetchText: async () => null,
        judge: costlyJudge,
        judgeKind: 'fake',
        model: 'claude-haiku-5-5',
        rulesText: '#### Evidence constraints on the verdict\n\nTest rules.\n',
        maxCostUsd: 0.3,
        concurrency: 1,
      });
      // The 1st call's $0.20 fits under the $0.30 cap and is recorded; the 2nd call's $0.20 would
      // bring cumulative spend to $0.40, well past the cap (plus tolerance), so `Budget.record`
      // throws and judgeOne reports it `unjudged`/`budget_exceeded`. Calls must stop there, not
      // run through all 5 files regardless of the cap.
      expect(calls).toBe(2);
      expect(report.status).toBe('budget_exceeded');
      const unjudgedFiles = report.files.filter((f) => f.decision === 'unjudged');
      expect(unjudgedFiles).toHaveLength(4);
      for (const f of unjudgedFiles) {
        expect(f.error).toMatch(/^budget_exceeded/);
      }
      expect(report.files.filter((f) => f.decision === 'defensible')).toHaveLength(1);
      expect(report.spend.cap_usd).toBeDefined();
      // The 2nd call's real $0.20 is still recorded via `recordRegardless` (hemsida-50gr) even
      // though `Budget.record` threw for it — the ledger must reflect the real $0.40 billed, not
      // silently cap itself at the $0.30 budget.
      expect(report.spend.spent_usd).toBeCloseTo(0.4);
    },
  );

  it('also stops when the overrun is on a judge call that FAILED with a known cost', async () => {
    const root = setupManyClean(5);
    let calls = 0;
    const failingCostlyJudge: FileJudge = {
      kind: 'fake-failing-costly',
      async judge(): Promise<FileJudgeResult> {
        calls++;
        throw new FileJudgementError('boom', 0.2);
      },
    };
    const report = await runReview({
      root,
      baseRef: 'base',
      headRef: 'HEAD',
      fetchText: async () => null,
      judge: failingCostlyJudge,
      judgeKind: 'fake',
      model: 'claude-haiku-5-5',
      rulesText: '#### Evidence constraints on the verdict\n\nTest rules.\n',
      maxCostUsd: 0.3,
      concurrency: 1,
    });
    expect(calls).toBe(2);
    // The first file's ordinary judge error outranks `budget_exceeded` in the run status.
    expect(report.status).toBe('incomplete');
    expect(report.spend.spent_usd).toBeCloseTo(0.4);
    expect(report.files.filter((f) => f.error === 'boom')).toHaveLength(1);
    expect(report.files.filter((f) => f.error?.startsWith('budget_exceeded'))).toHaveLength(4);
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

describe('createReviewTextFetcher (the fetcher tools/review-data-pr.ts uses)', () => {
  it('is the only fetcher the CLI constructs, on both the report and the --apply path', () => {
    // The CLI runs on import, so its wiring is checked on its source (hemsida-rakl).
    const cli = readFileSync(resolve(import.meta.dirname, '../../review-data-pr.ts'), 'utf8');
    expect(cli.match(/createReviewTextFetcher\(root\)/g)).toHaveLength(2);
    expect(cli).not.toMatch(/createTextFetcher\(/);
  });

  it('refetches a cached-but-undecided bet and no longer flags it as planned_not_decided once the refetch shows it decided', async () => {
    const root = setupPlannedBet();
    const cacheDir = join(root, 'tools/out/riksdag-text');
    mkdirSync(cacheDir, { recursive: true });
    // The cached copy (e.g. restored from an older riksdag-text cache archive) is stale: the real
    // document has since been decided, but this review run's own cache still shows it planned.
    writeFileSync(join(cacheDir, 'B9.xml'), UNDECIDED_BET_XML);

    let fetchCalls = 0;
    const fetchText = createReviewTextFetcher(root, {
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

const CANDIDATE_PATH = 'src/data/2026-2030/promises/val2026-clean.json';
const RULES_TEXT = '#### Evidence constraints on the verdict\n\nTest rules.\n';

describe('reviewCandidate (hemsida-rbfg.2)', () => {
  it(
    'yields the same reviewCacheKey and FileReviewResult (minus cost) as runReview over a ' +
      'committed copy, and a second runReview is then a cache hit with no new judge call (AC2)',
    async () => {
      const root = setup();
      const base = promiseSchema.parse(JSON.parse(showAt(root, 'base', CANDIDATE_PATH)!));
      const candidate = promiseSchema.parse(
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

      const judge = countingJudge();
      const cache = createReviewFileCache(join(root, 'tools/out/data-review-cache'));
      const budget = createBudget(10);

      const candidateResult = await reviewCandidate({
        path: CANDIDATE_PATH,
        id: 'val2026-clean',
        term: '2026-2030',
        base,
        candidate,
        fetchText: async () => null,
        judge,
        judgeKind: 'fake',
        model: 'claude-haiku-5-5',
        rulesText: RULES_TEXT,
        cache,
        budget,
      });
      expect(judge.calls()).toBe(1);
      // A real (non-cached) judge call must charge the caller-supplied Budget, same as a
      // first-pass file going through `judgeFiles`.
      expect(budget.summary().spent_usd).toBeGreaterThan(0);

      // The same cache key `judgeOne` computed inside `reviewCandidate`, derived independently via
      // `prepareFile` (the exact pipeline `reviewCandidate` uses under the hood) to check it
      // against the committed-head review's own key below, per AC2's "same reviewCacheKey".
      const candidateFile = await prepareFile({
        path: CANDIDATE_PATH,
        id: 'val2026-clean',
        term: '2026-2030',
        base,
        head: candidate,
        isNewFile: false,
        fetchText: async () => null,
      });
      const systemPrompt = buildReviewSystemPrompt(RULES_TEXT);
      const rulesHashHex = rulesHash(RULES_TEXT);
      const candidateKey = reviewCacheKey(
        'fake',
        'claude-haiku-5-5',
        rulesHashHex,
        systemPrompt,
        candidateFile.context,
      );
      expect(cache.get(candidateKey)).toBeDefined();

      // Write the SAME candidate content to head, byte for byte, the way the retry loop
      // (hemsida-rbfg.5/.6) writes an accepted candidate, and review it the ordinary way.
      writeJsonAtomic(join(root, CANDIDATE_PATH), candidate);
      git(root, 'add', '.');
      git(root, 'commit', '-q', '-m', 'commit candidate');

      const report = await runReview({
        root,
        baseRef: 'base',
        headRef: 'HEAD',
        fetchText: async () => null,
        judge,
        judgeKind: 'fake',
        model: 'claude-haiku-5-5',
        rulesText: RULES_TEXT,
        maxCostUsd: 10,
        concurrency: 1,
        cache,
      });
      // Cache hit: no new judge call for the now-committed candidate.
      expect(judge.calls()).toBe(1);

      const headResult = report.files.find((f) => f.id === 'val2026-clean')!;
      const { cost_usd: _candidateCost, ...candidateWithoutCost } = candidateResult;
      const { cost_usd: _headCost, ...headWithoutCost } = headResult;
      expect(headWithoutCost).toEqual(candidateWithoutCost);
    },
  );

  it('charges the caller-supplied Budget on a FileJudgementError with a known cost, and reports unjudged (AC3)', async () => {
    const root = setup();
    const base = promiseSchema.parse(JSON.parse(showAt(root, 'base', CANDIDATE_PATH)!));
    const candidate = promiseSchema.parse(
      promise({
        id: 'val2026-clean',
        verdict: { value: 'in_progress', reasoning: 'x', date: '2026-11-01' },
        evidence: [evidence({ kind: 'dir', dok_id: 'D1' })],
      }),
    );
    const failingJudge: FileJudge = {
      kind: 'fake',
      judge: async () => {
        throw new FileJudgementError('boom', 0.01);
      },
    };
    const budget = createBudget(10);
    const cache = createReviewFileCache(join(root, 'tools/out/data-review-cache'));

    const result = await reviewCandidate({
      path: CANDIDATE_PATH,
      id: 'val2026-clean',
      term: '2026-2030',
      base,
      candidate,
      fetchText: async () => null,
      judge: failingJudge,
      judgeKind: 'fake',
      model: 'claude-haiku-5-5',
      rulesText: RULES_TEXT,
      cache,
      budget,
    });
    expect(result.decision).toBe('unjudged');
    expect(result.decided_by).toBe('unjudged');
    expect(result.error).toBe('boom');
    expect(budget.summary().spent_usd).toBe(0.01);
  });

  it('does not cache a judgement whose cost the budget refused to record', async () => {
    const root = setup();
    const base = promiseSchema.parse(JSON.parse(showAt(root, 'base', CANDIDATE_PATH)!));
    const candidate = promiseSchema.parse(
      promise({
        id: 'val2026-clean',
        verdict: { value: 'in_progress', reasoning: 'x', date: '2026-11-01' },
        evidence: [evidence({ kind: 'dir', dok_id: 'D1' })],
      }),
    );
    let calls = 0;
    const judge: FileJudge = {
      kind: 'fake',
      async judge(): Promise<FileJudgeResult> {
        calls++;
        return {
          ...finalizeJudgement({ findings: [], confidence: 'high', summary_en: 'ok' }),
          tokens: 10,
          cost_usd: 100,
        };
      },
    };
    const cache = createReviewFileCache(join(root, 'tools/out/data-review-cache'));
    const run = () =>
      reviewCandidate({
        path: CANDIDATE_PATH,
        id: 'val2026-clean',
        term: '2026-2030',
        base,
        candidate,
        fetchText: async () => null,
        judge,
        judgeKind: 'fake',
        model: 'claude-haiku-5-5',
        rulesText: RULES_TEXT,
        cache,
        budget: createBudget(0.5),
      });

    expect((await run()).decision).toBe('unjudged');
    expect((await run()).decision).toBe('unjudged');
    expect(calls).toBe(2);
  });

  it('reports unjudged/budget_exceeded (never calling the judge) when the estimate does not fit, exactly like a first-pass file (AC3)', async () => {
    const root = setup();
    const base = promiseSchema.parse(JSON.parse(showAt(root, 'base', CANDIDATE_PATH)!));
    const candidate = promiseSchema.parse(
      promise({
        id: 'val2026-clean',
        verdict: { value: 'in_progress', reasoning: 'x', date: '2026-11-01' },
        evidence: [evidence({ kind: 'dir', dok_id: 'D1' })],
      }),
    );
    const judge = countingJudge();
    const budget = createBudget(0.0000001);
    const cache = createReviewFileCache(join(root, 'tools/out/data-review-cache'));

    const result = await reviewCandidate({
      path: CANDIDATE_PATH,
      id: 'val2026-clean',
      term: '2026-2030',
      base,
      candidate,
      fetchText: async () => null,
      judge,
      judgeKind: 'fake',
      model: 'claude-haiku-5-5',
      rulesText: RULES_TEXT,
      cache,
      budget,
    });
    expect(judge.calls()).toBe(0);
    expect(result.decision).toBe('unjudged');
    expect(result.decided_by).toBe('unjudged');
    expect(result.error).toBe('budget_exceeded');
    expect(budget.summary().spent_usd).toBe(0);
  });
});
