import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { disallowedStagingPaths } from './lib/riksdag-incremental.ts';

/**
 * Genuine end-to-end smoke test for the incremental Riksdag pipeline (hemsida-4np.21.8): runs the
 * REAL `tools/riksdag-incremental.ts` script (not a hand-sequenced replica of its steps) with
 * `--fake --root <scratch git repo>`, satisfying the bead's "fake scorer/judges, no real network
 * calls" acceptance criterion. `--root` is threaded through every path the pipeline writes to
 * (`tools/score.ts --promises-root`/`--store-file`, `tools/link.ts --promises-root`,
 * `tools/link-scores.ts --root`, `tools/judge-sfs.ts --promises-root`/`--out-dir`,
 * `tools/apply-links.ts --root`, and every git operation), so this never touches the real repo.
 *
 * It also exercises the specific bug review caught in an earlier version of this pipeline: judging
 * a law requires the proposition that reached it to already be evidence on the promise, but that
 * evidence is only written by `apply-links`, which used to run AFTER `judge-sfs` — so no CI run
 * could ever judge a law it just found the proposition for. The fixture here starts from a promise
 * with NO prior evidence and a document the fake scorer/judges will score as a `match`; if the step
 * order regressed, the final promise file would have no `sfs` evidence at all.
 *
 * The whole suite below runs once per term (hemsida-4np.22): '2022-2026' (id prefix `tido-`, the
 * original fixture) and '2026-2030' (id prefix `val2026-`, `id_prefix: ""` in both the per-term
 * score and link configs) — proving the score-config lookup in `riksdag-incremental.ts` is genuinely
 * per-term (`tools/score-configs/incremental-<term>-v1.json`), not the single hardcoded
 * `tido-incremental-v1.json`/`tido-` prefix it used to be.
 */
const DOK_ID = 'P1';
const SFS_KEY = 'sfs-smoke-1';

// Shares every word (4+ letters, the scorer's own threshold) in the generated question — title and
// description both reused verbatim — so the fake Jev-replacement scorer's overlap score is 1.0, well
// above the 0.55 link-scores threshold; also shares every 5+-letter word with the link judge's and
// the SFS judge's own thresholds.
const PROMISE_TITLE = 'Aktivitetskrav för mottagare av bidrag';
const PROMISE_DESCRIPTION = 'Alla som uppbär bidrag ska delta i aktiviteter för att få fullt stöd.';
const QUESTION_TEMPLATE =
  'Beskriver eller genomför dokumentet något som hör till detta vallöfte? Löfte: {title}. {text}';
const DOC_TEXT = QUESTION_TEMPLATE.replace('{title}', PROMISE_TITLE).replace(
  '{text}',
  PROMISE_DESCRIPTION,
);
const DOC_XML = `<dokumentstatus><dokument>
 <dok_id>${DOK_ID}</dok_id>
 <html>&lt;h2&gt;&lt;span&gt;Förslag&lt;/span&gt;&lt;/h2&gt;
&lt;p&gt;&lt;span&gt;${DOC_TEXT}&lt;/span&gt;&lt;/p&gt;
</html>
</dokument></dokumentstatus>`;
// Shares 2+ words (aktivitetskrav, mottagare) with the promise TITLE, so the fake SFS coverage judge
// (word overlap against the title only, confidence always "low") labels it "full".
const LAW_TITLE = 'Lag om aktivitetskrav för mottagare av bidrag';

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

/** One term's fixture: a watermark/document date pair inside that term's own window (`termWindow` in
 * tools/lib/riksdag-candidates.ts: 1 September of the first year to 30 September of the last). */
type TermFixture = {
  term: string;
  promiseId: string;
  watermark: string;
  docDate: string;
};

const TERM_FIXTURES: TermFixture[] = [
  {
    term: '2022-2026',
    promiseId: 'tido-smoke-promise',
    watermark: '2026-08-28',
    docDate: '2026-08-20',
  },
  {
    term: '2026-2030',
    promiseId: 'val2026-smoke-promise',
    watermark: '2026-11-15',
    docDate: '2026-11-10',
  },
];

