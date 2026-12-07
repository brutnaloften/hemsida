import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { promiseSchema } from './lib/schema.ts';

/**
 * End-to-end smoke tests for `tools/process-submission.ts` (hemsida-fngu.8): runs the REAL script
 * with `--fake --root <scratch repo>`, never the real repo, mirroring `tools/riksdag-
 * incremental.cli.test.ts`'s own pattern (spawn the real script, assert on its outputs/exit code,
 * not a hand-sequenced replica).
 *
 * `--fake` forces every judge to the deterministic offline kind
 * (`createFakeRelabelJudge`/`createFakeFileJudge`/the `fake` structured-judge kind) and reads a
 * `fake-submission-fixtures.json` file at `--root` for `createFakeSourceDeps`'s fixtures (this
 * CLI's own smoke-mode convention, see `tools/process-submission.ts`'s own doc comment).
 */
const repoRoot = resolve(import.meta.dirname, '..');
const scriptPath = resolve(repoRoot, 'tools/process-submission.ts');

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

/**
 * The whole scratch repo's status, excluding only paths this CLI is ALWAYS expected to touch on
 * every invocation regardless of outcome: its own gitignored-in-the-real-repo cache directory
 * (`tools/out`, created/written by `resolveSources`/`createTextFetcher` even on a reject) and the
 * exact `--outcome-out`/`--comment-out`/`--pr-body-out` files a test itself asked the CLI to
 * write. Code review #367, non-blocking finding #6: the earlier assertions here only checked
 * `src/data`, so an unexpected write anywhere else (docs/, src/data/sources, term.json, ...) would
 * have gone uncaught.
 */
function cleanStatus(dir: string): string {
  return git(
    dir,
    'status',
    '--porcelain',
    '--',
    '.',
    ':(exclude)tools/out',
    ':(exclude)outcome.json',
    ':(exclude)comment.md',
    ':(exclude)pr-body.md',
  );
}

function initScratchRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'process-submission-cli-'));
  tmpDirs.push(dir);
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'user.name', 'Test');
  mkdirSync(resolve(dir, 'docs'), { recursive: true });
  cpSync(resolve(repoRoot, 'docs/data-model.md'), resolve(dir, 'docs/data-model.md'));
  mkdirSync(resolve(dir, 'tools/link-configs'), { recursive: true });
  writeFileSync(
    resolve(dir, 'tools/link-configs/ci-incremental-2026-2030-v1.json'),
    JSON.stringify({
      name: 'fixture',
      judge: { kind: 'fake', model: 'fake' },
      template_version: '1',
      instructions:
        'Label documents match/partial/contradicts/no_match. Stage: preparatory/definitive.',
      inputs: {
        promises: { term: '2026-2030', id_prefix: '' },
        pairs: { kind: 'candidates' },
      },
      evidence: { max_tokens: 2000, chars_per_token: 3 },
      thresholds: { accept_labels: ['match'], min_confidence: 'medium' },
      budget: { max_cost_usd: 1, usd_per_million_tokens: 1 },
    }),
  );
  mkdirSync(resolve(dir, 'src/data/2026-2030/promises'), { recursive: true });
  writeFileSync(
    resolve(dir, 'src/data/2026-2030/term.json'),
    JSON.stringify({
      id: '2026-2030',
      roles: { S: 'opposition', M: 'government' },
      rolesPending: false,
      published: true,
      agreements: [],
      role_changes: [],
    }),
  );
  mkdirSync(resolve(dir, 'src/data/sources'), { recursive: true });
  return dir;
}

function writeIssueFile(dir: string, body: string, number = 42): string {
  const path = resolve(dir, 'issue.json');
  writeFileSync(
    path,
    JSON.stringify({
      number,
      title: 'Test submission',
      body,
      author: 'tester',
      labels: [],
      state: 'open',
    }),
  );
  return path;
}

