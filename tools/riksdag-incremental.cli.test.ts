import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

// A document link-pairs could never find in its own window, and an evidence designation so
// write-reasoning's placeholder-straggler scan (hasPlaceholderReasoning) sees the promise below as
// needing reasoning even though nothing THIS run touched it.
const STRAGGLER_DESIGNATION = 'Prop. 2026/27:77';

/**
 * Adds, commits (a SEPARATE commit, after the baseline) and optionally locks a "straggler" promise:
 * already has evidence and apply-links' mechanical placeholder reasoning (containing the evidence's
 * own designation) from a run earlier than this test — exactly the shape hemsida-hmf2's
 * `hasPlaceholderReasoning` straggler scan must pick up on its own, since nothing in THIS run's own
 * link-pairs/apply-links output ever touches it.
 *   - `forceInvalid`: the description carries `createFakeReasoningJudge`'s sentinel, so the fake judge
 *     always returns an absence-claim text the validator rejects — 4 attempts, then gives up, keeping
 *     the placeholder (write-reasoning's `incomplete` path).
 *   - `readOnly`: chmod 0o444 AFTER committing, so write-reasoning's own per-file promise update
 *     throws (EACCES) when it tries to replace the placeholder — the `failed` path (hemsida-hmf2's
 *     fix: a crash finalizing output must never be reported as a lesser status).
 */
function addStraggler(
  root: string,
  term: string,
  id: string,
  opts: { forceInvalid?: boolean; readOnly?: boolean } = {},
): void {
  const path = join(root, `src/data/${term}/promises/${id}.json`);
  writeFileSync(
    path,
    JSON.stringify(
      {
        id,
        term,
        title: 'Ett tidigare bedömt löfte',
        description: opts.forceInvalid
          ? 'FAKE_REASONING_FORCE_INVALID: ett löfte som redan fått en provisorisk motivering.'
          : 'Ett löfte som redan fått en provisorisk motivering vid en tidigare körning.',
        source: { id: 'tidoavtalet' },
        parties: ['M'],
        roles: { M: 'government' },
        type: 'legislative',
        area: 'Arbetsmarknad',
        verdict: {
          value: 'in_progress',
          assessedBy: 'ai',
          reasoning: `Regeringen har lagt fram ${STRAGGLER_DESIGNATION} om detta.`,
          date: '2026-06-01',
        },
        evidence: [
          {
            kind: 'prop',
            dok_id: 'STRAG1',
            designation: STRAGGLER_DESIGNATION,
            title: 'En tidigare proposition',
            date: '2026-05-01',
            url: 'https://data.riksdagen.se/dokument/STRAG1.html',
            relevance: 'full',
            note: null,
          },
        ],
      },
      null,
      2,
    ),
  );
  git(root, 'add', `src/data/${term}/promises/${id}.json`);
  git(root, 'commit', '-q', '-m', 'add straggler promise');
  if (opts.readOnly) chmodSync(path, 0o444);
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
  extraEnv: Record<string, string | undefined> = {},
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
    {
      encoding: 'utf8',
      // `extraEnv`'s `undefined` values UNSET a key (e.g. GITHUB_RUN_ID, which this test itself runs
      // under in CI) rather than passing through the literal string "undefined" — spawnSync stringifies
      // every value it's given, so simply spreading `{ KEY: undefined }` into `process.env` would not
      // remove it.
      env: Object.fromEntries(
        Object.entries({ ...process.env, GITHUB_STEP_SUMMARY: '', ...extraEnv }).filter(
          ([, v]) => v !== undefined,
        ),
      ) as Record<string, string>,
    },
  );
  return { status: result.status ?? 1, output: `${result.stdout}\n${result.stderr}` };
}

