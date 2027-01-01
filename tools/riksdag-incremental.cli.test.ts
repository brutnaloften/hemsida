import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareReviewFiles } from './lib/data-review/run.ts';
import { disallowedStagingPaths } from './lib/riksdag-incremental.ts';

// Every run starts a dozen node processes; since hemsida-jpgr a running-term run also starts
// write-analysis, which takes a 2026-2030 run past the default 30 s under a loaded parallel suite.
vi.setConfig({ testTimeout: 120_000 });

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
// The same text as a decided betänkande, which apply-links needs before it attaches one.
const BET_XML = DOC_XML.replace('</dok_id>', '</dok_id><doktyp>bet</doktyp>').replace(
  '</dokumentstatus>',
  '<dokuppgift><uppgift><kod>rdbeslut</kod><text>Bifall</text></uppgift></dokuppgift></dokumentstatus>',
);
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
  // hemsida-8acj: the fixture law counts as already considered, so only the tests below that clear
  // this ledger exercise the newly-issued-law path.
  write(`src/data/${term}/sfs-considered-laws.json`, [SFS_KEY]);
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
        // Not '1': that designation is the yearly budget bill, which hemsida-1ds7 stops from
        // qualifying `in_progress` on its own; this fixture is about an ordinary proposition.
        beteckning: '42',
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
  // The law's own text (tools/fetch-sfs-text.ts): write-analysis skips a promise whose evidence has
  // no text (skipped_missing_text), so step 9b needs it to write any list.
  mkdirSync(join(root, 'tools/out/sfs-text'), { recursive: true });
  writeFileSync(
    join(root, 'tools/out/sfs-text', 'sfs-2026-999.txt'),
    '1 § Denna lag innehåller bestämmelser om det som propositionen föreslog, och den träder i ' +
      'kraft den dag regeringen bestämmer.\n\n2 § Regeringen får meddela närmare föreskrifter.',
  );

  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'test');
  // tools/out is gitignored in the real repo, but this scratch root has no .gitignore of its own —
  // only commit the paths a real checkout would actually track.
  git(root, 'add', 'src', 'tools/contradicts-overrides.json');
  git(root, 'commit', '-q', '-m', 'baseline');

  return root;
}

// A document link-pairs could never find in its own window; its designation gives the fixture promise
// below a believable-looking placeholder, though the pipeline no longer pattern-matches it (hemsida-hmf2
// review round 2) — `addStraggler` declares the id pending via `reasoning-pending.json` directly.
const STRAGGLER_DESIGNATION = 'Prop. 2026/27:77';

