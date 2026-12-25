import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { StepSummary } from './lib/run-budget.ts';

// End to end CLI tests for --summary-out and the --ci-api-billing/--max-cost gate (hemsida-4np.21.7).
// write-reasoning.ts has no `fake` judge kind, so these tests never let the default `claude` judge
// actually reach a job: either zero jobs match the filter (the judge is constructed but never called,
// exercising a real "complete" run with no API traffic), or the budget guard trips on its pre-send
// estimate before any job is attempted (exercising "budget_exceeded" with no API traffic either). The
// "failed" case uses --judge api without --ci-api-billing, which throws during judge construction,
// before any request could be sent. Every test runs under its own scratch --root, never the real tree:
// a cached text in the developer's tools/out/reasoning-cache would leave nothing to send, so the budget
// guard would never trip.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

// One reasoned promise (legislative, ai-assessed in_progress), so --only this id builds exactly one job.
const PROMISE_ID = 'tido-summary-out-cli';

function setupLinkRun(): { scratchRoot: string; runName: string } {
  const scratchRoot = mkdtempSync(join(tmpdir(), 'write-reasoning-summary-out-'));
  cleanups.push(() => rmSync(scratchRoot, { recursive: true, force: true }));
  const runName = `cli-test-${randomUUID()}`;
  mkdirSync(join(scratchRoot, 'tools/out/link-runs', runName), { recursive: true });
  writeFileSync(join(scratchRoot, 'tools/out/link-runs', runName, 'results.json'), '[]');
  const promisesDir = join(scratchRoot, 'src/data/2022-2026/promises');
  mkdirSync(promisesDir, { recursive: true });
  writeFileSync(
    join(promisesDir, `${PROMISE_ID}.json`),
    JSON.stringify({
      id: PROMISE_ID,
      term: '2022-2026',
      title: 'Ett löfte',
      description: 'Ett löfte som används för att pröva --summary-out.',
      source: { id: 'tidoavtalet' },
      parties: ['M'],
      roles: { M: 'government' },
      type: 'legislative',
      area: 'Arbetsmarknad',
      verdict: {
        value: 'in_progress',
        assessedBy: 'ai',
        reasoning: 'placeholder',
        date: '2026-06-01',
      },
      evidence: [
        {
          kind: 'prop',
          dok_id: `${PROMISE_ID}-DOC`,
          designation: 'Prop. 2026/27:9',
          title: 'En proposition',
          date: '2026-05-01',
          url: `https://data.riksdagen.se/dokument/${PROMISE_ID}-DOC.html`,
          relevance: 'full',
          note: null,
        },
      ],
    }),
  );
  return { scratchRoot, runName };
}