describe.each(TERM_FIXTURES)(
  'riksdag-incremental.ts --fake (real script, scratch root, no network, term $term)',
  ({ term, promiseId, watermark, docDate }) => {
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
    });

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
    });

    // Recovery (hemsida-4np.21.9): a run interrupted by the cost cap commits nothing and opens no PR,
    // exits 0 (not a CI failure), and prints a job summary with the remaining counts. Still true after
    // hemsida-hmf2: a capped step with literally nothing usable behaves exactly as a full abort,
    // because `shouldOpenPr` finds no promise change and no watermark advance either way.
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
    });

    // hemsida-hmf2 (acceptance criterion 2 and 5): judge-sfs ending budget_exceeded no longer aborts
    // the run. link-pairs' prop evidence (step 6, written before judge-sfs ever runs) is still
    // committed; judge-sfs itself gets skipped once the shared budget is gone rather than crashing on
    // a doomed --max-cost. The run exits 0 with a warning that says the run DID commit.
    it('judge-sfs capped after link-pairs spends its share: prop evidence still committed, exits 0 with a warning', () => {
      const root = setup({ term, promiseId, watermark, docDate });
      // Affords link-pairs' one real request (~$0.0017) but leaves far less than judge-sfs' one real
      // request (~$0.0152) needs, so judge-sfs's own budget guard reports budget_exceeded.
      const result = runPipeline(root, term, ['--max-cost', '0.005']);
      expect(result.status, result.output).toBe(0);
      expect(result.output).toContain('judge-sfs');
      expect(result.output).toMatch(
        /::warning::riksdag-incremental: budget exceeded at step "judge-sfs"/,
      );
      expect(result.output).toContain('committed what this run DID finish');
      expect(result.output).not.toMatch(/No commit and no PR/);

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
      expect(committedPaths).toContain(`src/data/${term}/promises/${promiseId}.json`);
      const promise = JSON.parse(
        git(root, 'show', `${dataBranch}:src/data/${term}/promises/${promiseId}.json`),
      ) as { evidence: { kind: string; dok_id: string }[] };
      // The prop link-pairs/apply-links found is committed...
      expect(promise.evidence.some((e) => e.kind === 'prop' && e.dok_id === DOK_ID)).toBe(true);
      // ...but no sfs evidence, since judge-sfs itself never ran this time.
      expect(promise.evidence.some((e) => e.kind === 'sfs')).toBe(false);
    });

    // hemsida-hmf2 (acceptance criterion 4): a step ending `failed` — a genuine error, not a budget
    // cap or a validator exhaustion — still aborts the WHOLE run with no commit at all, even though
    // link-pairs already succeeded and wrote real evidence to the working tree. Forced here by
    // corrupting the sfs-store file's schema (`version` must be the literal `1`), which makes
    // judge-sfs throw before it ever constructs a judge or spends anything; its top-level try/finally
    // still writes a `{ status: "failed" }` summary, which is exactly what `runBilled` must treat as a
    // real abort rather than a partial success.
    it('judge-sfs ending "failed" still aborts the whole run: no commit at all, exits 1', () => {
      const root = setup({ term, promiseId, watermark, docDate });
      const sfsStorePath = join(root, 'tools/out/sfs-store', `${term}.json`);
      const sfsStore = JSON.parse(readFileSync(sfsStorePath, 'utf8')) as { version: number };
      writeFileSync(sfsStorePath, JSON.stringify({ ...sfsStore, version: 2 }));

      const result = runPipeline(root, term, ['--max-cost', '5']);
      expect(result.status, result.output).not.toBe(0);
      // Nothing was committed: still on the original branch, no new data/ branch at all — not even
      // link-pairs' own evidence, which this run did successfully judge before judge-sfs failed.
      expect(() => git(root, 'rev-parse', 'HEAD~1')).toThrow();
      expect(git(root, 'branch', '--list', 'data/riksdag-incremental-*')).toBe('');
    });
  },
);

/**
 * hemsida-hmf2 (acceptance criterion 1): link-pairs itself ending budget_exceeded, with one pair
 * actually judged and one left over, must not discard the judged one — apply-links (step 6) still
 * writes its evidence, and the run commits it. Two independent promise/document pairs (distinct
 * vocabulary each, so the fake scorer/judge never cross-matches one promise's words against the
 * other's document) let a cost cap sit between "affords one" and "affords both".
 */