/**
 * Adds, commits (a SEPARATE commit, after the baseline) and optionally locks a "straggler" promise:
 * already has evidence and apply-links' mechanical placeholder reasoning (containing the evidence's
 * own designation) from a run earlier than this test, and is declared pending in
 * `reasoning-pending.json` (the AUTHORITATIVE tracking file the pipeline reads, hemsida-hmf2 review
 * round 2) — exactly the state a real earlier run's own commit would have left, since nothing in THIS
 * run's own link-pairs/apply-links output ever touches it.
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

  // hemsida-hmf2 (review round 2, Critical B): the pipeline no longer re-derives "still a
  // placeholder" by scanning promise content — it reads the AUTHORITATIVE
  // `reasoning-pending.json` write-reasoning's own `--skipped-out` maintains. A fixture simulating
  // "this promise is a straggler from an earlier run" must declare it there directly, the same way a
  // real earlier run's commit would have.
  const pendingPath = join(root, `src/data/${term}/reasoning-pending.json`);
  const existingPending: string[] = existsSync(pendingPath)
    ? (JSON.parse(readFileSync(pendingPath, 'utf8')) as string[])
    : [];
  writeFileSync(pendingPath, JSON.stringify([...new Set([...existingPending, id])]));
  git(root, 'add', `src/data/${term}/reasoning-pending.json`);
  git(root, 'commit', '-q', '-m', 'mark straggler pending');
}

// spawnSync (not execFileSync): it returns both stdout AND stderr regardless of exit code, where
// execFileSync's return value on a SUCCESSFUL (exit 0) run is stdout only — and most of this
// pipeline's own logging (readSummary, the job summary, the ::warning::/::error:: annotations) goes
// to stderr, invisible to a success-path caller that only inspects execFileSync's return value.
// GITHUB_STEP_SUMMARY is explicitly unset: this test itself runs inside a real GitHub Actions job
// when CI runs it, which sets that env var for the whole job (including this spawned child) — left
// as is, the job summary table would go to that real file instead of this test's captured output.
const MOTION = 'src/data/2022-2026/motions/2023-24-2761.json';

/** Makes the fixture promise cite a motion that the motion cache holds. */
function seedMotion(root: string): void {
  const write = (rel: string, data: unknown) => {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), JSON.stringify(data));
  };
  const path = join(
    root,
    `src/data/${TERM_FIXTURES[0]!.term}/promises/${TERM_FIXTURES[0]!.promiseId}.json`,
  );
  const promise = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  promise['evidence'] = [
    {
      kind: 'mot',
      dok_id: 'MOT1',
      designation: '2023/24:2761',
      title: 'En motion',
      date: '2023-11-01',
      url: 'https://data.riksdagen.se/dokument/MOT1.html',
      relevance: 'partial',
      note: null,
    },
  ];
  writeFileSync(path, JSON.stringify(promise, null, 2));
  git(root, 'commit', '-q', '-am', 'cite a motion');
  write('tools/out/motions/list-2023-24.json', { MOT1: 'Partimotion' });
  write('tools/out/motions/MOT1.json', {
    dokumentstatus: {
      dokument: {
        dok_id: 'MOT1',
        rm: '2023/24',
        beteckning: '2761',
        subtyp: 'Partimotion',
        titel: 'En motion',
        subtitel: 'av A (S)',
        organ: 'MJU',
        datum: '2023-11-01',
      },
    },
  });
}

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

    // Step 9f (hemsida-5l60.19): a contested decision about the promise gets linked, one about
    // something else is recorded as checked.
    it('checks contested decisions with no linked promise', () => {
      const root = setup({ term, promiseId, watermark, docDate });
      const decision = (id: string, dokId: string, title: string) => ({
        ...JSON.parse(
          readFileSync(
            join(import.meta.dirname, '../src/data/2022-2026/decisions/2023-24-sou24.json'),
            'utf8',
          ),
        ),
        id,
        term,
        dok_id: dokId,
        title,
      });
      const record = `src/data/${term}/decisions-checked-unlinked.json`;
      // A second promise, so that the other decision has a candidate and words carry weight.
      const other = JSON.parse(
        readFileSync(join(root, `src/data/${term}/promises/${promiseId}.json`), 'utf8'),
      );
      writeFileSync(
        join(root, `src/data/${term}/promises/${promiseId}-jakt.json`),
        JSON.stringify(
          {
            ...other,
            id: `${promiseId}-jakt`,
            title: 'Mer jakt på björn',
            description: 'Jägare får skjuta fler björnar.',
          },
          null,
          2,
        ),
      );
      for (const [id, dokId, title, body] of [
        ['2026-27-au1', 'BET1', PROMISE_TITLE, BET_XML],
        ['2026-27-au2', 'BET2', 'Jakt på björn', '<dokumentstatus>Älgar</dokumentstatus>'],
      ] as const) {
        const path = join(root, `src/data/${term}/decisions/${id}.json`);
        mkdirSync(join(path, '..'), { recursive: true });
        writeFileSync(path, JSON.stringify(decision(id, dokId, title), null, 2));
        writeFileSync(join(root, 'tools/out/riksdag-text', `${dokId}.xml`), body);
      }
      git(root, 'add', 'src');
      git(root, 'commit', '-q', '-m', 'two decisions');

      const result = runPipeline(root, term);
      expect(result.status, result.output).toBe(0);
      expect(result.output).toContain(`found: match ${promiseId} BET1`);
      const dataBranch = git(
        root,
        'branch',
        '--list',
        'data/riksdag-incremental-*',
        '--format=%(refname:short)',
      );
      const show = (path: string) => JSON.parse(git(root, 'show', `${dataBranch}:${path}`));
      expect(show(`src/data/${term}/promises/${promiseId}.json`).evidence).toContainEqual(
        expect.objectContaining({ kind: 'bet', dok_id: 'BET1' }),
      );
      expect((show(record) as { id: string }[]).map((e) => e.id)).toEqual(['2026-27-au2']);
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
          // Not '1': that designation is the yearly budget bill, which hemsida-1ds7 stops from
          // qualifying `in_progress` on its own; this fixture is about an ordinary proposition.
          beteckning: '11',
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
    // Each request is estimated at ~$0.0031-0.0032 (the estimate grows with the link instructions); a
    // $0.005 cap affords exactly one, not both — proven by the assertions below rather than assumed, so
    // a change to the fake judge's cost model would fail this test loudly instead of silently judging
    // both or neither.
    const result = runPipeline(root, term, ['--max-cost', '0.005']);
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
  const RESOLVED_STRAGGLER_ID = 'tido-straggler-resolved';

  it(
    'keeps the forced-invalid straggler on its placeholder, writes real reasoning for the touched ' +
      'promise and the OTHER (resolvable) straggler, still commits, and rewrites reasoning-pending.json ' +
      'to drop the resolved straggler while keeping the still-failing one',
    () => {
      const root = setup({ term, promiseId, watermark, docDate });
      addStraggler(root, term, STRAGGLER_ID, { forceInvalid: true });
      // A SECOND straggler from an earlier run that this run's fake judge WILL resolve (no
      // forceInvalid) — review round 3's gap: every existing test only ever grew
      // reasoning-pending.json, so a mutation that made it grow-only (never drop a resolved id) still
      // passed all of them. This promise must disappear from the file once write-reasoning succeeds.
      addStraggler(root, term, RESOLVED_STRAGGLER_ID, {});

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
      // apply-links always writes the still-failing straggler's evidence-derived placeholder
      // unchanged, so only the promises write-reasoning actually REPLACED the reasoning of (the
      // normally-linked one, plus the resolved straggler) are a real diff.
      expect(committedPaths).toContain(`src/data/${term}/promises/${promiseId}.json`);
      expect(committedPaths).toContain(`src/data/${term}/promises/${RESOLVED_STRAGGLER_ID}.json`);
      expect(committedPaths).toContain(`src/data/${term}/reasoning-pending.json`);

      const touched = JSON.parse(
        git(root, 'show', `${dataBranch}:src/data/${term}/promises/${promiseId}.json`),
      ) as { verdict: { reasoning: string } };
      // Real prose from the fake judge, not apply-links' designation-listing placeholder.
      expect(touched.verdict.reasoning).toContain('Regeringen har arbetat vidare');

      const resolvedStraggler = JSON.parse(
        git(root, 'show', `${dataBranch}:src/data/${term}/promises/${RESOLVED_STRAGGLER_ID}.json`),
      ) as { verdict: { reasoning: string } };
      expect(resolvedStraggler.verdict.reasoning).toContain('Regeringen har arbetat vidare');

      const straggler = JSON.parse(
        readFileSync(join(root, `src/data/${term}/promises/${STRAGGLER_ID}.json`), 'utf8'),
      ) as { verdict: { reasoning: string } };
      // Gave up after 4 rejected attempts: the placeholder (naming its own designation) stays exactly
      // as `addStraggler` wrote it — never overwritten with the always-invalid forced text.
      expect(straggler.verdict.reasoning).toContain(STRAGGLER_DESIGNATION);

      // The crux of review round 3: reasoning-pending.json must SHRINK, not just grow — it names
      // EXACTLY the still-failing straggler, with the resolved one explicitly dropped.
      const pendingOnDataBranch = JSON.parse(
        git(root, 'show', `${dataBranch}:src/data/${term}/reasoning-pending.json`),
      ) as string[];
      expect(pendingOnDataBranch).toEqual([STRAGGLER_ID]);
    },
  );
});