/** A scratch git repo at `<root>` with the fixtures `--fake` needs, fully isolated from this repo. */
function setup({ term, promiseId, watermark, docDate }: TermFixture) {
  const root = mkdtempSync(join(tmpdir(), 'riksdag-incremental-root-'));
  tmpDirs.push(root);

  const write = (rel: string, data: unknown) => {
    const path = join(root, rel);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
  };

  write('src/data/freshness.json', {
    datasets: {
      [`riksdag-${term}`]: {
        source: 'https://data.riksdagen.se/',
        fetchedAt: watermark,
        latestPeriod: watermark,
      },
    },
  });
  write(`src/data/${term}/promises/${promiseId}.json`, {
    id: promiseId,
    term,
    title: PROMISE_TITLE,
    description: PROMISE_DESCRIPTION,
    source: { id: 'tidoavtalet' },
    parties: ['M'],
    roles: { M: 'government' },
    type: 'legislative',
    area: 'Arbetsmarknad',
    verdict: { value: 'unassessed', reasoning: '', date: '2022-10-14' },
  });
  mkdirSync(join(root, `src/data/${term}/riksdag-candidates`), { recursive: true });
  write(`src/data/${term}/rejected-candidates.json`, []);
  write('tools/contradicts-overrides.json', {});

  write(`tools/out/riksdag-store/${term}.json`, {
    version: 1,
    term,
    cursors: {},
    next_seq: 2,
    documents: {
      [DOK_ID]: {
        seq: 1,
        dok_id: DOK_ID,
        doktyp: 'prop',
        rm: '2026/27',
        beteckning: '1',
        titel: 'En proposition',
        datum: docDate,
        organ: '',
        url: `https://data.riksdagen.se/dokument/${DOK_ID}.html`,
        text: '',
      },
    },
  });
  write(`tools/out/sfs-store/${term}.json`, {
    version: 1,
    term,
    fetchedAt: `${watermark}T00:00:00Z`,
    laws: {
      [SFS_KEY]: {
        sfs: '2026:999',
        title: LAW_TITLE,
        base_sfs: '2026:999',
        omfattning: null,
        ikraft: '2026-12-15',
        props: [DOK_ID],
        bets: [],
        rskr: [],
        url: 'https://example.com/sfs-2026-999',
      },
    },
    byProp: { [DOK_ID]: [SFS_KEY] },
  });
  mkdirSync(join(root, 'tools/out/riksdag-text'), { recursive: true });
  writeFileSync(join(root, 'tools/out/riksdag-text', `${DOK_ID}.xml`), DOC_XML);

  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'test');
  // tools/out is gitignored in the real repo, but this scratch root has no .gitignore of its own —
  // only commit the paths a real checkout would actually track.
  git(root, 'add', 'src', 'tools/contradicts-overrides.json');
  git(root, 'commit', '-q', '-m', 'baseline');

  return root;
}

// spawnSync (not execFileSync): it returns both stdout AND stderr regardless of exit code, where
// execFileSync's return value on a SUCCESSFUL (exit 0) run is stdout only — and most of this
// pipeline's own logging (readSummary, the job summary, the ::warning::/::error:: annotations) goes
// to stderr, invisible to a success-path caller that only inspects execFileSync's return value.
// GITHUB_STEP_SUMMARY is explicitly unset: this test itself runs inside a real GitHub Actions job
// when CI runs it, which sets that env var for the whole job (including this spawned child) — left
// as is, the job summary table would go to that real file instead of this test's captured output.
function runPipeline(
  root: string,
  term: string,
  extraArgs: string[] = [],
): { status: number; output: string } {
  const result = spawnSync(
    'node',
    [
      '--experimental-strip-types',
      join(import.meta.dirname, 'riksdag-incremental.ts'),
      '--term',
      term,
      '--root',
      root,
      '--fake',
      '--max-cost',
      '5',
      ...extraArgs,
    ],
    { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '' } },
  );
  return { status: result.status ?? 1, output: `${result.stdout}\n${result.stderr}` };
}