describe('riksdag-incremental.ts --fake: link-pairs ending budget_exceeded with a partial judgement', () => {
  const term = '2022-2026';
  const DOC_ID_1 = 'L1';
  const DOC_ID_2 = 'L2';
  const PROMISE_ID_1 = 'tido-smoke-promise-one';
  const PROMISE_ID_2 = 'tido-smoke-promise-two';
  const TITLE_1 = 'Aktivitetskrav för mottagare av bidrag';
  const DESC_1 = 'Alla som uppbär bidrag ska delta i aktiviteter för att få fullt stöd.';
  const TITLE_2 = 'Fler bostäder genom förenklade regler';
  const DESC_2 = 'Kommunerna ska kunna bygga fler bostäder snabbare genom enklare byggregler.';
  const watermark = '2026-08-28';
  const docDate = '2026-08-20';

  function docXml(dokId: string, title: string, desc: string): string {
    const text = QUESTION_TEMPLATE.replace('{title}', title).replace('{text}', desc);
    return `<dokumentstatus><dokument>
 <dok_id>${dokId}</dok_id>
 <html>&lt;h2&gt;&lt;span&gt;Förslag&lt;/span&gt;&lt;/h2&gt;
&lt;p&gt;&lt;span&gt;${text}&lt;/span&gt;&lt;/p&gt;
</html>
</dokument></dokumentstatus>`;
  }

  function setupTwoPairs(): string {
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
    for (const [id, title, desc] of [
      [PROMISE_ID_1, TITLE_1, DESC_1],
      [PROMISE_ID_2, TITLE_2, DESC_2],
    ] as const) {
      write(`src/data/${term}/promises/${id}.json`, {
        id,
        term,
        title,
        description: desc,
        source: { id: 'tidoavtalet' },
        parties: ['M'],
        roles: { M: 'government' },
        type: 'legislative',
        area: 'Arbetsmarknad',
        verdict: { value: 'unassessed', reasoning: '', date: '2022-10-14' },
      });
    }
    mkdirSync(join(root, `src/data/${term}/riksdag-candidates`), { recursive: true });
    write(`src/data/${term}/rejected-candidates.json`, []);
    write('tools/contradicts-overrides.json', {});
    write(`tools/out/riksdag-store/${term}.json`, {
      version: 1,
      term,
      cursors: {},
      next_seq: 3,
      documents: {
        [DOC_ID_1]: {
          seq: 1,
          dok_id: DOC_ID_1,
          doktyp: 'prop',
          rm: '2026/27',
          beteckning: '1',
          titel: 'En proposition',
          datum: docDate,
          organ: '',
          url: `https://data.riksdagen.se/dokument/${DOC_ID_1}.html`,
          text: '',
        },
        [DOC_ID_2]: {
          seq: 2,
          dok_id: DOC_ID_2,
          doktyp: 'prop',
          rm: '2026/27',
          beteckning: '2',
          titel: 'En annan proposition',
          datum: docDate,
          organ: '',
          url: `https://data.riksdagen.se/dokument/${DOC_ID_2}.html`,
          text: '',
        },
      },
    });
    write(`tools/out/sfs-store/${term}.json`, {
      version: 1,
      term,
      fetchedAt: `${watermark}T00:00:00Z`,
      laws: {},
      byProp: {},
    });
    mkdirSync(join(root, 'tools/out/riksdag-text'), { recursive: true });
    writeFileSync(
      join(root, 'tools/out/riksdag-text', `${DOC_ID_1}.xml`),
      docXml(DOC_ID_1, TITLE_1, DESC_1),
    );
    writeFileSync(
      join(root, 'tools/out/riksdag-text', `${DOC_ID_2}.xml`),
      docXml(DOC_ID_2, TITLE_2, DESC_2),
    );

    git(root, 'init', '-q');
    git(root, 'config', 'user.email', 'test@example.com');
    git(root, 'config', 'user.name', 'test');
    git(root, 'add', 'src', 'tools/contradicts-overrides.json');
    git(root, 'commit', '-q', '-m', 'baseline');
    return root;
  }

  it('judges one pair, leaves the other, and still commits the one it finished', () => {
    const root = setupTwoPairs();
    // Each real request costs ~$0.0017-0.0018; a $0.003 cap affords exactly one, not both — proven by
    // the assertions below rather than assumed, so a change to the fake judge's cost model would fail
    // this test loudly instead of silently judging both or neither.
    const result = runPipeline(root, term, ['--max-cost', '0.003']);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toMatch(
      /::warning::riksdag-incremental: budget exceeded at step "link-pairs"/,
    );
    expect(result.output).toContain('committed what this run DID finish');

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
    const promise1Changed = committedPaths.includes(
      `src/data/${term}/promises/${PROMISE_ID_1}.json`,
    );
    const promise2Changed = committedPaths.includes(
      `src/data/${term}/promises/${PROMISE_ID_2}.json`,
    );
    // Exactly one of the two promises got new evidence this run — the other is left for a re-run that
    // picks the remaining pair up from the cache, never re-paying for the one already judged.
    expect(promise1Changed !== promise2Changed).toBe(true);
  });
});