// hemsida-hmf2 (code review round 1, acceptance criterion 4): `failed` — a genuine unrecovered error,
// never budget/validator exhaustion — still aborts the WHOLE run with NO commit at all, even when an
// earlier billed step already judged something real. Each test below forces a different step to
// report `failed` by making that step's own FINALIZING WRITE throw (the exact defensive fix review
// flagged in tools/link.ts/judge-sfs.ts/write-reasoning.ts: a crash while writing output must never
// be reported as a lesser status).
describe('riksdag-incremental.ts --fake: a step ending "failed" aborts the run, nothing it judged is committed', () => {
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

  // hemsida-xuhh: the free files survive a failed step, alone.
  it.each([
    ['link-pairs', `tools/out/link-runs/${term}-2026-08-14-local`],
    ['scoring', 'tools/out/runs'],
  ])('%s failing still commits the motion file, and nothing else', (_step, blocked) => {
    const fixture = TERM_FIXTURES[0]!;
    const root = setup(fixture);
    seedMotion(root);
    // A plain file where the step needs a directory.
    mkdirSync(join(root, blocked, '..'), { recursive: true });
    writeFileSync(join(root, blocked), 'not a directory');
    const headBefore = git(root, 'rev-parse', 'HEAD');

    const result = runPipeline(root, term, ['--max-cost', '5'], {
      GITHUB_RUN_ID: undefined,
      GITHUB_RUN_ATTEMPT: undefined,
    });
    expect(result.status, result.output).not.toBe(0);
    const branch = git(
      root,
      'branch',
      '--list',
      'data/riksdag-incremental-*',
      '--format=%(refname:short)',
    );
    expect(git(root, 'diff', '--name-only', headBefore, branch), result.output).toBe(MOTION);
    expect(git(root, 'rev-parse', 'HEAD')).toBe(headBefore);
    expect(git(root, 'status', '--porcelain', '--', 'src/data')).toBe('');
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

// hemsida-hmf2 (code review round 1, CRITICAL issue 1; narrowed round 2, Critical A): a run where
// link-pairs or judge-sfs did not fully complete must never advance the freshness watermark — its
// unjudged candidates live inside THIS run's window, and moving `latestPeriod` forward would mean a
// later run's window starts after them. A run where ONLY write-reasoning did not complete must NOT
// hold the watermark back (its placeholder is already safe to publish and has nothing to do with the
// window) — `tools/lib/riksdag-incremental.test.ts`'s `shouldHoldBackWatermark` unit tests are the
// direct proof of that distinction; the two tests below exercise the REAL git revert end to end.
//
// `--fake` never calls `ingest-riksdag.ts` (no network), so freshness.json's `latestPeriod` is never
// actually advanced by anything in this harness — reviewer round 2 (Important C) correctly flagged
// that asserting "latestPeriod is unchanged" alone is a false positive, since it would pass whether
// or not the revert code even ran. Both tests below instead manually dirty `fetchedAt` (a field the
// window calculation never reads, so it cannot affect which documents get scored) directly in the
// WORKING TREE, uncommitted, right before running the pipeline — simulating exactly what a real
// `ingest-riksdag.ts` call leaves behind — and then check whether that dirty value survives into the
// commit or gets reverted, which is a genuine exercise of `gitAt(root, 'checkout', '--',
// 'src/data/freshness.json')` either firing or not.
describe('riksdag-incremental.ts --fake: freshness.json is reverted only when link-pairs/judge-sfs are partial', () => {
  function dirtyFetchedAt(root: string, term: string): string {
    const path = join(root, 'src/data/freshness.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as {
      datasets: Record<string, { fetchedAt: string }>;
    };
    const dirty = '1999-01-01';
    manifest.datasets[`riksdag-${term}`]!.fetchedAt = dirty;
    writeFileSync(path, JSON.stringify(manifest, null, 2));
    return dirty;
  }

  it('judge-sfs capped: the dirtied fetchedAt is reverted, even though real promise evidence IS committed', () => {
    const { term, promiseId, watermark, docDate } = TERM_FIXTURES[0]!;
    const root = setup({ term, promiseId, watermark, docDate });
    const dirtyFetchedAtValue = dirtyFetchedAt(root, term);

    // judge-sfs capped after link-pairs spends its share (same cap as the dedicated test above): a
    // genuine partial-but-committed run, with judge-sfs itself ending budget_exceeded.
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
    // ...but freshness.json was reverted to the committed baseline: the dirtied fetchedAt this test
    // injected into the working tree never reaches the commit.
    const freshnessOnDataBranch = JSON.parse(
      git(root, 'show', `${dataBranch}:src/data/freshness.json`),
    ) as { datasets: Record<string, { fetchedAt: string; latestPeriod: string }> };
    expect(freshnessOnDataBranch.datasets[`riksdag-${term}`]!.fetchedAt).not.toBe(
      dirtyFetchedAtValue,
    );
    expect(freshnessOnDataBranch.datasets[`riksdag-${term}`]!.latestPeriod).toBe(watermark);
  });

  it('write-reasoning incomplete alone (link-pairs/judge-sfs both complete): the dirtied fetchedAt is NOT reverted', () => {
    const { term, promiseId, watermark, docDate } = TERM_FIXTURES[0]!;
    const root = setup({ term, promiseId, watermark, docDate });
    const straggler = 'tido-straggler-watermark';
    addStraggler(root, term, straggler, { forceInvalid: true });
    const dirtyFetchedAtValue = dirtyFetchedAt(root, term);

    // A generous cap: link-pairs and judge-sfs both fully complete this run (as in the baseline
    // "judges the law" test); only the forced-invalid straggler's write-reasoning job gives up.
    const result = runPipeline(root, term, ['--max-cost', '5']);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toMatch(
      /::warning::riksdag-incremental: step "write-reasoning" .* ended with status "incomplete"/,
    );

    const dataBranch = git(
      root,
      'branch',
      '--list',
      'data/riksdag-incremental-*',
      '--format=%(refname:short)',
    );
    expect(dataBranch).not.toBe('');
    // The dirtied fetchedAt this test injected DOES reach the commit: link-pairs/judge-sfs fully
    // judged everything in the window, so write-reasoning alone being incomplete must never hold the
    // watermark back (Critical A, review round 2) — otherwise a single promise permanently stuck on
    // write-reasoning's validator would block it forever, even once nothing real is left to judge.
    const freshnessOnDataBranch = JSON.parse(
      git(root, 'show', `${dataBranch}:src/data/freshness.json`),
    ) as { datasets: Record<string, { fetchedAt: string }> };
    expect(freshnessOnDataBranch.datasets[`riksdag-${term}`]!.fetchedAt).toBe(dirtyFetchedAtValue);
  });
});

// hemsida-5n3 (code review round 1 rework): the dedicated completeness marker
// (`src/data/<term>/reasoning-completeness.json`, `tools/lib/reasoning-completeness.ts`). The
// decision logic for WHEN the marker may advance (`canAdvanceCompleteness`) is unit tested directly
// in `tools/lib/reasoning-completeness.test.ts` — a genuine watermark advance cannot be produced by
// a single `--fake` run (`ingest-riksdag.ts`, the only thing that ever moves `latestPeriod`, is
// skipped under `--fake`, so `after.latestPeriod` always equals `previous.latestPeriod` here). What
// CAN be exercised end to end through the real script is the ORDERING fix itself (Critical finding
// 2): that write-reasoning (step 9) is invoked with the value read from disk at the TOP of the run
// (step 3), before this run's own hold-back/revert decision — proven by asserting on the actual
// `write-reasoning.ts` invocation line this script prints (`run()`'s `$ node ...` echo, inherited
// through to this test's captured output) — and that no marker is ever conjured out of nothing when
// none was ever seeded (Critical finding 1).
describe('riksdag-incremental.ts --fake: completeness marker wiring (hemsida-5n3)', () => {
  const SEEDED_COMPLETE_THROUGH = '2026-07-01';

  function seedCompleteness(root: string, term: string, completeThrough: string): void {
    const path = join(root, `src/data/${term}/reasoning-completeness.json`);
    writeFileSync(path, JSON.stringify({ completeThrough }));
  }

  it('passes --complete-through to write-reasoning with the PRE-run marker value when one was already seeded', () => {
    const { term, promiseId, watermark, docDate } = TERM_FIXTURES[0]!;
    const root = setup({ term, promiseId, watermark, docDate });
    seedCompleteness(root, term, SEEDED_COMPLETE_THROUGH);

    const result = runPipeline(root, term, ['--max-cost', '5']);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toMatch(
      new RegExp(`write-reasoning\\.ts.*--complete-through ${SEEDED_COMPLETE_THROUGH}`),
    );
  });

  it('never passes --complete-through, and never creates a marker, when none was ever seeded for this term', () => {
    const { term, promiseId, watermark, docDate } = TERM_FIXTURES[0]!;
    const root = setup({ term, promiseId, watermark, docDate });

    const result = runPipeline(root, term, ['--max-cost', '5']);
    expect(result.status, result.output).toBe(0);
    expect(result.output).not.toContain('--complete-through');

    const dataBranch = git(
      root,
      'branch',
      '--list',
      'data/riksdag-incremental-*',
      '--format=%(refname:short)',
    );
    expect(dataBranch).not.toBe('');
    // No marker was ever created on disk or committed: a term that was never seeded gets no
    // completeness claim conjured out of a bare, ingest-only watermark (Critical finding 1).
    expect(existsSync(join(root, `src/data/${term}/reasoning-completeness.json`))).toBe(false);
    expect(() =>
      git(root, 'show', `${dataBranch}:src/data/${term}/reasoning-completeness.json`),
    ).toThrow();
  });

  // Minor finding, code review round 2: under `--fake` the freshness watermark never advances
  // either way, so this test alone cannot distinguish a correct hold-back gate from a broken one
  // that always skips the write — it would pass either way. The real test of the `watermarkAdvanced
  // &&` gate (tools/riksdag-incremental.ts:875) is `shouldAdvanceCompleteness`'s own unit tests in
  // `tools/lib/reasoning-completeness.test.ts`, which exercise `watermarkAdvanced` at both values
  // directly. This test still has value: it confirms the already-seeded marker survives a partial run
  // unmodified end to end, which is a real (if narrower) property.
  it('a held-back (partial) run leaves an already-seeded marker untouched on disk', () => {
    const { term, promiseId, watermark, docDate } = TERM_FIXTURES[0]!;
    const root = setup({ term, promiseId, watermark, docDate });
    seedCompleteness(root, term, SEEDED_COMPLETE_THROUGH);

    // Same cap as the "judge-sfs capped" fetchedAt test above: a genuine partial, held-back run.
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
    const completeness = JSON.parse(
      git(root, 'show', `${dataBranch}:src/data/${term}/reasoning-completeness.json`),
    ) as { completeThrough: string };
    expect(completeness.completeThrough).toBe(SEEDED_COMPLETE_THROUGH);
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

// hemsida-hmf2 (review round 2, Critical B regression test): a promise with REAL, already-written AI
// reasoning that happens to cite one of its own evidence designations (plausible for an
// outcome/statistics promise, where a "designation" can be a short, generic string that legitimately
// appears in prose for an unrelated reason) must NEVER be mistaken for a straggler and rewritten. The
// earlier version of this bead detected a straggler by scanning promise content for a designation
// substring, which this exact shape would have false-positived on; the current version only ever
// retries a promise `reasoning-pending.json` explicitly names, so this promise — never declared
// pending, never touched by this run's own link-pairs/apply-links — must come out of the run
// byte-for-byte unchanged.
describe('riksdag-incremental.ts --fake: real AI reasoning that cites a designation is never mistaken for a straggler', () => {
  it('a promise with real reasoning mentioning its own designation is left untouched', () => {
    const { term, promiseId, watermark, docDate } = TERM_FIXTURES[0]!;
    const root = setup({ term, promiseId, watermark, docDate });

    const REAL_ID = 'tido-real-ai-reasoning';
    const REAL_DESIGNATION = 'Prop. 2023/24:1';
    const realPromisePath = join(root, `src/data/${term}/promises/${REAL_ID}.json`);
    const realPromise = {
      id: REAL_ID,
      term,
      title: 'Ett löfte som redan har en genuin motivering',
      description: 'Ett helt orelaterat löfte som inte matchar dokumentet ovan.',
      source: { id: 'tidoavtalet' },
      parties: ['M'],
      roles: { M: 'government' },
      type: 'legislative',
      area: 'Ekonomi',
      verdict: {
        value: 'in_progress',
        assessedBy: 'ai',
        // Mentions its own evidence designation for a legitimate reason (describing an outcome tied
        // to a specific budget bill) — exactly the false-positive shape review round 2 caught.
        reasoning: `Budgetpropositionen ${REAL_DESIGNATION} höjde anslaget, och statistiken visar en ökning sedan då.`,
        date: '2026-01-01',
      },
      evidence: [
        {
          kind: 'prop',
          dok_id: 'REAL1',
          designation: REAL_DESIGNATION,
          title: 'En budgetproposition',
          date: '2023-09-20',
          url: 'https://data.riksdagen.se/dokument/REAL1.html',
          relevance: 'full',
          note: null,
        },
      ],
    };
    writeFileSync(realPromisePath, JSON.stringify(realPromise, null, 2));
    git(root, 'add', `src/data/${term}/promises/${REAL_ID}.json`);
    git(root, 'commit', '-q', '-m', 'add promise with real AI reasoning');
    const before = readFileSync(realPromisePath, 'utf8');

    const result = runPipeline(root, term, ['--max-cost', '5']);
    expect(result.status, result.output).toBe(0);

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
    expect(committedPaths).not.toContain(`src/data/${term}/promises/${REAL_ID}.json`);
    expect(readFileSync(realPromisePath, 'utf8')).toBe(before);
  });
});

/**
 * hemsida-8acj: a law issued AFTER its proposition was linked in an earlier run. The promise's
 * committed evidence already has the proposition (dated long before this run's window, so neither
 * link-pairs nor judge-sfs's `--since` reaches it again), and the law is new to the considered-laws
 * ledger committed next to the promises. The run must judge that law and commit the `sfs` evidence,
 * with the advanced ledger inside the same commit; with the law already in the ledger, it must not
 * judge it again. The ledger must only advance through a PR: a capped run, a term with no ledger
 * and a PR that is never merged all leave the next run judging the law again.
 */
describe('riksdag-incremental.ts --fake: a newly issued law of an already linked proposition', () => {
  const fixture = TERM_FIXTURES[0]!;
  const { term, promiseId } = fixture;
  const ledgerRel = `src/data/${term}/sfs-considered-laws.json`;
  const promiseRel = `src/data/${term}/promises/${promiseId}.json`;

  /** `ledger` undefined: the term has no ledger file at all. */
  function setupLinked(ledger: string[] | undefined): string {
    const root = setup(fixture);
    const storePath = join(root, 'tools/out/riksdag-store', `${term}.json`);
    const store = JSON.parse(readFileSync(storePath, 'utf8')) as {
      documents: Record<string, { datum: string }>;
    };
    store.documents[DOK_ID]!.datum = '2025-03-01';
    writeFileSync(storePath, JSON.stringify(store, null, 2));
    const promisePath = join(root, promiseRel);
    const promise = JSON.parse(readFileSync(promisePath, 'utf8')) as Record<string, unknown>;
    writeFileSync(
      promisePath,
      JSON.stringify(
        {
          ...promise,
          verdict: {
            value: 'in_progress',
            assessedBy: 'ai',
            reasoning: 'Regeringen har lagt fram Prop. 2026/27:42 om detta.',
            date: '2025-03-10',
          },
          evidence: [
            {
              kind: 'prop',
              dok_id: DOK_ID,
              designation: 'Prop. 2026/27:42',
              title: 'En proposition',
              date: '2025-03-01',
              url: `https://data.riksdagen.se/dokument/${DOK_ID}.html`,
              relevance: 'full',
              note: null,
            },
          ],
        },
        null,
        2,
      ),
    );
    if (ledger === undefined) git(root, 'rm', '-q', ledgerRel);
    else writeFileSync(join(root, ledgerRel), JSON.stringify(ledger));
    git(root, 'commit', '-q', '-a', '-m', 'prop linked by an earlier run');
    return root;
  }

  const dataBranchOf = (root: string) =>
    git(root, 'branch', '--list', 'data/riksdag-incremental-*', '--format=%(refname:short)');
  const hasSfsOn = (root: string, ref: string): boolean =>
    (
      JSON.parse(git(root, 'show', `${ref}:${promiseRel}`)) as { evidence: { kind: string }[] }
    ).evidence.some((e) => e.kind === 'sfs');
  const ledgerOn = (root: string, ref: string): unknown =>
    JSON.parse(git(root, 'show', `${ref}:${ledgerRel}`));
  /** A run that judges the law: its commit has the sfs evidence and the advanced ledger. */
  function expectLawJudged(root: string): void {
    // An earlier run in this root cleaned the (untracked, empty) candidates directory away.
    mkdirSync(join(root, `src/data/${term}/riksdag-candidates`), { recursive: true });
    const result = runPipeline(root, term);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('1 law(s) new since the last merged run');
    const dataBranch = dataBranchOf(root);
    expect(dataBranch).not.toBe('');
    expect(hasSfsOn(root, dataBranch)).toBe(true);
    expect(ledgerOn(root, dataBranch)).toEqual([SFS_KEY]);
  }

  it('judges the new law and commits its sfs evidence together with the advanced ledger', () => {
    const root = setupLinked([]);
    expectLawJudged(root);
    // The base branch's ledger is untouched: it moves only when that PR is merged.
    expect(ledgerOn(root, 'HEAD')).toEqual([]);
    expect(JSON.parse(readFileSync(join(root, ledgerRel), 'utf8'))).toEqual([]);
  });

  it('does not judge a law the ledger already holds', () => {
    const root = setupLinked([SFS_KEY]);
    const result = runPipeline(root, term);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('No new prop pair and no newly issued law this run');
    const dataBranch = dataBranchOf(root);
    if (dataBranch !== '') expect(hasSfsOn(root, dataBranch)).toBe(false);
  });

  it('leaves the ledger alone when judge-sfs is capped, so the next run judges the law', () => {
    const root = setupLinked([]);
    const capped = runPipeline(root, term, ['--max-cost', '0.0000001']);
    expect(capped.status, capped.output).toBe(0);
    expect(capped.output).toMatch(/budget exceeded at step "judge-sfs"/);
    expect(JSON.parse(readFileSync(join(root, ledgerRel), 'utf8'))).toEqual([]);
    expectLawJudged(root);
  });

  it('counts every law as new on a term with no ledger, even after a capped run', () => {
    // The capped run stands in for one whose ingest added the law: the SFS store (cached by the
    // workflow even then) now holds it, and nothing in git says it was considered.
    const root = setupLinked(undefined);
    const capped = runPipeline(root, term, ['--max-cost', '0.0000001']);
    expect(capped.status, capped.output).toBe(0);
    expect(capped.output).toContain('every law in the store counts');
    expect(existsSync(join(root, ledgerRel))).toBe(false);
    expectLawJudged(root);
  });

  it('judges the law again when the PR that advanced the ledger is never merged', () => {
    const root = setupLinked([]);
    expectLawJudged(root);
    // The PR is closed unmerged: its branch is gone and the base branch never saw the ledger move.
    git(root, 'branch', '-q', '-D', dataBranchOf(root));
    expectLawJudged(root);
  });

  it('reverts an advanced ledger when there is no PR to open', () => {
    // A new law that reaches no linked proposition: judge-sfs has nothing to plan, completes, and
    // the run has no promise change to open a PR for.
    const root = setupLinked([SFS_KEY]);
    const sfsPath = join(root, 'tools/out/sfs-store', `${term}.json`);
    const sfs = JSON.parse(readFileSync(sfsPath, 'utf8')) as {
      laws: Record<string, Record<string, unknown>>;
    };
    sfs.laws['sfs-unrelated'] = { ...sfs.laws[SFS_KEY]!, sfs: '2026:1000', props: [] };
    writeFileSync(sfsPath, JSON.stringify(sfs, null, 2));
    const result = runPipeline(root, term);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('1 law(s) new since the last merged run');
    expect(result.output).toContain('no PR to open');
    expect(git(root, 'status', '--porcelain', '--', ledgerRel)).toBe('');
  });
});

/**
 * hemsida-jpgr (docs/design/analys-page.md, PR 3): step 9b writes the Klart / Återstår lists for the
 * promises a run changed, while the term runs, and rewrites a stale analysis only under its own cap.
 * Nothing is backfilled: a promise the run did not touch keeps no lists.
 */
describe('riksdag-incremental.ts --fake: Klart / Återstår lists and stale analyses (hemsida-jpgr)', () => {
  const running = TERM_FIXTURES[1]!;
  const ended = TERM_FIXTURES[0]!;
  const OLD_ANALYSIS = {
    basis: '0000000000000000',
    date: '2026-11-01',
    model: 'claude-sonnet-5-5',
    meaning: {
      by: 'ai',
      text: 'En äldre text om vad löftet betyder, skriven innan löftet fick nya belägg i den här körningen.',
      cites: ['tidoavtalet'],
    },
  };

  type Written = {
    verdict: { value: string };
    evidence: unknown[];
    progress?: { basis: string; remaining: unknown[] };
    analysis?: { basis: string; date: string };
  };
  const dataBranchOf = (root: string) =>
    git(root, 'branch', '--list', 'data/riksdag-incremental-*', '--format=%(refname:short)');
  const promiseOn = (root: string, ref: string, term: string, id: string): Written =>
    JSON.parse(git(root, 'show', `${ref}:src/data/${term}/promises/${id}.json`)) as Written;
  const basisOf = async (promise: unknown): Promise<string> => {
    const { evidenceBasis, promiseSchema } = await import('./lib/schema.ts');
    return evidenceBasis(promiseSchema.parse(promise));
  };

  /** Gives the fixture promise an analysis written before this run (so it is stale afterwards). */
  function withOldAnalysis(root: string, term: string, id: string): void {
    const path = join(root, `src/data/${term}/promises/${id}.json`);
    const promise = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    writeFileSync(path, JSON.stringify({ ...promise, analysis: OLD_ANALYSIS }, null, 2));
    git(root, 'commit', '-q', '-a', '-m', 'an analysis from an earlier run');
  }

  it('writes current lists for the promise it changed and leaves the analysis stale with no analysis cap', async () => {
    const root = setup(running);
    withOldAnalysis(root, running.term, running.promiseId);
    const result = runPipeline(root, running.term);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('write-progress');
    expect(result.output).toContain('stale analyses stay stale');

    const promise = promiseOn(root, dataBranchOf(root), running.term, running.promiseId);
    expect(promise.verdict.value).toBe('in_progress');
    expect(promise.progress).toBeDefined();
    // With the fake judge the record comes out `omitted` (no lists on purpose, hemsida #595); what
    // matters here is that it is written, and current for this run's evidence.
    expect(promise.progress!.basis).toBe(await basisOf(promise));
    // Untouched by the zero cap: still the earlier run's analysis, now stale.
    expect(promise.analysis).toEqual(OLD_ANALYSIS);
  });

  it('rewrites the stale analysis when it has a cap of its own', async () => {
    const root = setup(running);
    withOldAnalysis(root, running.term, running.promiseId);
    const result = runPipeline(root, running.term, ['--analysis-max-cost', '1']);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('rewrite-analysis');

    const promise = promiseOn(root, dataBranchOf(root), running.term, running.promiseId);
    expect(promise.analysis).toBeDefined();
    expect(promise.analysis!.basis).toBe(await basisOf(promise));
    expect(promise.progress!.basis).toBe(await basisOf(promise));
  });

  it('a cap too small for one call leaves the lists unwritten and still commits the evidence', () => {
    const root = setup(running);
    // The fake link, SFS and reasoning judges charge their estimates (about $0.057 together); what
    // is left is far below the pre-call estimate of one progress call (its output allowance alone
    // is $0.03).
    const result = runPipeline(root, running.term, ['--max-cost', '0.07']);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toMatch(/budget exceeded at step "write-progress"/);
    const promise = promiseOn(root, dataBranchOf(root), running.term, running.promiseId);
    expect(promise.evidence.length).toBeGreaterThan(0);
    expect(promise.progress).toBeUndefined();
  });

  // Step 9b is optional text: whatever goes wrong in write-analysis is recorded as `incomplete` and
  // the evidence, verdicts and reasoning the run already produced are still committed (exit 0).
  const progressOut = (root: string, file: 'report' | 'summary'): string => {
    // windowStart(2026-11-15) = 2026-11-01; GITHUB_RUN_ID is cleared below, so the run is 'local'.
    const runName = `${running.term}-2026-11-01-local`;
    return join(root, 'tools/out', `${runName}-write-progress-${file}.json`);
  };
  it.each([
    // write-analysis writes the list, then its report write throws: a `failed` summary.
    ['a failed summary (its report write throws)', 'report', true],
    // The step throws before write-analysis runs (the stale-summary cleanup hits a directory): the
    // same path as write-analysis dying before it writes any summary.
    ['an error before any summary exists', 'summary', false],
  ] as const)('9b ending in %s still commits the evidence', (_label, file, listWritten) => {
    const root = setup(running);
    // A directory where a file is written or removed: that call throws.
    mkdirSync(progressOut(root, file), { recursive: true });
    const result = runPipeline(root, running.term, [], {
      GITHUB_RUN_ID: undefined,
      GITHUB_RUN_ATTEMPT: undefined,
    });
    expect(result.status, result.output).toBe(0);
    expect(result.output).toMatch(/write-progress failed .*recorded as incomplete/);
    expect(result.output).toMatch(
      /::warning::riksdag-incremental: step "write-progress" .* ended with status "incomplete"/,
    );
    expect(result.output).not.toContain('::error::');
    const promise = promiseOn(root, dataBranchOf(root), running.term, running.promiseId);
    expect(promise.evidence.length).toBeGreaterThan(0);
    // Whole-file writes: a list written before the failure is kept as is.
    expect(promise.progress !== undefined).toBe(listWritten);
  });

  it('reports a promise skipped for evidence without text as incomplete, not complete', () => {
    const root = setup(running);
    rmSync(join(root, 'tools/out/sfs-text'), { recursive: true, force: true });
    const result = runPipeline(root, running.term);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('skipped for evidence without text');
    expect(result.output).toMatch(
      /::warning::riksdag-incremental: step "write-progress" .* ended with status "incomplete"/,
    );
    const promise = promiseOn(root, dataBranchOf(root), running.term, running.promiseId);
    expect(promise.evidence.length).toBeGreaterThan(0);
    expect(promise.progress).toBeUndefined();
  });

  it('never gives a list to a promise the run did not touch (no backfill)', () => {
    const root = setup(running);
    addStraggler(root, running.term, 'val2026-untouched');
    // Not pending: an ordinary, already assessed promise no step of this run changes.
    writeFileSync(join(root, `src/data/${running.term}/reasoning-pending.json`), '[]');
    git(root, 'commit', '-q', '-a', '-m', 'not pending');
    const result = runPipeline(root, running.term);
    expect(result.status, result.output).toBe(0);
    const untouched = promiseOn(root, dataBranchOf(root), running.term, 'val2026-untouched');
    expect(untouched.progress).toBeUndefined();
  });

  it('writes no lists for a term that has ended', () => {
    const root = setup(ended);
    const result = runPipeline(root, ended.term);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain(`Term ${ended.term} has ended`);
    const promise = promiseOn(root, dataBranchOf(root), ended.term, ended.promiseId);
    expect(promise.progress).toBeUndefined();
  });

  it('--dry-run lists the step and its caps', () => {
    const root = setup(running);
    const result = runPipeline(root, running.term, ['--dry-run', '--analysis-max-cost', '0.5']);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('9b. write-analysis --sections progress');
    expect(result.output).toContain('--analysis-max-cost $0.5');
  });
});

describe('riksdag-incremental.ts --fake: decision files (hemsida-5l60.6)', () => {
  const term = '2022-2026';
  const file = `src/data/${term}/decisions/2023-24-mju5.json`;

  /** A repo with no promise and one decided betänkande in the store and the text cache. */
  function setupDecision(xml: string): string {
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
          fetchedAt: '2026-08-28',
          latestPeriod: '2026-08-28',
        },
      },
    });
    mkdirSync(join(root, `src/data/${term}/riksdag-candidates`), { recursive: true });
    // Scoring needs a promise; this one shares no word with the betänkande.
    write(`src/data/${term}/promises/tido-unrelated.json`, {
      id: 'tido-unrelated',
      term,
      title: 'Zebraparker i fjällen',
      description: 'Zebraparker inrättas.',
      source: { id: 'tidoavtalet' },
      parties: ['M'],
      roles: { M: 'government' },
      type: 'legislative',
      area: 'Arbetsmarknad',
      verdict: { value: 'unassessed', reasoning: '', date: '2022-10-14' },
    });
    write(`src/data/${term}/rejected-candidates.json`, []);
    write(`src/data/${term}/sfs-considered-laws.json`, []);
    write('tools/contradicts-overrides.json', {});
    write(`tools/out/riksdag-store/${term}.json`, {
      version: 1,
      term,
      cursors: {},
      next_seq: 2,
      documents: {
        HB01MJU5: {
          seq: 1,
          dok_id: 'HB01MJU5',
          doktyp: 'bet',
          rm: '2023/24',
          beteckning: 'MJU5',
          titel: 't',
          datum: '2023-11-01',
          organ: 'MJU',
          url: 'https://example.invalid',
          text: '',
        },
      },
    });
    write('tools/out/riksdag-text/HB01MJU5.xml', xml);
    git(root, 'init', '-q');
    git(root, 'config', 'user.email', 'test@example.com');
    git(root, 'config', 'user.name', 'test');
    git(root, 'add', 'src', 'tools/contradicts-overrides.json');
    git(root, 'commit', '-q', '-m', 'baseline');
    return root;
  }
  const xml = readFileSync(
    join(import.meta.dirname, 'lib/fixtures/decisions/hb01mju5.xml'),
    'utf8',
  );

  it('commits a run whose only change is a decision file', () => {
    const root = setupDecision(xml);
    const result = runPipeline(root, term);
    expect(result.status, result.output).toBe(0);
    const branch = git(
      root,
      'branch',
      '--list',
      'data/riksdag-incremental-*',
      '--format=%(refname:short)',
    );
    expect(git(root, 'diff', '--name-only', 'HEAD', branch)).toBe(file);
  });

  it('records a betänkande it cannot read as incomplete', () => {
    const root = setupDecision(xml.replace(/class="totalt">/g, 'class="x">'));
    const result = runPipeline(root, term);
    expect(result.output).toMatch(/step "build-decisions".*ended with status "incomplete"/);
  });

  it('--dry-run names the step', () => {
    const result = runPipeline(setupDecision(xml), term, ['--dry-run']);
    expect(result.output).toContain('9c. Decision files');
    expect(result.output).toContain('9e. Skipped');
  });

  // hemsida-5l60.12: step 9e writes a headline for a decision a promise is linked to.
  describe('decision headlines', () => {
    const textFile = `src/data/${term}/decision-texts/2023-24-mju5.json`;

    function setupLinked(): string {
      const root = setupDecision(xml);
      const path = join(root, `src/data/${term}/promises/tido-unrelated.json`);
      const promise = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
      promise['evidence'] = [
        {
          kind: 'bet',
          dok_id: 'HB01MJU5',
          designation: '2023/24:MJU5',
          title: 't',
          date: '2023-11-01',
          url: 'https://example.invalid',
          relevance: 'partial',
          note: null,
        },
      ];
      writeFileSync(path, JSON.stringify(promise, null, 2));
      git(root, 'commit', '-q', '-am', 'link the decision');
      return root;
    }
    const run = (root: string, cap: string, ...flags: string[]) =>
      runPipeline(root, term, ['--analysis-max-cost', cap, ...flags], {
        GITHUB_RUN_ID: undefined,
        GITHUB_RUN_ATTEMPT: undefined,
      });
    const branchOf = (root: string) =>
      git(root, 'branch', '--list', 'data/riksdag-incremental-*', '--format=%(refname:short)');
    const committed = (root: string) =>
      git(root, 'diff', '--name-only', 'HEAD', branchOf(root)).split('\n');

    it('commits the headline, and the data review accepts it', async () => {
      const root = setupLinked();
      const result = run(root, '1');
      expect(result.status, result.output).toBe(0);
      expect(committed(root)).toEqual(expect.arrayContaining([file, textFile]));
      const prepared = await prepareReviewFiles({
        root,
        baseRef: 'HEAD',
        headRef: branchOf(root),
        fetchText: async () => null,
      });
      expect(prepared.prFindings).toEqual([]);
    });

    // hemsida-5l60.15: step 9g, last, for a new decision file a promise is linked to.
    // The fixture betänkande carries no text of its own.
    const body = `<html>&lt;p&gt;${'Regeringen föreslår en sänkning. '.repeat(20)}&lt;/p&gt;</html>`;
    const addText = (root: string) => {
      const text = (id: string, xmlText: string) =>
        writeFileSync(join(root, `tools/out/riksdag-text/${id}.xml`), xmlText);
      text('HB01MJU5', xml.replace('</dokument>', `${body}</dokument>`));
      text('HB0328', `<dokumentstatus><dokument>${body}</dokument></dokumentstatus>`);
    };
    const readText = (root: string) => git(root, 'show', `${branchOf(root)}:${textFile}`);

    it('commits an Analys beside the headline', () => {
      const root = setupLinked();
      addText(root);
      const result = run(root, '1', '--decision-analyses');
      expect(result.status, result.output).toBe(0);
      expect(JSON.parse(readText(root))).toHaveProperty('analysis.meaning');
    });

    it('is not failed by the Analys writer', () => {
      const root = setupLinked();
      addText(root);
      mkdirSync(
        join(root, `tools/out/${term}-2026-08-14-local-write-decision-analysis-report.json`),
        { recursive: true },
      );
      const result = run(root, '1', '--decision-analyses');
      expect(result.status, result.output).toBe(0);
      expect(committed(root)).toContain(textFile);
    });

    it('writes no Analys unless asked to', () => {
      const root = setupLinked();
      addText(root);
      const result = run(root, '1');
      expect(result.status, result.output).toBe(0);
      expect(JSON.parse(readText(root))).not.toHaveProperty('analysis');
    });

    it('writes none with an analysis cap of 0', () => {
      const root = setupLinked();
      const result = run(root, '0', '--decision-analyses');
      expect(result.status, result.output).toBe(0);
      expect(committed(root)).not.toContain(textFile);
    });

    it('keeps the rest of the run when the writer fails', () => {
      const root = setupLinked();
      // A directory where the writer's report goes: it throws before writing its summary.
      mkdirSync(
        join(root, `tools/out/${term}-2026-08-14-local-write-decision-headlines-report.json`),
        { recursive: true },
      );
      const result = run(root, '1');
      expect(result.status, result.output).toBe(0);
      expect(result.output).toMatch(
        /step "write-decision-headlines".*ended with status "incomplete"/,
      );
      expect(committed(root)).toContain(file);
    });
  });
});

// hemsida-5l60.25: step 9d runs ingest-motions offline under `--fake`, from a seeded cache.
describe('riksdag-incremental.ts --fake: motion files', () => {
  const fixture = TERM_FIXTURES[0]!;
  it('commits the motion file of the new evidence', () => {
    const root = setup(fixture);
    seedMotion(root);
    const { status, output } = runPipeline(root, fixture.term);
    expect(status, output).toBe(0);
    const changed = git(root, 'log', '--all', '--name-only', '--format=');
    expect(changed).toContain(MOTION);
  });

  it('a failing step is incomplete and the rest of the run is committed', () => {
    const root = setup(fixture);
    seedMotion(root);
    // A motion file that does not parse stops ingest-motions before it writes anything.
    mkdirSync(join(root, MOTION, '..'), { recursive: true });
    writeFileSync(join(root, MOTION), '{}');
    git(root, 'add', MOTION);
    git(root, 'commit', '-q', '-m', 'a broken motion file');
    const { status, output } = runPipeline(root, fixture.term);
    expect(status, output).toBe(0);
    expect(output).toContain('step "ingest-motions"');
    expect(output).toContain('committed on scratch branch');
  });
});

describe('riksdag-incremental.ts with an open pipeline PR (stub gh, no network)', () => {
  it('exits 0 with a warning and a job summary naming the PR', () => {
    const dir = mkdtempSync(join(tmpdir(), 'riksdag-incremental-open-pr-'));
    try {
      writeFileSync(
        join(dir, 'gh'),
        '#!/bin/sh\necho \'[{"number":7,"createdAt":"2000-01-01T00:00:00Z"}]\'\n',
        { mode: 0o755 },
      );
      const summary = join(dir, 'summary.md');
      // An empty scratch root: were step 1 passed, the run would stop at the missing watermark.
      const result = spawnSync(
        'node',
        [
          '--experimental-strip-types',
          join(import.meta.dirname, 'riksdag-incremental.ts'),
          '--root',
          dir,
          '--max-cost',
          '5',
          '--ci-api-billing',
          '--skip-cache-restore',
        ],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: `${dir}:${process.env.PATH}`,
            GITHUB_STEP_SUMMARY: summary,
            BRUTNA_CI_API_BILLING: '1',
            ANTHROPIC_API_KEY: 'unused',
            JEV_TOKEN: 'unused',
          },
        },
      );
      expect(result.status).toBe(0);
      expect(result.stderr).toMatch(/::warning::riksdag-incremental: .*#7 \(open for \d+ days\)/);
      expect(readFileSync(summary, 'utf8')).toContain('## Riksdag incremental pipeline: skipped');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