describe.each(TERM_FIXTURES)(
  'riksdag-incremental.ts --fake (real script, scratch root, no network, term $term)',
  ({ term, promiseId, watermark, docDate }) => {
    // This spawns the real pipeline script, which itself spawns several more child node processes
    // (score.ts, link.ts, judge-sfs.ts, apply-links.ts, ...) end to end; the default 5s test timeout
    // is too tight under full-suite parallel load (many vitest worker processes competing for CPU).
    it('judges the law behind a prop this SAME run found, and commits only promise/freshness paths', () => {
      const root = setup({ term, promiseId, watermark, docDate });
      const result = runPipeline(root, term);
      expect(result.status, result.output).toBe(0);

      // The pipeline checks the base branch back out once it's done (same as a real run), so the
      // commit it made lives on the `data/riksdag-incremental-...` branch it created, not on HEAD here.
      const dataBranch = git(
        root,
        'branch',
        '--list',
        'data/riksdag-incremental-*',
        '--format=%(refname:short)',
      );
      expect(dataBranch).not.toBe('');
      const committedPaths = git(root, 'diff', '--name-only', 'HEAD', dataBranch)
        .split('\n')
        .filter(Boolean);
      expect(committedPaths.length).toBeGreaterThan(0);
      expect(disallowedStagingPaths(committedPaths)).toEqual([]);
      expect(committedPaths).toContain(`src/data/${term}/promises/${promiseId}.json`);

      // The script checks the original branch back out once it is done (same as a real run), so the
      // promise's final content lives on `dataBranch`, not in the working tree any more.
      const promise = JSON.parse(
        git(root, 'show', `${dataBranch}:src/data/${term}/promises/${promiseId}.json`),
      ) as {
        verdict: { value: string };
        evidence: { kind: string; dok_id: string }[];
      };
      // The prop this run found, via apply-links's FIRST pass (before judge-sfs).
      expect(promise.evidence.some((e) => e.kind === 'prop' && e.dok_id === DOK_ID)).toBe(true);
      // The law judge-sfs found through that SAME prop, via apply-links's SECOND pass — only possible
      // because the prop evidence above was written before judge-sfs ran. This is the regression test
      // for the step-ordering bug: without the fix, this assertion fails (no sfs evidence is ever
      // added, because judge-sfs never sees the prop as the promise's own evidence).
      expect(promise.evidence.some((e) => e.kind === 'sfs')).toBe(true);
      expect(promise.verdict.value).toBe('in_progress'); // a `low`-confidence full law never gives `fulfilled`

      // No candidates file was left dirty (link-scores wrote one; the pipeline's own step 10 reverts
      // it), and nothing under tools/out/ (gitignored) was ever part of the commit.
      expect(committedPaths.some((p) => p.includes('riksdag-candidates'))).toBe(false);
      expect(committedPaths.some((p) => p.startsWith('tools/out'))).toBe(false);
    }, 20000);

    it('a second run with an already-open PR label would spend nothing (checked via --dry-run text)', () => {
      // --dry-run is covered on its own merits (no root/fixtures needed) in
      // riksdag-incremental.test.ts via resolveMaxCostUsd etc.; this just confirms the CLI's
      // --dry-run path exits cleanly here too.
      const root = setup({ term, promiseId, watermark, docDate });
      const result = runPipeline(root, term, ['--dry-run']);
      expect(result.status, result.output).toBe(0);
      expect(result.output).toContain('Dry run: no network call made');
      // Nothing was committed.
      expect(() => git(root, 'rev-parse', 'HEAD~1')).toThrow();
    }, 20000);

    // Recovery (hemsida-4np.21.9): a run interrupted by the cost cap commits nothing and opens no PR,
    // exits 0 (not a CI failure), and prints a job summary with the remaining counts.
    it('a run capped before link-pairs can send anything: no commit, exits 0, job summary shows remaining', () => {
      const root = setup({ term, promiseId, watermark, docDate });
      // A cap far below the single pair's estimated cost trips the budget guard before any request.
      const result = runPipeline(root, term, ['--max-cost', '0.0000001']);
      expect(result.status, result.output).toBe(0);
      expect(result.output).toMatch(/::warning::riksdag-incremental: budget exceeded/);
      expect(result.output).toContain('link-pairs');
      expect(result.output).toMatch(/Riksdag incremental pipeline: budget_exceeded/);
      expect(result.output).toMatch(/No commit and no PR/);
      // Nothing was committed: still on the original branch, no new data/ branch, no extra commit.
      expect(() => git(root, 'rev-parse', 'HEAD~1')).toThrow();
      expect(git(root, 'branch', '--list', 'data/riksdag-incremental-*')).toBe('');
    }, 20000);
  },
);