function writeFixtures(dir: string, fixtures: unknown): void {
  writeFileSync(resolve(dir, 'fake-submission-fixtures.json'), JSON.stringify(fixtures));
}

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runCli(args: string[]): RunResult {
  const result = spawnSync(process.execPath, ['--experimental-strip-types', scriptPath, ...args], {
    encoding: 'utf8',
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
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

const PROMISE_BODY = (quote: string) =>
  [
    '### Typ av inskick',
    '',
    'Nytt löfte',
    '',
    '### Löfte (länk till löftessidan eller löftets id)',
    '',
    '_No response_',
    '',
    '### Parti',
    '',
    'Centerpartiet',
    '',
    '### Källor (en URL eller ett dok_id per rad, högst 5)',
    '',
    'valmanifest-2026-c',
    '',
    '### Citat, kopierat ordagrant ur källan',
    '',
    quote,
    '',
    '### Övrigt',
    '',
    '_No response_',
  ].join('\n');

function writeBasePromise(dir: string, id: string): void {
  writeFileSync(
    resolve(dir, 'src/data/2026-2030/promises', `${id}.json`),
    JSON.stringify({
      id,
      term: '2026-2030',
      title: 'Ett testlöfte',
      description: 'Beskrivning av testlöftet för granskningstester.',
      source: { id: 'valmanifest-2026-c', page: 1, quote: 'Ett testlöfte om något viktigt.' },
      parties: ['C'],
      roles: { C: 'government' },
      type: 'legislative',
      area: 'Kriminalpolitik',
      keywords: ['test'],
      verdict: { value: 'unassessed', reasoning: '', date: '2026-01-01', history: [] },
      evidence: [],
    }),
  );
}

function writeManifestoSource(dir: string): void {
  writeFileSync(
    resolve(dir, 'src/data/sources/valmanifest-2026-c.json'),
    JSON.stringify({
      id: 'valmanifest-2026-c',
      title: 'Centerpartiets valmanifest 2026',
      kind: 'manifesto',
      parties: ['C'],
      date: '2026-07-03',
      url: 'https://example.org/valmanifest-2026-c.pdf',
      archive: 'https://web.archive.org/web/2026/https://example.org/valmanifest-2026-c.pdf',
    }),
  );
}

describe('process-submission --fake', () => {
  it('evidence submission -> open_pr, exactly one promise file changed', () => {
    const dir = initScratchRepo();
    writeBasePromise(dir, 'val2026-c-test-promise');
    writeFixtures(dir, {
      riksdagDocuments: {
        H1A1: {
          doktyp: 'dir',
          rm: '2026/27',
          beteckning: '1',
          titel: 'Kommittédirektiv om testlöftet',
          datum: '2026-11-01',
          dokument_url_html: 'https://data.riksdagen.se/dokument/H1A1',
          text: 'Regeringen beslutar att en utredning ska tillsättas för att genomföra testlöftet i sin helhet.',
        },
      },
    });
    const issuePath = writeIssueFile(dir, EVIDENCE_BODY('val2026-c-test-promise', 'H1A1'));
    const result = runCli([
      '--issue-file',
      issuePath,
      '--fake',
      '--root',
      dir,
      '--outcome-out',
      resolve(dir, 'outcome.json'),
      '--pr-body-out',
      resolve(dir, 'pr-body.md'),
      '--comment-out',
      resolve(dir, 'comment.md'),
    ]);
    expect(result.stderr + result.stdout).not.toContain('Error');
    expect(result.status).toBe(0);
    const outcome = JSON.parse(readFileSync(resolve(dir, 'outcome.json'), 'utf8'));
    expect(outcome.action).toBe('open_pr');
    expect(outcome.files).toHaveLength(1);
    expect(outcome.files[0]).toBe('src/data/2026-2030/promises/val2026-c-test-promise.json');
    const prBody = readFileSync(resolve(dir, 'pr-body.md'), 'utf8');
    expect(prBody).toContain('Closes #42');
  });

  it('already-present evidence -> reject, no file written', () => {
    const dir = initScratchRepo();
    writeBasePromise(dir, 'val2026-c-test-promise');
    // Pre-seed the promise with the document already as evidence.
    const path = resolve(dir, 'src/data/2026-2030/promises/val2026-c-test-promise.json');
    const existing = JSON.parse(readFileSync(path, 'utf8'));
    existing.evidence = [
      {
        kind: 'dir',
        dok_id: 'H1A1',
        designation: 'Dir. 2026/27:1',
        title: 'Kommittédirektiv om testlöftet',
        date: '2026-11-01',
        url: 'https://data.riksdagen.se/dokument/H1A1',
        relevance: 'full',
        confidence: 'high',
        note: 'test',
      },
    ];
    writeFileSync(path, JSON.stringify(existing));
    writeFixtures(dir, {
      riksdagDocuments: {
        H1A1: {
          doktyp: 'dir',
          rm: '2026/27',
          beteckning: '1',
          titel: 'Kommittédirektiv om testlöftet',
          datum: '2026-11-01',
          dokument_url_html: 'https://data.riksdagen.se/dokument/H1A1',
          text: 'Regeringen beslutar att en utredning ska tillsättas för att genomföra testlöftet i sin helhet.',
        },
      },
    });
    const issuePath = writeIssueFile(dir, EVIDENCE_BODY('val2026-c-test-promise', 'H1A1'));
    const before = cleanStatus(dir);
    const result = runCli([
      '--issue-file',
      issuePath,
      '--fake',
      '--root',
      dir,
      '--outcome-out',
      resolve(dir, 'outcome.json'),
      '--comment-out',
      resolve(dir, 'comment.md'),
    ]);
    expect(result.status).toBe(0);
    const outcome = JSON.parse(readFileSync(resolve(dir, 'outcome.json'), 'utf8'));
    expect(outcome.action).toBe('reject');
    expect(outcome.files).toHaveLength(0);
    const comment = readFileSync(resolve(dir, 'comment.md'), 'utf8');
    expect(comment).toMatch(/redan/);
    expect(cleanStatus(dir)).toBe(before);
  });

  it('non-Riksdag source for evidence -> reject with a Swedish reason, no file written', () => {
    const dir = initScratchRepo();
    writeBasePromise(dir, 'val2026-c-test-promise');
    writeFixtures(dir, {});
    const issuePath = writeIssueFile(
      dir,
      EVIDENCE_BODY('val2026-c-test-promise', 'https://example.com/not-riksdag'),
    );
    const result = runCli([
      '--issue-file',
      issuePath,
      '--fake',
      '--root',
      dir,
      '--outcome-out',
      resolve(dir, 'outcome.json'),
      '--comment-out',
      resolve(dir, 'comment.md'),
    ]);
    expect(result.status).toBe(0);
    const outcome = JSON.parse(readFileSync(resolve(dir, 'outcome.json'), 'utf8'));
    expect(outcome.action).toBe('reject');
    expect(outcome.files).toHaveLength(0);
    expect(outcome.reasons.join(' ')).toMatch(/riksdagsdokument/);
    // Code review #367, blocking finding #5: not just the `reasons` array, but the actual
    // rendered Swedish comment a visitor would read.
    const comment = readFileSync(resolve(dir, 'comment.md'), 'utf8');
    expect(comment).toMatch(/riksdagsdokument/);
    expect(comment).toContain('kunde inte godkännas automatiskt');
  });

  it('promise submission -> open_pr with a new promise file', () => {
    const dir = initScratchRepo();
    writeManifestoSource(dir);
    const quote = 'Vi vill genomföra en kraftfull satsning på testpolitiken under mandatperioden.';
    writeFixtures(dir, { sourcePages: { 'valmanifest-2026-c': [quote] } });
    const issuePath = writeIssueFile(dir, PROMISE_BODY(quote));
    const result = runCli([
      '--issue-file',
      issuePath,
      '--fake',
      '--root',
      dir,
      '--outcome-out',
      resolve(dir, 'outcome.json'),
      '--pr-body-out',
      resolve(dir, 'pr-body.md'),
    ]);
    expect(result.status).toBe(0);
    const outcome = JSON.parse(readFileSync(resolve(dir, 'outcome.json'), 'utf8'));
    expect(outcome.action).toBe('open_pr');
    expect(outcome.files).toHaveLength(1);
    expect(outcome.files[0]).toMatch(/^src\/data\/2026-2030\/promises\/.*\.json$/);
    const written = JSON.parse(readFileSync(resolve(dir, outcome.files[0]), 'utf8'));
    expect(written.verdict.value).toBe('unassessed');
    expect(written.evidence).toEqual([]);
    // Code review #367, blocking finding #5: a real schema violation in a drafted new promise
    // must be caught by CI, not just by chance — so parse the actual written file through the
    // SAME schema the site/content-collection load uses, not just spot-check a couple of fields.
    expect(() => promiseSchema.parse(written)).not.toThrow();
  });

  it('duplicate promise quote -> reject, no file written', () => {
    const dir = initScratchRepo();
    writeManifestoSource(dir);
    const quote = 'Vi vill genomföra en kraftfull satsning på testpolitiken under mandatperioden.';
    writeFileSync(
      resolve(dir, 'src/data/2026-2030/promises/val2026-c-existing.json'),
      JSON.stringify({
        id: 'val2026-c-existing',
        term: '2026-2030',
        title: 'Ett redan existerande löfte',
        description: 'Beskrivning.',
        source: { id: 'valmanifest-2026-c', page: 1, quote },
        parties: ['C'],
        roles: { C: 'government' },
        type: 'legislative',
        area: 'Kriminalpolitik',
        keywords: ['test'],
        verdict: { value: 'unassessed', reasoning: '', date: '2026-01-01', history: [] },
        evidence: [],
      }),
    );
    writeFixtures(dir, { sourcePages: { 'valmanifest-2026-c': [quote] } });
    const issuePath = writeIssueFile(dir, PROMISE_BODY(quote));
    const before = cleanStatus(dir);
    const result = runCli([
      '--issue-file',
      issuePath,
      '--fake',
      '--root',
      dir,
      '--outcome-out',
      resolve(dir, 'outcome.json'),
      '--comment-out',
      resolve(dir, 'comment.md'),
    ]);
    expect(result.status).toBe(0);
    const outcome = JSON.parse(readFileSync(resolve(dir, 'outcome.json'), 'utf8'));
    expect(outcome.action).toBe('reject');
    expect(outcome.reasons.join(' ')).toMatch(/används redan/);
    // Code review #367, blocking finding #5: also check the actual rendered Swedish comment, not
    // just the `reasons` array.
    const comment = readFileSync(resolve(dir, 'comment.md'), 'utf8');
    expect(comment).toMatch(/används redan/);
    expect(comment).toContain('kunde inte godkännas automatiskt');
    expect(cleanStatus(dir)).toBe(before);
  });

  it('a --max-cost below the first estimate -> budget_exceeded, clean git status', () => {
    const dir = initScratchRepo();
    writeBasePromise(dir, 'val2026-c-test-promise');
    writeFixtures(dir, {
      riksdagDocuments: {
        H1A1: {
          doktyp: 'dir',
          rm: '2026/27',
          beteckning: '1',
          titel: 'Kommittédirektiv om testlöftet',
          datum: '2026-11-01',
          dokument_url_html: 'https://data.riksdagen.se/dokument/H1A1',
          text: 'Regeringen beslutar att en utredning ska tillsättas för att genomföra testlöftet i sin helhet.',
        },
      },
    });
    const issuePath = writeIssueFile(dir, EVIDENCE_BODY('val2026-c-test-promise', 'H1A1'));
    const before = cleanStatus(dir);
    const result = runCli([
      '--issue-file',
      issuePath,
      '--fake',
      '--root',
      dir,
      '--max-cost',
      '0.0000001',
      '--outcome-out',
      resolve(dir, 'outcome.json'),
    ]);
    expect(result.status).toBe(0);
    const outcome = JSON.parse(readFileSync(resolve(dir, 'outcome.json'), 'utf8'));
    expect(outcome.action).toBe('budget_exceeded');
    expect(cleanStatus(dir)).toBe(before);
  });

  it('--judge api without --ci-api-billing exits non-zero before any network call', () => {
    const dir = initScratchRepo();
    writeBasePromise(dir, 'val2026-c-test-promise');
    const issuePath = writeIssueFile(dir, EVIDENCE_BODY('val2026-c-test-promise', 'H1A1'));
    const result = runCli([
      '--issue-file',
      issuePath,
      '--judge',
      'api',
      '--root',
      dir,
      '--max-cost',
      '2',
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/ci-api-billing|api-billing gate/);
  });

  it('missing --max-cost with a real judge exits non-zero', () => {
    const dir = initScratchRepo();
    writeBasePromise(dir, 'val2026-c-test-promise');
    const issuePath = writeIssueFile(dir, EVIDENCE_BODY('val2026-c-test-promise', 'H1A1'));
    const result = runCli(['--issue-file', issuePath, '--judge', 'claude', '--root', dir]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--max-cost is required/);
  });

  // Code review #367, non-blocking finding #5: a flag-validation failure must be a clean one-line
  // message, never a raw Node stack trace.
  it('--revise without --pr-comment-file exits non-zero with a clean one-line message', () => {
    const dir = initScratchRepo();
    writeBasePromise(dir, 'val2026-c-test-promise');
    const issuePath = writeIssueFile(dir, EVIDENCE_BODY('val2026-c-test-promise', 'H1A1'));
    const result = runCli(['--issue-file', issuePath, '--revise', '--root', dir]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/process-submission: --revise requires --pr-comment-file/);
    expect(result.stderr).not.toMatch(/at file:|at Object\.|\.ts:\d+:\d+/);
  });

  it('--pr-comment-file without --revise exits non-zero with a clean one-line message', () => {
    const dir = initScratchRepo();
    writeBasePromise(dir, 'val2026-c-test-promise');
    const issuePath = writeIssueFile(dir, EVIDENCE_BODY('val2026-c-test-promise', 'H1A1'));
    const commentPath = resolve(dir, 'comment-in.txt');
    writeFileSync(commentPath, 'Please re-check this.');
    const result = runCli([
      '--issue-file',
      issuePath,
      '--pr-comment-file',
      commentPath,
      '--root',
      dir,
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--pr-comment-file is only valid with --revise/);
  });

  describe('--revise', () => {
    // `beteckning` (not just `text`) is what varies between the two fixtures below: the fake
    // judge's own `reason_en`/label is a fixed string regardless of document text (so the
    // persisted evidence `note` never actually changes with the text alone), but `beteckning`
    // feeds straight into the persisted `designation` field (`Dir. 2026/27:<beteckning>`) — a real
    // difference the written promise file (and so `git diff`) can actually see.
    function docFixtures(beteckning: string) {
      return {
        riksdagDocuments: {
          H1A1: {
            doktyp: 'dir',
            rm: '2026/27',
            beteckning,
            titel: 'Kommittédirektiv om testlöftet',
            datum: '2026-11-01',
            dokument_url_html: 'https://data.riksdagen.se/dokument/H1A1',
            text: 'Regeringen beslutar att en utredning ska tillsättas för att genomföra testlöftet i sin helhet.',
          },
        },
      };
    }

    /** Runs the real CLI once, exactly like the "open_pr" smoke test above, then commits whatever
     * it wrote — simulating the already-open PR branch `--revise` runs against. */
    function runFirstAndCommit(dir: string, issuePath: string): void {
      const first = runCli([
        '--issue-file',
        issuePath,
        '--fake',
        '--root',
        dir,
        '--outcome-out',
        resolve(dir, 'outcome.json'),
      ]);
      expect(first.status).toBe(0);
      const outcome = JSON.parse(readFileSync(resolve(dir, 'outcome.json'), 'utf8'));
      expect(outcome.action).toBe('open_pr');
      git(dir, 'add', '-A');
      git(dir, 'commit', '-q', '-m', 'simulated submission PR');
    }

    function writeCommentFile(dir: string, text = 'Please double-check this.'): string {
      const path = resolve(dir, 'comment-in.txt');
      writeFileSync(path, text);
      return path;
    }

    it('re-running with unchanged inputs -> no_change, working tree stays clean', () => {
      const dir = initScratchRepo();
      writeBasePromise(dir, 'val2026-c-test-promise');
      writeFixtures(dir, docFixtures('1'));
      const issuePath = writeIssueFile(dir, EVIDENCE_BODY('val2026-c-test-promise', 'H1A1'));
      runFirstAndCommit(dir, issuePath);

      const commentPath = writeCommentFile(dir);
      const before = cleanStatus(dir);
      const result = runCli([
        '--issue-file',
        issuePath,
        '--revise',
        '--pr-comment-file',
        commentPath,
        '--fake',
        '--root',
        dir,
        '--outcome-out',
        resolve(dir, 'outcome.json'),
      ]);
      expect(result.status).toBe(0);
      const outcome = JSON.parse(readFileSync(resolve(dir, 'outcome.json'), 'utf8'));
      expect(outcome.action).toBe('no_change');
      expect(cleanStatus(dir)).toBe(before);
    });

    it('re-running after the cited document was re-designated -> revised, file differs from HEAD', () => {
      const dir = initScratchRepo();
      writeBasePromise(dir, 'val2026-c-test-promise');
      writeFixtures(dir, docFixtures('1'));
      const issuePath = writeIssueFile(dir, EVIDENCE_BODY('val2026-c-test-promise', 'H1A1'));
      runFirstAndCommit(dir, issuePath);

      // Simulate the document's own metadata having changed since the first run (e.g. a
      // refetch/re-designation) — this changes the deterministically-persisted `designation`
      // field on the written evidence entry.
      writeFixtures(dir, docFixtures('2'));
      const commentPath = writeCommentFile(dir);
      const result = runCli([
        '--issue-file',
        issuePath,
        '--revise',
        '--pr-comment-file',
        commentPath,
        '--fake',
        '--root',
        dir,
        '--outcome-out',
        resolve(dir, 'outcome.json'),
      ]);
      expect(result.status).toBe(0);
      const outcome = JSON.parse(readFileSync(resolve(dir, 'outcome.json'), 'utf8'));
      expect(outcome.action).toBe('revised');
      expect(outcome.files).toHaveLength(1);
      // The working tree now differs from HEAD at that path (uncommitted — committing it is the
      // calling workflow's job, not this tool's).
      expect(git(dir, 'diff', '--name-only')).toContain(outcome.files[0]);
    });

    // Code review on this bead's PR (blocking finding #3): a new-promise submission's own
    // `--revise` run used to self-reject every time, because `runPromiseFlow` (`./lib/submission/
    // run.ts`) compared the submitted quote against every EXISTING promise of the term, including
    // the PR branch's own already-written draft from round 1 — a record whose `source.quote` IS
    // the submitted quote by construction. These two tests are the ones the reviewer asked for:
    // one proving the self-rejection is fixed (unchanged inputs -> `no_change`, not `reject`), one
    // proving the second, masking bug underneath it is fixed too (a revise that genuinely drafts a
    // NEW file, under a NEW id/filename, must report `revised`, not a `git diff --quiet`-silenced
    // false `no_change` — `git status --porcelain` with `--untracked-files=normal` catches the
    // untracked file a plain `git diff` cannot see).
    function runFirstPromiseAndCommit(dir: string, issuePath: string): void {
      const first = runCli([
        '--issue-file',
        issuePath,
        '--fake',
        '--root',
        dir,
        '--outcome-out',
        resolve(dir, 'outcome.json'),
      ]);
      expect(first.status).toBe(0);
      const outcome = JSON.parse(readFileSync(resolve(dir, 'outcome.json'), 'utf8'));
      expect(outcome.action).toBe('open_pr');
      git(dir, 'add', '-A');
      git(dir, 'commit', '-q', '-m', 'simulated new-promise submission PR');
    }

    it("promise type: re-running with unchanged inputs -> no_change, never self-rejects on the PR's own already-written draft", () => {
      const dir = initScratchRepo();
      writeManifestoSource(dir);
      const quote =
        'Vi vill genomföra en kraftfull satsning på testpolitiken under mandatperioden.';
      writeFixtures(dir, { sourcePages: { 'valmanifest-2026-c': [quote] } });
      const issuePath = writeIssueFile(dir, PROMISE_BODY(quote));
      runFirstPromiseAndCommit(dir, issuePath);

      const commentPath = writeCommentFile(dir);
      const before = cleanStatus(dir);
      const result = runCli([
        '--issue-file',
        issuePath,
        '--revise',
        '--pr-comment-file',
        commentPath,
        '--fake',
        '--root',
        dir,
        '--outcome-out',
        resolve(dir, 'outcome.json'),
      ]);
      expect(result.status).toBe(0);
      const outcome = JSON.parse(readFileSync(resolve(dir, 'outcome.json'), 'utf8'));
      // Before the fix, `findDuplicateSourceQuote` matched the submitted quote against the PR's
      // own round-1 draft and this came back `reject` every time.
      expect(outcome.action).toBe('no_change');
      expect(cleanStatus(dir)).toBe(before);
    });

    // Second code review on this bead's PR (hemsida-wylq), Critical blocking finding: the above
    // self-record lookup compared quotes with plain `normalizeText`, a strict exact comparison
    // not updated when `findDuplicateSourceQuote`/`rejectedQuoteKey` (prior review round) switched
    // to the loose-key comparison (`run.ts`'s `looseKey` import). When round 1 located the
    // submitted quote via `locateQuote`'s loose (hyphen/line-wrap) fallback, the PR's own stored
    // promise keeps the page's own UNHEALED text (e.g. "studie- medelsavskrivning") while the
    // submission's quote is the healed spelling -- so the strict lookup failed to find the PR's
    // own record, leaving it in `existingOfTerm` where the now loose-key-aware
    // `findDuplicateSourceQuote` flagged the revise's quote as a duplicate OF THE PR'S OWN RECORD
    // and rejected every comment-triggered re-review on such a PR. This is the same fixture
    // artifact as `tools/lib/manifesto-extract.test.ts`'s and `promise-draft.test.ts`'s own
    // hyphen-split regression cases (the real valmanifest-2022-c page 22 "studie- medelsavskrivning"
    // line-wrap).
    it('promise type: a revise on a PR whose own quote was located via the loose (hyphen-split) fallback -> no_change, never self-rejects', () => {
      const dir = initScratchRepo();
      writeManifestoSource(dir);
      const pageArtifact =
        'Med hjälp av fler vägar in i läraryrket och studie- medelsavskrivning kan vi rekrytera fler behöriga lärare i hela landet.';
      const submittedQuote =
        'Med hjälp av fler vägar in i läraryrket och studiemedelsavskrivning kan vi rekrytera fler behöriga lärare i hela landet.';
      writeFixtures(dir, { sourcePages: { 'valmanifest-2026-c': [pageArtifact] } });
      const issuePath = writeIssueFile(dir, PROMISE_BODY(submittedQuote));
      runFirstPromiseAndCommit(dir, issuePath);

      const commentPath = writeCommentFile(dir);
      const before = cleanStatus(dir);
      const result = runCli([
        '--issue-file',
        issuePath,
        '--revise',
        '--pr-comment-file',
        commentPath,
        '--fake',
        '--root',
        dir,
        '--outcome-out',
        resolve(dir, 'outcome.json'),
      ]);
      expect(result.status).toBe(0);
      const outcome = JSON.parse(readFileSync(resolve(dir, 'outcome.json'), 'utf8'));
      // Before the fix: the strict `normalizeText` self-record lookup missed the PR's own
      // loose-matched record, so `findDuplicateSourceQuote` treated the revise's (healed) quote
      // as a duplicate of that same record and this came back `reject`.
      expect(outcome.action).toBe('no_change');
      expect(cleanStatus(dir)).toBe(before);
    });

    // Review on PR #370 blocking finding #2: a title-changing revise used to derive a brand-new
    // id/filename (`deriveDraftId`, since the PR's own existing record is deliberately excluded
    // from `existingIds` so it cannot self-reject) while nothing deleted the original round-1
    // file -- leaving TWO promise files in the PR quoting the same source passage. The fix
    // (`run.ts` threads `selfRecord.id` through as `draftNewPromise`'s `reuseId`) makes the
    // redraft overwrite the SAME file under the SAME id regardless of the title change, so this
    // test now asserts exactly that: one file, same path as round 1's own, modified (not
    // untracked).
    it('promise type: a title-changing revise reuses the original id/file -- exactly one promise file, reported "revised"', () => {
      const dir = initScratchRepo();
      writeManifestoSource(dir);
      const quote =
        'Vi vill genomföra en kraftfull satsning på testpolitiken under mandatperioden.';
      writeFixtures(dir, { sourcePages: { 'valmanifest-2026-c': [quote] } });
      const issuePath = writeIssueFile(dir, PROMISE_BODY(quote));
      runFirstPromiseAndCommit(dir, issuePath);

      const promisesDir = resolve(dir, 'src/data/2026-2030/promises');
      const originalFiles = readdirSync(promisesDir);
      expect(originalFiles).toHaveLength(1);
      const originalFile = originalFiles[0]!;

      // Change the surrounding page text (never the submitted quote itself, which must still be
      // locatable) so the fake drafter's title -- `pageText.slice(0, 60)` -- comes out different.
      // Before the fix this derived a different id/filename (`deriveDraftId`); now the id is
      // reused verbatim, so only the content of the SAME file changes.
      writeFixtures(dir, {
        sourcePages: {
          'valmanifest-2026-c': [`En uppdaterad formulering som ändrar rubriken helt. ${quote}`],
        },
      });
      const commentPath = writeCommentFile(dir);
      const result = runCli([
        '--issue-file',
        issuePath,
        '--revise',
        '--pr-comment-file',
        commentPath,
        '--fake',
        '--root',
        dir,
        '--outcome-out',
        resolve(dir, 'outcome.json'),
      ]);
      expect(result.status).toBe(0);
      const outcome = JSON.parse(readFileSync(resolve(dir, 'outcome.json'), 'utf8'));
      expect(outcome.action).toBe('revised');
      expect(outcome.files).toHaveLength(1);
      expect(outcome.files[0]).toBe(`src/data/2026-2030/promises/${originalFile}`);

      // Exactly one promise file on disk -- never two.
      const filesAfter = readdirSync(promisesDir);
      expect(filesAfter).toEqual([originalFile]);

      // The SAME file was modified in place, not left untracked alongside a new one -- `git
      // status --porcelain` reports a tracked modification (`"M "`/`" M "`), never `"?? "`.
      expect(git(dir, 'status', '--porcelain', '--', outcome.files[0])).toMatch(/^.?M /);
    });
  });

  // An `action: 'error'` outcome (an unexpected but
  // STRUCTURED crash, caught by this tool's own top-level try/catch and reported like any other
  // outcome) must exit 0, not 1 -- the calling workflow's "post comment"/"read the outcome" steps
  // are gated on `steps.run_process.outcome == 'success'`, so a non-zero exit here would make the
  // cost marker and the Swedish error text silently vanish. A malformed `rejected-candidates.json`
  // (no try/catch around that `JSON.parse` in `./lib/submission/run.ts`'s `loadRejectedCandidates`)
  // forces a genuine uncaught throw deep inside `processSubmission`, which this tool's own
  // try/catch turns into a clean `action: 'error'` outcome.
  it('an unexpected crash inside processSubmission -> action "error", exit 0, outcome/comment files still written', () => {
    const dir = initScratchRepo();
    writeManifestoSource(dir);
    // A malformed `rejected-candidates.json` (no try/catch around that `JSON.parse` in
    // `./lib/submission/run.ts`'s `loadRejectedCandidates`, which the promise flow calls right
    // after a successful `resolveSources`) forces a genuine uncaught throw deep inside
    // `processSubmission`.
    writeFileSync(resolve(dir, 'src/data/2026-2030/rejected-candidates.json'), 'not valid json');
    const quote = 'Vi vill genomföra en kraftfull satsning på testpolitiken under mandatperioden.';
    writeFixtures(dir, { sourcePages: { 'valmanifest-2026-c': [quote] } });
    const issuePath = writeIssueFile(dir, PROMISE_BODY(quote));
    const outcomePath = resolve(dir, 'outcome.json');
    const commentPath = resolve(dir, 'comment.md');
    const result = runCli([
      '--issue-file',
      issuePath,
      '--fake',
      '--root',
      dir,
      '--outcome-out',
      outcomePath,
      '--comment-out',
      commentPath,
    ]);
    expect(result.status).toBe(0);
    const outcome = JSON.parse(readFileSync(outcomePath, 'utf8'));
    expect(outcome.action).toBe('error');
    expect(outcome.error_en).toBeTruthy();
    const comment = readFileSync(commentPath, 'utf8');
    expect(comment).not.toContain(outcome.error_en);
    expect(comment).toMatch(/tekniskt fel/);
    // The error-outcome comment must still carry the hidden cost marker: the calling workflow's
    // daily-cap ledger sums these markers to track spend, so an error path that silently drops it
    // would make real spend invisible to the cap.
    expect(comment).toMatch(/<!-- submission-cost usd=\d+\.\d{4} -->/);
  });

  it('--dry-run makes no network call and writes nothing', () => {
    const dir = initScratchRepo();
    writeBasePromise(dir, 'val2026-c-test-promise');
    const issuePath = writeIssueFile(dir, EVIDENCE_BODY('val2026-c-test-promise', 'H1A1'));
    const before = git(dir, 'status', '--porcelain');
    const result = runCli(['--issue-file', issuePath, '--dry-run', '--root', dir]);
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/dry-run/);
    expect(git(dir, 'status', '--porcelain')).toBe(before);
  });
});