function tmpSummaryPath(): { dir: string; path: string } {
  const dir = mkdtempSync(join(tmpdir(), 'write-reasoning-cli-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, path: join(dir, 'summary.json') };
}

function run(args: string[]): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(
      'node',
      ['--experimental-strip-types', join(root, 'tools/write-reasoning.ts'), ...args],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    const e = err as { status: number; stdout: string; stderr: string };
    return { status: e.status, stdout: e.stdout, stderr: e.stderr };
  }
}

function readSummary(path: string): StepSummary {
  return JSON.parse(readFileSync(path, 'utf8')) as StepSummary;
}

describe('write-reasoning.ts CLI --summary-out / --ci-api-billing gate', () => {
  it('rejects --ci-api-billing without --max-cost, before any request is sent', () => {
    const { scratchRoot, runName } = setupLinkRun();
    const result = run(['--run', runName, '--root', scratchRoot, '--ci-api-billing']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--ci-api-billing requires an explicit --max-cost/);
  });

  // hemsida-hmf2: justifies riksdag-incremental.ts's own `budget.remaining() <= 0` guard before ever
  // calling this script — a non-positive --max-cost throws here BEFORE the try/finally that writes
  // --summary-out, so a caller that invoked this with the shared ledger's exhausted remaining() would
  // get an uncaught crash (no summary file at all) rather than a clean `budget_exceeded` outcome.
  it('rejects a non-positive --max-cost, before any summary is written', () => {
    const { scratchRoot, runName } = setupLinkRun();
    const { path: summaryOut } = tmpSummaryPath();
    const result = run([
      '--run',
      runName,
      '--root',
      scratchRoot,
      '--max-cost',
      '0',
      '--summary-out',
      summaryOut,
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--max-cost must be positive/);
    expect(existsSync(summaryOut)).toBe(false);
  });

  it('writes a complete --summary-out when no job matches the filter (no judge call made)', () => {
    const { scratchRoot, runName } = setupLinkRun();
    const { path: summaryOut } = tmpSummaryPath();
    // An id-prefix that matches no real promise: the default `claude` judge is still constructed
    // (no credentials needed for that), but runReasoningJobs gets zero jobs and never calls it.
    const result = run([
      '--run',
      runName,
      '--root',
      scratchRoot,
      '--id-prefix',
      '__no-such-promise-prefix__',
      '--summary-out',
      summaryOut,
    ]);
    expect(result.status).toBe(0);
    const summary = readSummary(summaryOut);
    expect(summary.status).toBe('complete');
    expect(summary.sent).toBe(0);
    expect(summary.skipped).toBe(0);
    expect(summary.cost_usd).toBe(0);
  });

  it('writes a budget_exceeded --summary-out when the pre-send estimate exceeds --max-cost', () => {
    const { scratchRoot, runName } = setupLinkRun();
    const { path: summaryOut } = tmpSummaryPath();
    const result = run([
      '--run',
      runName,
      '--root',
      scratchRoot,
      '--only',
      PROMISE_ID,
      '--max-cost',
      '0.0000001',
      '--summary-out',
      summaryOut,
    ]);
    expect(result.status).not.toBe(0);
    const summary = readSummary(summaryOut);
    expect(summary.status).toBe('budget_exceeded');
    expect(summary.sent).toBe(0);
  });

  it('writes a failed --summary-out when the judge construction throws (api kind without the gate)', () => {
    const { scratchRoot, runName } = setupLinkRun();
    const { path: summaryOut } = tmpSummaryPath();
    const result = run([
      '--run',
      runName,
      '--root',
      scratchRoot,
      '--only',
      PROMISE_ID,
      '--judge',
      'api',
      '--model',
      'claude-sonnet-5-5',
      '--max-cost',
      '1',
      '--summary-out',
      summaryOut,
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--ci-api-billing/);
    const summary = readSummary(summaryOut);
    expect(summary.status).toBe('failed');
    expect(summary.sent).toBe(0);
  });

  it('writes a failed --summary-out on an early throw, before any input is even loaded (missing --run results file)', () => {
    // Reproduces the pre-fix bug where the try only started right before job-building was already
    // done: a --run name whose results.json does not exist throws while loading it, well before any
    // job is built or a judge constructed.
    const { path: summaryOut } = tmpSummaryPath();
    const { scratchRoot } = setupLinkRun();
    const result = run([
      '--run',
      `does-not-exist-${randomUUID()}`,
      '--root',
      scratchRoot,
      '--summary-out',
      summaryOut,
    ]);
    expect(result.status).not.toBe(0);
    const summary = readSummary(summaryOut);
    expect(summary.status).toBe('failed');
    expect(summary.sent).toBe(0);
  });

  it('writes a complete --summary-out on --dry-run, with no judge constructed', () => {
    const { scratchRoot, runName } = setupLinkRun();
    const { path: summaryOut } = tmpSummaryPath();
    const result = run([
      '--run',
      runName,
      '--root',
      scratchRoot,
      '--only',
      PROMISE_ID,
      '--dry-run',
      '--summary-out',
      summaryOut,
    ]);
    expect(result.status).toBe(0);
    const summary = readSummary(summaryOut);
    expect(summary.status).toBe('complete');
    expect(summary.sent).toBe(0);
  });
});

// hemsida-hmf2 (review round 3): a focused, fully isolated (`--judge fake --root <scratch>`, no
// real repo files touched) test of `--skipped-out` itself — the one promise whose job the fake
// judge is made to always reject (`FAKE_REASONING_FORCE_INVALID`) must be the ONLY id this writes,
// never the one that succeeds, proving `--skipped-out` reports exactly what is still on the
// placeholder rather than, say, every id this invocation was given.
describe('write-reasoning.ts CLI --skipped-out', () => {
  const term = '2022-2026';
  const OK_ID = 'tido-skipped-out-ok';
  const STUCK_ID = 'tido-skipped-out-stuck';

  function setupScratchRoot(): { scratchRoot: string; runName: string } {
    const scratchRoot = mkdtempSync(join(tmpdir(), 'write-reasoning-skipped-out-'));
    cleanups.push(() => rmSync(scratchRoot, { recursive: true, force: true }));
    const runName = `cli-test-${randomUUID()}`;
    mkdirSync(join(scratchRoot, 'tools/out/link-runs', runName), { recursive: true });
    writeFileSync(join(scratchRoot, 'tools/out/link-runs', runName, 'results.json'), '[]');
    const promisesDir = join(scratchRoot, 'src/data', term, 'promises');
    mkdirSync(promisesDir, { recursive: true });
    const write = (id: string, description: string) =>
      writeFileSync(
        join(promisesDir, `${id}.json`),
        JSON.stringify({
          id,
          term,
          title: 'Ett löfte',
          description,
          source: { id: 'tidoavtalet' },
          parties: ['M'],
          roles: { M: 'government' },
          type: 'legislative',
          area: 'Arbetsmarknad',
          verdict: {
            value: 'in_progress',
            assessedBy: 'ai',
            reasoning:
              'Ett dokument i riksdagens register visar att åtgärden pågår: Prop. 2026/27:9.',
            date: '2026-06-01',
          },
          evidence: [
            {
              kind: 'prop',
              dok_id: `${id}-DOC`,
              designation: 'Prop. 2026/27:9',
              title: 'En proposition',
              date: '2026-05-01',
              url: `https://data.riksdagen.se/dokument/${id}-DOC.html`,
              relevance: 'full',
              note: null,
            },
          ],
        }),
      );
    write(OK_ID, 'Ett vanligt löfte som den fejkade domaren kan skriva en giltig text för.');
    write(STUCK_ID, 'FAKE_REASONING_FORCE_INVALID: ett löfte vars text alltid underkänns.');
    return { scratchRoot, runName };
  }

  it('writes exactly the always-rejected id, never the one the fake judge resolves', () => {
    const { scratchRoot, runName } = setupScratchRoot();
    const { path: summaryOut } = tmpSummaryPath();
    const { dir } = tmpSummaryPath();
    const skippedOut = join(dir, 'skipped.json');
    const result = run([
      '--run',
      runName,
      '--term',
      term,
      '--id-prefix',
      'tido-skipped-out-',
      '--judge',
      'fake',
      '--root',
      scratchRoot,
      '--summary-out',
      summaryOut,
      '--skipped-out',
      skippedOut,
    ]);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const summary = readSummary(summaryOut);
    expect(summary.status).toBe('incomplete');

    const skipped = JSON.parse(readFileSync(skippedOut, 'utf8')) as string[];
    expect(skipped).toEqual([STUCK_ID]);

    // The resolved one really did get real prose written to its promise file, under the scratch root.
    const ok = JSON.parse(
      readFileSync(join(scratchRoot, `src/data/${term}/promises/${OK_ID}.json`), 'utf8'),
    ) as { verdict: { reasoning: string } };
    expect(ok.verdict.reasoning).toContain('Regeringen har arbetat vidare');
  });
});

// hemsida-5n3 (code review round 1 rework): the full CLI path from the dedicated completeness
// marker file (or an explicit --complete-through) through to the `completeThrough` value
// `reasoningProblems` actually enforces — proven via `--pin --dry-run`, which validates the given
// text against the job's own `completeThrough` before the dry-run return (no judge is ever
// constructed, so this never risks a real request). `--root` isolates everything from the real repo.
describe('write-reasoning.ts CLI --complete-through / completeness marker', () => {
  const term = '2022-2026';
  const PROMISE_ID = 'tido-complete-through-cli';
  const DATE = '2026-09-30';
  const registerClaim =
    'Regeringen lade i mars 2026 fram ett förslag om aktivitetskrav. ' +
    `Inget beslut har hittats i riksdagens register fram till den ${DATE}.`;

  function setupScratchRoot(): { scratchRoot: string; runName: string } {
    const scratchRoot = mkdtempSync(join(tmpdir(), 'write-reasoning-complete-through-'));
    cleanups.push(() => rmSync(scratchRoot, { recursive: true, force: true }));
    const runName = `cli-test-${randomUUID()}`;
    mkdirSync(join(scratchRoot, 'tools/out/link-runs', runName), { recursive: true });
    writeFileSync(join(scratchRoot, 'tools/out/link-runs', runName, 'results.json'), '[]');
    const promisesDir = join(scratchRoot, 'src/data', term, 'promises');
    mkdirSync(promisesDir, { recursive: true });
    writeFileSync(
      join(promisesDir, `${PROMISE_ID}.json`),
      JSON.stringify({
        id: PROMISE_ID,
        term,
        title: 'Ett löfte',
        description: 'Ett löfte som används för att pröva --complete-through.',
        source: { id: 'tidoavtalet' },
        parties: ['M'],
        roles: { M: 'government' },
        type: 'legislative',
        area: 'Arbetsmarknad',
        verdict: {
          value: 'in_progress',
          assessedBy: 'ai',
          reasoning: 'placeholder',
          date: '2026-06-01',
        },
        evidence: [
          {
            kind: 'prop',
            dok_id: `${PROMISE_ID}-DOC`,
            designation: 'Prop. 2026/27:9',
            title: 'En proposition',
            date: '2026-05-01',
            url: `https://data.riksdagen.se/dokument/${PROMISE_ID}-DOC.html`,
            relevance: 'full',
            note: null,
          },
        ],
      }),
    );
    return { scratchRoot, runName };
  }

  // hemsida-974o: a too-short text used to reach the pins file and the cache before the schema
  // rejected it on read-back.
  it('rejects a too-short --pin text without writing the pins file, the cache or the promise', () => {
    const { scratchRoot, runName } = setupScratchRoot();
    const promisePath = join(scratchRoot, `src/data/${term}/promises/${PROMISE_ID}.json`);
    const before = readFileSync(promisePath, 'utf8');
    const result = run([
      '--run',
      runName,
      '--term',
      term,
      '--root',
      scratchRoot,
      '--judge',
      'fake',
      '--pin',
      PROMISE_ID,
      '--text',
      'x',
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/pinned text rejected: too short/);
    expect(existsSync(join(scratchRoot, 'tools/reasoning-pins.json'))).toBe(false);
    const cacheDir = join(scratchRoot, 'tools/out/reasoning-cache');
    expect(existsSync(cacheDir) ? readdirSync(cacheDir) : []).toEqual([]);
    expect(readFileSync(promisePath, 'utf8')).toBe(before);
  });

  function pin(scratchRoot: string, runName: string, extraArgs: string[]) {
    return run([
      '--run',
      runName,
      '--term',
      term,
      '--only',
      PROMISE_ID,
      '--root',
      scratchRoot,
      '--pin',
      PROMISE_ID,
      '--text',
      registerClaim,
      '--dry-run',
      ...extraArgs,
    ]);
  }

  it('rejects the register claim when neither a marker file nor --complete-through exists', () => {
    const { scratchRoot, runName } = setupScratchRoot();
    const result = pin(scratchRoot, runName, []);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/pinned text rejected: claims there is no decision/);
  });

  it('accepts the register claim once --complete-through matches the date in the text', () => {
    const { scratchRoot, runName } = setupScratchRoot();
    const result = pin(scratchRoot, runName, ['--complete-through', DATE]);
    expect(result.status, result.stdout + result.stderr).toBe(0);
  });

  it('rejects the register claim when --complete-through names a DIFFERENT date', () => {
    const { scratchRoot, runName } = setupScratchRoot();
    const result = pin(scratchRoot, runName, ['--complete-through', '2026-01-01']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/pinned text rejected: claims there is no decision/);
  });

  it('falls back to the dedicated marker file on disk when --complete-through is omitted', () => {
    const { scratchRoot, runName } = setupScratchRoot();
    writeFileSync(
      join(scratchRoot, 'src/data', term, 'reasoning-completeness.json'),
      JSON.stringify({ completeThrough: DATE }),
    );
    const result = pin(scratchRoot, runName, []);
    expect(result.status, result.stdout + result.stderr).toBe(0);
  });

  it('never falls back to the ingest-only freshness watermark, even when it carries the same date', () => {
    const { scratchRoot, runName } = setupScratchRoot();
    // A bare ingest-only advance (Critical finding 1): freshness.json alone must never license the
    // claim, no matter what date it carries — only the dedicated marker file or --complete-through may.
    mkdirSync(join(scratchRoot, 'src/data'), { recursive: true });
    writeFileSync(
      join(scratchRoot, 'src/data/freshness.json'),
      JSON.stringify({
        datasets: {
          [`riksdag-${term}`]: {
            source: 'https://data.riksdagen.se/',
            fetchedAt: DATE,
            latestPeriod: DATE,
          },
        },
      }),
    );
    const result = pin(scratchRoot, runName, []);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/pinned text rejected: claims there is no decision/);
  });
});

describe('write-reasoning CLI --pin', () => {
  const PINNED_TEXT = 'Regeringen lade i maj 2026 fram ett förslag till riksdagen.';
  // Pins of other terms' promises, which a run for one term never builds a job for.
  const OTHER_PINS = {
    'val2018-ett-lofte': { key: 'a', reasoning: 'En text.', evidence: 'b' },
    'januari-ett-annat-lofte': { key: 'c', reasoning: 'En annan text.' },
  };

  function setupPins(): { scratchRoot: string; args: string[]; pinsPath: string } {
    const { scratchRoot, runName } = setupLinkRun();
    mkdirSync(join(scratchRoot, 'tools'), { recursive: true });
    const pinsPath = join(scratchRoot, 'tools/reasoning-pins.json');
    writeFileSync(pinsPath, JSON.stringify(OTHER_PINS, null, 2) + '\n');
    const args = [
      '--root',
      scratchRoot,
      '--run',
      runName,
      '--term',
      '2022-2026',
      '--only',
      PROMISE_ID,
      '--pin',
      PROMISE_ID,
      '--text',
      PINNED_TEXT,
    ];
    return { scratchRoot, args, pinsPath };
  }

  const promisePath = (scratchRoot: string) =>
    join(scratchRoot, 'src/data/2022-2026/promises', `${PROMISE_ID}.json`);

  it('keeps the pins of other promises and terms', () => {
    const { scratchRoot, args, pinsPath } = setupPins();
    const res = run(args);
    expect(res.status, res.stderr).toBe(0);
    const pins = JSON.parse(readFileSync(pinsPath, 'utf8'));
    expect(pins).toMatchObject(OTHER_PINS);
    expect(pins[PROMISE_ID].reasoning).toBe(PINNED_TEXT);
    expect(Object.keys(pins)).toHaveLength(3);
    expect(readFileSync(promisePath(scratchRoot), 'utf8')).toContain(PINNED_TEXT);
  });

  it('writes nothing on a dry run', () => {
    const { scratchRoot, args, pinsPath } = setupPins();
    const pinsBefore = readFileSync(pinsPath, 'utf8');
    const promiseBefore = readFileSync(promisePath(scratchRoot), 'utf8');
    const res = run([...args, '--dry-run']);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain('1 cached, 0 to write');
    expect(readFileSync(pinsPath, 'utf8')).toBe(pinsBefore);
    expect(readFileSync(promisePath(scratchRoot), 'utf8')).toBe(promiseBefore);
    expect(existsSync(join(scratchRoot, 'tools/out/reasoning-cache'))).toBe(false);
  });

  it('writes only the pinned promise when --only is omitted', () => {
    const { scratchRoot, args } = setupPins();
    const otherId = 'tido-pin-unrelated';
    const otherPath = join(scratchRoot, 'src/data/2022-2026/promises', `${otherId}.json`);
    const pinned = JSON.parse(readFileSync(promisePath(scratchRoot), 'utf8'));
    writeFileSync(otherPath, JSON.stringify({ ...pinned, id: otherId }));
    const otherBefore = readFileSync(otherPath, 'utf8');
    const { dir, path: summaryOut } = tmpSummaryPath();
    const skippedOut = join(dir, 'skipped.json');
    const withoutOnly = args.filter((a, i) => a !== '--only' && args[i - 1] !== '--only');
    // The fake judge would write a text for the other promise if the run reached it.
    const res = run([
      ...withoutOnly,
      '--judge',
      'fake',
      '--summary-out',
      summaryOut,
      '--skipped-out',
      skippedOut,
    ]);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain('1 promises, 1 cached, 0 to write');
    expect(readSummary(summaryOut)).toMatchObject({ sent: 0, total: 1 });
    expect(JSON.parse(readFileSync(skippedOut, 'utf8'))).toEqual([]);
    expect(readFileSync(promisePath(scratchRoot), 'utf8')).toContain(PINNED_TEXT);
    expect(readFileSync(otherPath, 'utf8')).toBe(otherBefore);
  });

  it.each([
    [['--only', 'tido-another-promise'], 'name different promises'],
    [['--repin-stale'], 'cannot be combined with --pin'],
  ])('rejects --pin with %j, writing nothing', (extra, message) => {
    const { scratchRoot, args, pinsPath } = setupPins();
    const pinsBefore = readFileSync(pinsPath, 'utf8');
    const promiseBefore = readFileSync(promisePath(scratchRoot), 'utf8');
    const res = run([...args, ...extra]);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain(message);
    expect(readFileSync(pinsPath, 'utf8')).toBe(pinsBefore);
    expect(readFileSync(promisePath(scratchRoot), 'utf8')).toBe(promiseBefore);
  });

  it('still rejects a bad text on a dry run', () => {
    const { args, pinsPath } = setupPins();
    const pinsBefore = readFileSync(pinsPath, 'utf8');
    const res = run([...args.slice(0, -1), 'Se Prop. 2026/27:9.', '--dry-run']);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('pinned text rejected');
    expect(readFileSync(pinsPath, 'utf8')).toBe(pinsBefore);
  });
});