// hemsida-hmf2 (code review round 1): write-reasoning's own partial-success path, now directly
// exercisable under `--fake` via `createFakeReasoningJudge`'s sentinel (it had no fake judge kind at
// all when the PR first shipped, so this bead's `--fake` test harness could never reach it).
describe('riksdag-incremental.ts --fake: write-reasoning ending incomplete with a partial judgement', () => {
  const { term, promiseId, watermark, docDate } = TERM_FIXTURES[0]!;
  const STRAGGLER_ID = 'tido-straggler';

  it(
    'keeps the forced-invalid straggler on its placeholder, writes real reasoning for the touched ' +
      'promise, still commits both files, exits 0 with a warning',
    () => {
      const root = setup({ term, promiseId, watermark, docDate });
      addStraggler(root, term, STRAGGLER_ID, { forceInvalid: true });
      const result = runPipeline(root, term, ['--max-cost', '5']);
      expect(result.status, result.output).toBe(0);
      expect(result.output).toMatch(
        /::warning::riksdag-incremental: step "write-reasoning" .* ended with status "incomplete"/,
      );
      expect(result.output).toContain('committed what this run DID finish');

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
      // apply-links always writes the straggler's evidence-derived placeholder unchanged, so only the
      // promise write-reasoning actually TOUCHED (the normally-linked one) is a real diff — the
      // straggler's own file content was never modified (its text stayed the placeholder).
      expect(committedPaths).toContain(`src/data/${term}/promises/${promiseId}.json`);

      const touched = JSON.parse(
        git(root, 'show', `${dataBranch}:src/data/${term}/promises/${promiseId}.json`),
      ) as { verdict: { reasoning: string } };
      // Real prose from the fake judge, not apply-links' designation-listing placeholder.
      expect(touched.verdict.reasoning).toContain('Regeringen har arbetat vidare');

      const straggler = JSON.parse(
        readFileSync(join(root, `src/data/${term}/promises/${STRAGGLER_ID}.json`), 'utf8'),
      ) as { verdict: { reasoning: string } };
      // Gave up after 4 rejected attempts: the placeholder (naming its own designation) stays exactly
      // as `addStraggler` wrote it — never overwritten with the always-invalid forced text.
      expect(straggler.verdict.reasoning).toContain(STRAGGLER_DESIGNATION);
    },
  );
});

// hemsida-hmf2 (code review round 1, acceptance criterion 4): `failed` — a genuine unrecovered error,
// never budget/validator exhaustion — still aborts the WHOLE run with NO commit at all, even when an
// earlier billed step already judged something real. Each test below forces a different step to
// report `failed` by making that step's own FINALIZING WRITE throw (the exact defensive fix review
// flagged in tools/link.ts/judge-sfs.ts/write-reasoning.ts: a crash while writing output must never
// be reported as a lesser status).
describe('riksdag-incremental.ts --fake: a step ending "failed" aborts the whole run, no commit at all', () => {
  const { term, promiseId, watermark, docDate } = TERM_FIXTURES[0]!;

  it('link-pairs: forces LinkWriteError by pre-occupying its own output path with a plain file', () => {
    const root = setup({ term, promiseId, watermark, docDate });
    const since = '2026-08-14'; // windowStart(watermark) = watermark - 14 days, same as the other tests.
    // `linkRunName` folds in `GITHUB_RUN_ID` (falling back to 'local' when unset) — this test itself
    // may run INSIDE a real GitHub Actions job, which sets that env var for the whole job including
    // this spawned child, so it must be explicitly cleared for the pipeline to use 'local' here too.
    const linkRunName = `${term}-${since}-local`;
    const linkRunsDir = join(root, 'tools/out/link-runs');
    mkdirSync(linkRunsDir, { recursive: true });
    // `executeLinkRun` does `mkdirSync(resolve(runsDir, config.name), { recursive: true })` — a FILE
    // already at that exact path makes that throw (ENOTDIR), well after `runLinkPlan` already spent
    // real money judging the one real pair, which is exactly what `LinkWriteError` exists for.
    writeFileSync(join(linkRunsDir, linkRunName), 'not a directory');

    const result = runPipeline(root, term, ['--max-cost', '5'], {
      GITHUB_RUN_ID: undefined,
      GITHUB_RUN_ATTEMPT: undefined,
    });
    expect(result.status, result.output).not.toBe(0);
    expect(result.output).toMatch(/::error::riksdag-incremental: step "link-pairs"/);
    expect(result.output).toMatch(/ended with status "failed"/);
    // Nothing at all was committed — not even the one pair link-pairs DID successfully judge before
    // its own output write failed.
    expect(() => git(root, 'rev-parse', 'HEAD~1')).toThrow();
    expect(git(root, 'branch', '--list', 'data/riksdag-incremental-*')).toBe('');
  });

  it('write-reasoning: forces a per-file write crash with a read-only straggler promise file', () => {
    const root = setup({ term, promiseId, watermark, docDate });
    const STRAGGLER_ID = 'tido-straggler-readonly';
    addStraggler(root, term, STRAGGLER_ID, { readOnly: true });
    // addStraggler makes its own commit (baseline + straggler = 2 so far); capture HEAD here so the
    // assertion below is "the pipeline added no commit of its own", not "no commit exists at all".
    const headBefore = git(root, 'rev-parse', 'HEAD');

    const result = runPipeline(root, term, ['--max-cost', '5']);
    expect(result.status, result.output).not.toBe(0);
    expect(result.output).toMatch(/::error::riksdag-incremental: step "write-reasoning"/);
    expect(result.output).toMatch(/ended with status "failed"/);
    // Nothing at all was committed — not even the normally-linked promise's evidence, which apply-links
    // already wrote to the working tree before write-reasoning crashed trying to update the OTHER
    // (read-only) promise file.
    expect(git(root, 'rev-parse', 'HEAD')).toBe(headBefore);
    expect(git(root, 'branch', '--list', 'data/riksdag-incremental-*')).toBe('');
  });
});

// hemsida-hmf2 (code review round 1, CRITICAL issue 1): a partial run must never advance the
// freshness watermark — its capped/incomplete step's unjudged candidates live inside THIS run's
// window, and moving `latestPeriod` forward would mean a later run's window starts after them.
describe('riksdag-incremental.ts --fake: a partial run never advances the freshness watermark', () => {
  it('reverts freshness.json before committing, even though real promise evidence IS committed', () => {
    const { term, promiseId, watermark, docDate } = TERM_FIXTURES[0]!;
    const root = setup({ term, promiseId, watermark, docDate });
    // judge-sfs capped after link-pairs spends its share (same cap as the dedicated test above): a
    // genuine partial-but-committed run.
    const result = runPipeline(root, term, ['--max-cost', '0.005']);
    expect(result.status, result.output).toBe(0);

    const dataBranch = git(
      root,
      'branch',
      '--list',
      'data/riksdag-incremental-*',
      '--format=%(refname:short)',
    );
    expect(dataBranch).not.toBe('');
    // Real evidence WAS committed...
    const committedPaths = git(root, 'diff', '--name-only', 'HEAD', dataBranch)
      .split('\n')
      .filter(Boolean);
    expect(committedPaths).toContain(`src/data/${term}/promises/${promiseId}.json`);
    // ...but freshness.json was NOT: its latestPeriod on the data branch is byte-identical to this
    // run's own starting watermark, not advanced past the window this run only partly judged.
    const freshnessOnDataBranch = JSON.parse(
      git(root, 'show', `${dataBranch}:src/data/freshness.json`),
    ) as { datasets: Record<string, { latestPeriod: string }> };
    expect(freshnessOnDataBranch.datasets[`riksdag-${term}`]!.latestPeriod).toBe(watermark);
  });
});

// hemsida-hmf2 (code review round 1, issue 4): an UNCOMMITTED `incomplete` run (nothing was gained)
// must still exit 1 — only `budget_exceeded` (and a COMMITTED `incomplete`, tested above) exit 0.
describe('riksdag-incremental.ts --fake: an uncommitted incomplete run exits 1, not 0', () => {
  it('a forced-invalid straggler with nothing else to link or judge: no commit, exit 1', () => {
    const term = '2022-2026';
    const watermark = '2026-08-28';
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
    mkdirSync(join(root, `src/data/${term}/riksdag-candidates`), { recursive: true });
    mkdirSync(join(root, `src/data/${term}/promises`), { recursive: true });
    write(`src/data/${term}/rejected-candidates.json`, []);
    write('tools/contradicts-overrides.json', {});
    // No documents at all: link-pairs has literally nothing to judge (trivially `complete`, 0 sent).
    write(`tools/out/riksdag-store/${term}.json`, {
      version: 1,
      term,
      cursors: {},
      next_seq: 1,
      documents: {},
    });
    write(`tools/out/sfs-store/${term}.json`, {
      version: 1,
      term,
      fetchedAt: `${watermark}T00:00:00Z`,
      laws: {},
      byProp: {},
    });
    mkdirSync(join(root, 'tools/out/riksdag-text'), { recursive: true });
    git(root, 'init', '-q');
    git(root, 'config', 'user.email', 'test@example.com');
    git(root, 'config', 'user.name', 'test');
    git(root, 'add', 'src', 'tools/contradicts-overrides.json');
    git(root, 'commit', '-q', '-m', 'baseline');

    addStraggler(root, term, 'tido-only-straggler', { forceInvalid: true });
    // addStraggler makes its own commit (baseline + straggler = 2 so far); capture HEAD here so the
    // assertion below is "the pipeline added no commit of its own", not "no commit exists at all".
    const headBefore = git(root, 'rev-parse', 'HEAD');

    const result = runPipeline(root, term, ['--max-cost', '5']);
    // write-reasoning ends `incomplete` (the straggler's placeholder is never replaced), but NOTHING
    // changed and NOTHING was committed — an uncommitted `incomplete` is still a real CI failure.
    expect(result.status, result.output).toBe(1);
    expect(result.output).toMatch(/::error::riksdag-incremental: step "write-reasoning"/);
    expect(result.output).toMatch(/ended with status "incomplete"/);
    expect(result.output).toMatch(/No commit and no PR/);
    expect(git(root, 'rev-parse', 'HEAD')).toBe(headBefore);
    expect(git(root, 'branch', '--list', 'data/riksdag-incremental-*')).toBe('');
  });
});
