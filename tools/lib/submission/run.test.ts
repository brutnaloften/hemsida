import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createBudget, type Budget } from '../run-budget.ts';
import { createReviewMemoryCache } from '../data-review/cache.ts';
import { renderReviewContext } from '../data-review/context.ts';
import { createFakeFileJudge } from '../data-review/judge.ts';
import { createFakeRelabelJudge } from '../data-review/retry-judge.ts';
import { createFakeReasoningJudge } from '../write-reasoning.ts';
import { createTextFetcher } from '../riksdag-text.ts';
import { promiseSchema } from '../schema.ts';
import { createFakePromiseDraftJudge } from './promise-draft.ts';
import { createFakePromiseReviewJudge } from './promise-review.ts';
import { createFakeSourceDeps, type FakeSourceFixtures } from './sources.ts';
import { renderIssueComment } from './outcome.ts';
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

const EVIDENCE_BODY_MULTI = (promiseId: string, dokIds: readonly string[]) =>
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
    ...dokIds,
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

const repoRoot = resolve(import.meta.dirname, '../../..');

/** `docs/data-model.md` (verdict rules + promise field rules) and a minimal link-config: every
 * real flow this module runs (evidence AND promise) reads one or both from `root`, exactly like
 * `tools/process-submission.cli.test.ts`'s own `initScratchRepo`. */
function writeDocsAndLinkConfig(dir: string, term = '2026-2030'): void {
  mkdirSync(resolve(dir, 'docs'), { recursive: true });
  cpSync(resolve(repoRoot, 'docs/data-model.md'), resolve(dir, 'docs/data-model.md'));
  mkdirSync(resolve(dir, 'tools/link-configs'), { recursive: true });
  writeFileSync(
    resolve(dir, `tools/link-configs/ci-incremental-${term}-v1.json`),
    JSON.stringify({
      name: 'fixture',
      judge: { kind: 'fake', model: 'fake' },
      template_version: '1',
      instructions:
        'Label documents match/partial/contradicts/no_match. Stage: preparatory/definitive.',
      inputs: { promises: { term, id_prefix: '' }, pairs: { kind: 'candidates' } },
      evidence: { max_tokens: 2000, chars_per_token: 3 },
      thresholds: { accept_labels: ['match'], min_confidence: 'medium' },
      budget: { max_cost_usd: 1, usd_per_million_tokens: 1 },
    }),
  );
}

function writeTerm(dir: string, term = '2026-2030'): void {
  mkdirSync(resolve(dir, `src/data/${term}/promises`), { recursive: true });
  writeFileSync(
    resolve(dir, `src/data/${term}/term.json`),
    JSON.stringify({
      id: term,
      roles: { C: 'government' },
      rolesPending: false,
      published: true,
      agreements: [],
      role_changes: [],
    }),
  );
  writeDocsAndLinkConfig(dir, term);
}

function writeBasePromise(
  dir: string,
  id: string,
  overrides: Record<string, unknown> = {},
  term = '2026-2030',
): void {
  writeFileSync(
    resolve(dir, `src/data/${term}/promises`, `${id}.json`),
    JSON.stringify({
      id,
      term,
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
      ...overrides,
    }),
  );
}

function writeManifestoSource(dir: string): void {
  mkdirSync(resolve(dir, 'src/data/sources'), { recursive: true });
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

/** A `ProcessSubmissionDeps` driven entirely by real (deterministic) fake judges and
 * `createFakeSourceDeps`'s offline fixtures, for tests that need the whole flow (unlike
 * `fakeDeps`'s default `unusedJudgeStub`s, which exist precisely to PROVE a code path never calls
 * a judge at all). */
function fakeFixtureDeps(
  dir: string,
  fixtures: FakeSourceFixtures,
  overrides: Partial<ProcessSubmissionDeps> = {},
): ProcessSubmissionDeps {
  const sourceDeps = createFakeSourceDeps(dir, fixtures, {
    cacheDir: resolve(dir, 'tools/out/fake-submission'),
  });
  const fetchText = createTextFetcher({
    cacheDir: sourceDeps.riksdagTextCacheDir,
    fetch: sourceDeps.fetch,
    minIntervalMs: 0,
  });
  return fakeDeps(dir, {
    sourceDeps,
    fetchText,
    evidenceDrafterJudge: createFakeRelabelJudge(),
    fileReviewerJudge: createFakeFileJudge(),
    promiseDrafterJudge: createFakePromiseDraftJudge(),
    promiseReviewerJudge: createFakePromiseReviewJudge(),
    reasoningJudge: createFakeReasoningJudge(),
    ...overrides,
  });
}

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
    expect(outcome.reject_reason).toBe('promise_not_found');
    expect(outcome.reasons.join(' ')).toMatch(/kunde inte hittas/);
    expect(outcome.spend.spent_usd).toBe(0);
  });

  it('rejects when the issue body itself fails to parse', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'process-submission-run-'));
    tmpDirs.push(dir);
    const deps = fakeDeps(dir);
    const outcome = await processSubmission({ issueNumber: 2, issueBody: 'not a form body' }, deps);
    expect(outcome.action).toBe('reject');
    expect(outcome.reject_reason).toBe('invalid_submission');
    expect(outcome.reasons.length).toBeGreaterThan(0);
  });

  // ---------------------------------------------------------------------------
  // Code review #367, blocking finding #5: S-9 pre-checks must spend nothing and must never call
  // a judge at all — `fakeDeps`'s default `unusedJudgeStub`s already throw if a judge is called,
  // so a passing test here IS the "never called" proof, not just an incidental side effect.
  // ---------------------------------------------------------------------------

  it('already-present evidence: zero model calls, zero spend, no network fetch needed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'process-submission-run-'));
    tmpDirs.push(dir);
    writeTerm(dir);
    writeBasePromise(dir, 'val2026-c-test', {
      evidence: [
        {
          kind: 'dir',
          dok_id: 'H1A1',
          designation: 'Dir. 2026/27:1',
          title: 'Kommittédirektiv om testlöftet',
          date: '2026-11-01',
          url: 'https://data.riksdagen.se/dokument/H1A1',
          relevance: 'full',
          note: 'test',
        },
      ],
    });
    const deps = fakeDeps(dir); // every judge is `unusedJudgeStub`: calling one throws.
    const outcome = await processSubmission(
      { issueNumber: 10, issueBody: EVIDENCE_BODY('val2026-c-test', 'H1A1') },
      deps,
    );
    expect(outcome.action).toBe('reject');
    expect(outcome.reject_reason).toBe('already_known');
    expect(outcome.spend.spent_usd).toBe(0);
    expect(outcome.reasons.join(' ')).toMatch(/redan/);
    const comment = renderIssueComment(outcome);
    expect(comment).toMatch(/redan/);
    expect(comment).toContain('kunde inte godkännas automatiskt');
  });

  it('a document already blocked by verdict history: zero model calls, zero spend', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'process-submission-run-'));
    tmpDirs.push(dir);
    writeTerm(dir);
    writeBasePromise(dir, 'val2026-c-test');
    writeFileSync(
      resolve(dir, 'src/data/2026-2030/verdict-history.json'),
      JSON.stringify({
        entries: [
          {
            id: 'val2026-c-test',
            date: '2026-11-15',
            source: 'reviewer_revert',
            rejected_pairs: [{ dok_id: 'H1A1', designation: 'Dir. 2026/27:1' }],
            reason: 'reviewer objected: document does not support the promise',
            categories: ['evidence_mismatch'],
            active: true,
          },
        ],
      }),
    );
    const deps = fakeDeps(dir); // every judge is `unusedJudgeStub`: calling one throws.
    const outcome = await processSubmission(
      { issueNumber: 11, issueBody: EVIDENCE_BODY('val2026-c-test', 'H1A1') },
      deps,
    );
    expect(outcome.action).toBe('reject');
    expect(outcome.reject_reason).toBe('already_known');
    expect(outcome.spend.spent_usd).toBe(0);
    expect(outcome.reasons.join(' ')).toMatch(/avvisats tidigare/);
  });

  // ---------------------------------------------------------------------------
  // Fabricated quote (code review #367, blocking finding #5: no such test existed at all).
  // `locateQuote` runs before any model call/budget check, so this is also zero-spend.
  // ---------------------------------------------------------------------------

  it('a submitted quote that does not appear verbatim in the source -> reject, zero spend', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'process-submission-run-'));
    tmpDirs.push(dir);
    writeTerm(dir);
    writeManifestoSource(dir);
    const realPage =
      'Vi vill genomföra en kraftfull satsning på testpolitiken under mandatperioden.';
    const fabricated =
      'Detta citat är helt uppfunnet och förekommer inte i källan alls, ordagrant.';
    const deps = fakeFixtureDeps(
      dir,
      { sourcePages: { 'valmanifest-2026-c': [realPage] } },
      { budget: createBudget(2) },
    );
    const outcome = await processSubmission(
      { issueNumber: 12, issueBody: PROMISE_BODY(fabricated) },
      deps,
    );
    expect(outcome.action).toBe('reject');
    expect(outcome.reject_reason).toBe('promise_not_drafted');
    expect(outcome.spend.spent_usd).toBe(0);
    expect(outcome.reasons.join(' ')).toMatch(/hittades inte ordagrant/);
  });

  // ---------------------------------------------------------------------------
  // Multi-document evidence (code review #367, blocking findings #1 and #2).
  // ---------------------------------------------------------------------------

  it('the same document cited twice is drafted and billed once (hemsida-z5x0)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'process-submission-run-'));
    tmpDirs.push(dir);
    writeTerm(dir);
    writeBasePromise(dir, 'val2026-c-test', { type: 'legislative' });
    const fixtures: FakeSourceFixtures = {
      riksdagDocuments: {
        PR01: {
          doktyp: 'prop',
          rm: '2026/27',
          beteckning: '45',
          titel: 'Proposition 1 om testlöftet',
          datum: '2026-10-01',
          dokument_url_html: 'https://data.riksdagen.se/dokument/PR01',
          text: 'Regeringen föreslår åtgärder för att genomföra testlöftet.',
        },
      },
    };
    const budget = createBudget(10);
    const deps = fakeFixtureDeps(dir, fixtures, { budget });
    const outcome = await processSubmission(
      { issueNumber: 14, issueBody: EVIDENCE_BODY_MULTI('val2026-c-test', ['PR01', 'PR01']) },
      deps,
    );
    expect(outcome.action).toBe('open_pr');
    const steps = budget.summary().entries.map((e) => e.step);
    expect(steps.filter((s) => s === 'submission-evidence-relabel')).toHaveLength(1);
    expect(steps).toContain('submission-evidence-candidate:PR01');
  });

  it('shows the drafter a bounded extract, not the raw dokumentstatus XML, and verifies quotes against it (hemsida-zmky)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'process-submission-run-'));
    tmpDirs.push(dir);
    writeTerm(dir);
    writeBasePromise(dir, 'val2026-c-test', { type: 'legislative' });
    const sentence = 'Regeringen föreslår åtgärder för att genomföra testlöftet fullt ut.';
    const filler = '<p>Ytterligare text om bakgrunden till förslaget.</p>'.repeat(2000);
    const html = `<p>${sentence.replace('åtgärder', '<span>åtg</span>ärder')}</p>${filler}`;
    const xml = `<dokumentstatus><dokument><html>${html.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</html></dokument></dokumentstatus>`;
    const fixtures: FakeSourceFixtures = {
      riksdagDocuments: {
        PR01: {
          doktyp: 'prop',
          rm: '2026/27',
          beteckning: '45',
          titel: 'Proposition om testlöftet',
          datum: '2026-10-01',
          dokument_url_html: 'https://data.riksdagen.se/dokument/PR01',
          text: xml,
        },
      },
    };
    let shown = '';
    const run = (quote: string) =>
      processSubmission(
        { issueNumber: 15, issueBody: EVIDENCE_BODY('val2026-c-test', 'PR01') },
        fakeFixtureDeps(dir, fixtures, {
          evidenceDrafterJudge: {
            kind: 'fake',
            relabel: async ({ input }) => {
              shown = input.candidates[0]!.documentText;
              return {
                documents: [
                  {
                    dok_id: 'PR01',
                    label: 'match',
                    stage: 'preparatory',
                    confidence: 'high',
                    quote,
                    note_en: 'note',
                    reason_en: 'reason',
                    figures: [],
                  },
                ],
                tokens: 0,
              };
            },
          },
        }),
      );

    const rejected = await run('&lt;p&gt;Ytterligare text om bakgrunden till förslaget.&lt;/p&gt;');
    expect(rejected.action).toBe('reject');
    expect(shown).not.toMatch(/&lt;|<span|<dokument/);
    // writeDocsAndLinkConfig's budget: 2000 tokens at 3 characters each.
    expect(shown.length).toBeLessThanOrEqual(6000);

    const accepted = await run(sentence);
    expect(accepted.action).toBe('open_pr');
    expect(accepted.quotes).toEqual([sentence]);
  });

  it('ranks passages by the note without showing it, shows them to the reviewer, and accepts no quote of the header (hemsida-fngu.22, hemsida-fngu.21)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'process-submission-run-'));
    tmpDirs.push(dir);
    writeTerm(dir);
    writeBasePromise(dir, 'val2026-c-test', { type: 'legislative' });
    const deep =
      'Ersättningen för fjällnära skog ska betalas ut inom ett år till alla berörda markägare.';
    const filler = '<p>Ytterligare text om bakgrunden till förslaget i största allmänhet.</p>';
    const title = 'Proposition om testlöftet och en hel del annat som hör därtill';
    const fixtures: FakeSourceFixtures = {
      riksdagDocuments: {
        PR01: {
          doktyp: 'prop',
          rm: '2026/27',
          beteckning: '45',
          titel: title,
          datum: '2026-10-01',
          dokument_url_html: 'https://data.riksdagen.se/dokument/PR01',
          text: `<html>${filler.repeat(500)}<p>${deep}</p></html>`,
        },
      },
    };
    const drafterSaw: string[] = [];
    let reviewerSaw = '';
    const run = (quote: string) => {
      const fileJudge = createFakeFileJudge();
      return processSubmission(
        {
          issueNumber: 16,
          issueBody: EVIDENCE_BODY('val2026-c-test', 'PR01').replace(
            /_No response_$/,
            'fjällnära HEMLIGT',
          ),
        },
        fakeFixtureDeps(dir, fixtures, {
          evidenceDrafterJudge: {
            kind: 'fake',
            relabel: async ({ instructions, userMessage }) => {
              drafterSaw.push(instructions, userMessage!);
              return {
                documents: [
                  {
                    dok_id: 'PR01',
                    label: 'match',
                    stage: 'preparatory',
                    confidence: 'high',
                    quote,
                    reason_en: 'reason',
                  },
                ],
                tokens: 0,
              };
            },
          },
          fileReviewerJudge: {
            ...fileJudge,
            judge: async (input) => {
              reviewerSaw = renderReviewContext(input.context);
              return fileJudge.judge(input);
            },
          },
        }),
      );
    };

    const header = await run(`Titel: ${title}`);
    expect(header.action).toBe('reject');

    const accepted = await run(deep);
    expect(accepted.action).toBe('open_pr');
    expect(drafterSaw.join()).toContain(deep);
    expect(drafterSaw.join()).not.toContain('HEMLIGT');
    expect(reviewerSaw).toContain('Further passages from the document');
    expect(reviewerSaw).not.toContain('HEMLIGT');
  });

  it('two kept documents: real spend of EACH call is recorded on the shared budget', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'process-submission-run-'));
    tmpDirs.push(dir);
    writeTerm(dir);
    writeBasePromise(dir, 'val2026-c-test', { type: 'legislative' });
    const fixtures: FakeSourceFixtures = {
      riksdagDocuments: {
        PR01: {
          doktyp: 'prop',
          rm: '2026/27',
          beteckning: '45',
          titel: 'Proposition 1 om testlöftet',
          datum: '2026-10-01',
          dokument_url_html: 'https://data.riksdagen.se/dokument/PR01',
          text: 'Regeringen föreslår åtgärder för att genomföra den första delen av testlöftet.',
        },
        PR02: {
          doktyp: 'prop',
          rm: '2026/27',
          beteckning: '46',
          titel: 'Proposition 2 om testlöftet',
          datum: '2026-10-05',
          dokument_url_html: 'https://data.riksdagen.se/dokument/PR02',
          text: 'Regeringen föreslår ytterligare åtgärder för att genomföra resten av testlöftet.',
        },
      },
    };
    const budget = createBudget(10);
    const deps = fakeFixtureDeps(dir, fixtures, { budget });
    const outcome = await processSubmission(
      { issueNumber: 13, issueBody: EVIDENCE_BODY_MULTI('val2026-c-test', ['PR01', 'PR02']) },
      deps,
    );
    const entries = budget.summary().entries;
    // Each document's own drafting (relabel) call is still billed separately...
    const relabelEntries = entries.filter((e) => e.step === 'submission-evidence-relabel');
    expect(relabelEntries.length).toBe(2);
    for (const e of relabelEntries) expect(e.cost_usd).toBeGreaterThan(0);
    // ...but both kept documents are folded into ONE batched candidate call (hemsida-gsk1), billed
    // as a single ledger entry covering both dok_ids.
    const batchCandidate = entries.find(
      (e) => e.step === 'submission-evidence-candidate:PR01,PR02',
    );
    expect(batchCandidate).toBeDefined();
    expect(batchCandidate!.cost_usd).toBeGreaterThan(0);
    // The ledger's own total is exactly the sum of every entry it recorded (not just the last
    // call's cost overwriting everything before it).
    const total = entries.reduce((sum, e) => sum + e.cost_usd, 0);
    expect(budget.summary().spent_usd).toBeCloseTo(total, 10);
    expect(outcome.spend.spent_usd).toBeCloseTo(total, 10);
    expect(outcome.spend.spent_usd).toBeGreaterThan(0);
  });

  it('uses the date from document-date-overrides.json, not the register date', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'process-submission-run-'));
    tmpDirs.push(dir);
    writeTerm(dir);
    writeBasePromise(dir, 'val2026-c-test', { type: 'legislative' });
    writeFileSync(
      resolve(dir, 'tools/document-date-overrides.json'),
      JSON.stringify([{ dok_id: 'PR01', date: '2026-10-09', source: 'test' }]),
    );
    const deps = fakeFixtureDeps(
      dir,
      {
        riksdagDocuments: {
          PR01: {
            doktyp: 'prop',
            rm: '2026/27',
            beteckning: '45',
            titel: 'Proposition 1 om testlöftet',
            datum: '2026-10-01',
            dokument_url_html: 'https://data.riksdagen.se/dokument/PR01',
            text: 'Regeringen föreslår åtgärder för att genomföra den första delen av testlöftet.',
          },
        },
      },
      { budget: createBudget(10) },
    );
    const outcome = await processSubmission(
      { issueNumber: 14, issueBody: EVIDENCE_BODY('val2026-c-test', 'PR01') },
      deps,
    );
    expect(outcome.action).toBe('open_pr');
    const written = JSON.parse(
      readFileSync(resolve(dir, 'src/data/2026-2030/promises/val2026-c-test.json'), 'utf8'),
    );
    expect(written.evidence.map((e: { date: string }) => e.date)).toEqual(['2026-10-09']);
  });

  it('exceeding the cap partway through drafting the second document yields budget_exceeded, not an overspend', async () => {
    const fixtures: FakeSourceFixtures = {
      riksdagDocuments: {
        PR01: {
          doktyp: 'prop',
          rm: '2026/27',
          beteckning: '45',
          titel: 'Proposition 1 om testlöftet',
          datum: '2026-10-01',
          dokument_url_html: 'https://data.riksdagen.se/dokument/PR01',
          text: 'Regeringen föreslår åtgärder för att genomföra den första delen av testlöftet.',
        },
        PR02: {
          doktyp: 'prop',
          rm: '2026/27',
          beteckning: '46',
          titel: 'Proposition 2 om testlöftet',
          datum: '2026-10-05',
          dokument_url_html: 'https://data.riksdagen.se/dokument/PR02',
          text: 'Regeringen föreslår ytterligare åtgärder för att genomföra resten av testlöftet.',
        },
      },
    };
    const body = EVIDENCE_BODY_MULTI('val2026-c-test', ['PR01', 'PR02']);

    // Two separate scratch repos with IDENTICAL starting state: a calibration run (abundant
    // budget) must never contaminate the capped run's own starting promise file (an `open_pr`
    // write on the calibration run would otherwise make the capped run see the documents as
    // "already present").
    function freshDir(): string {
      const d = mkdtempSync(join(tmpdir(), 'process-submission-run-'));
      tmpDirs.push(d);
      writeTerm(d);
      writeBasePromise(d, 'val2026-c-test', { type: 'legislative' });
      return d;
    }

    // Calibration run with an abundant budget: drafting (`draftSubmissionEvidenceLabel`) is still
    // independent per document (hemsida-gsk1's batching only changes the FOLDING step, after every
    // document is already drafted), so find exactly how much document 1's own drafting call cost
    // by cutting the ledger off right after the FIRST `submission-evidence-relabel` entry.
    const abundantBudget = createBudget(10);
    await processSubmission(
      { issueNumber: 14, issueBody: body },
      fakeFixtureDeps(freshDir(), fixtures, { budget: abundantBudget }),
    );
    const entries = abundantBudget.summary().entries;
    const p1Index = entries.findIndex((e) => e.step === 'submission-evidence-relabel');
    expect(p1Index).toBeGreaterThanOrEqual(0);
    const doc1Total = entries.slice(0, p1Index + 1).reduce((sum, e) => sum + e.cost_usd, 0);
    expect(doc1Total).toBeGreaterThan(0);

    // A fresh run, same fixtures, same starting promise, with JUST enough budget for document 1's
    // own real drafting spend plus a sliver too little for document 2's very next drafting call
    // (`draftSubmissionEvidenceLabel`'s own pre-send estimate check refuses that call outright, so
    // this never even reaches the batched folding step).
    const cappedBudget = createBudget(doc1Total + 0.000001);
    const outcome = await processSubmission(
      { issueNumber: 15, issueBody: body },
      fakeFixtureDeps(freshDir(), fixtures, { budget: cappedBudget }),
    );
    expect(outcome.action).toBe('budget_exceeded');
    // Document 1's real spend WAS recorded before the abort — this is not a generic "never spent
    // anything" abort.
    expect(cappedBudget.summary().spent_usd).toBeGreaterThan(0);
    expect(cappedBudget.summary().spent_usd).toBeCloseTo(doc1Total, 6);
    // And the ledger never recorded more than its own cap allowed (no silent overspend).
    expect(cappedBudget.summary().spent_usd).toBeLessThanOrEqual(cappedBudget.summary().cap_usd);
  });

  it(
    'two kept documents that a sequential chain would mishandle (one leaving planning evidence ' +
      'that would trip the "curated by someone" guard against the other) are BOTH kept once ' +
      'judged together in one batched call (hemsida-gsk1, fixes code review #367 finding #2)',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'process-submission-run-'));
      tmpDirs.push(dir);
      writeTerm(dir);
      // `type: 'outcome'` promises never gain `assessedBy: 'ai'` from planning evidence alone
      // (`../apply-links.ts`'s `hasPlanning` is always false for them), so once ANY document is
      // kept the promise reads as "unassessed with hand-curated planning evidence" — exactly the
      // case `../apply-links.ts`'s "curated by someone" guard exists for. A sequential chain of
      // single-pair calls (the pre-fix design) would commit document 1 first and then see that
      // guard trip against document 2; the batched call (hemsida-gsk1) judges both together
      // against the ORIGINAL base instead, so the guard never sees document 1's own evidence when
      // it evaluates document 2.
      writeBasePromise(dir, 'val2026-c-outcome', { type: 'outcome' });
      const fixtures: FakeSourceFixtures = {
        riksdagDocuments: {
          PR01: {
            doktyp: 'prop',
            rm: '2026/27',
            beteckning: '45',
            titel: 'Proposition 1 om testlöftet',
            datum: '2026-10-01',
            dokument_url_html: 'https://data.riksdagen.se/dokument/PR01',
            text: 'Regeringen föreslår åtgärder för att genomföra den första delen av testlöftet.',
          },
          PR02: {
            doktyp: 'prop',
            rm: '2026/27',
            beteckning: '46',
            titel: 'Proposition 2 om testlöftet',
            datum: '2026-10-05',
            dokument_url_html: 'https://data.riksdagen.se/dokument/PR02',
            text: 'Regeringen föreslår ytterligare åtgärder för att genomföra resten av testlöftet.',
          },
        },
      };
      const deps = fakeFixtureDeps(dir, fixtures, { budget: createBudget(10) });
      const outcome = await processSubmission(
        { issueNumber: 15, issueBody: EVIDENCE_BODY_MULTI('val2026-c-outcome', ['PR01', 'PR02']) },
        deps,
      );
      expect(outcome.action).toBe('open_pr');
      const written = JSON.parse(readFileSync(resolve(dir, outcome.files[0]!), 'utf8'));
      const dokIds = (written.evidence as Array<{ dok_id?: string }>)
        .map((e) => e.dok_id)
        .filter((id): id is string => !!id);
      // Both documents are kept now — the exact silent-drop scenario the bead describes no longer
      // drops the second document.
      expect(dokIds).toContain('PR01');
      expect(dokIds).toContain('PR02');
      // No "no_change"/dropped reason reported for either document.
      expect(outcome.reasons.join(' ')).not.toMatch(/lades inte till som belägg/);
    },
  );

  // ---------------------------------------------------------------------------
  // `--revise` and other acceptance-criteria gaps.
  // ---------------------------------------------------------------------------

  it('new-promise acceptance: the written file parses through the real promiseSchema', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'process-submission-run-'));
    tmpDirs.push(dir);
    writeTerm(dir);
    writeManifestoSource(dir);
    const quote = 'Vi vill genomföra en kraftfull satsning på testpolitiken under mandatperioden.';
    const deps = fakeFixtureDeps(
      dir,
      { sourcePages: { 'valmanifest-2026-c': [quote] } },
      { budget: createBudget(2) },
    );
    const outcome = await processSubmission(
      { issueNumber: 16, issueBody: PROMISE_BODY(quote) },
      deps,
    );
    expect(outcome.action).toBe('open_pr');
    expect(outcome.files).toHaveLength(1);
    const written = JSON.parse(readFileSync(resolve(dir, outcome.files[0]!), 'utf8'));
    expect(() => promiseSchema.parse(written)).not.toThrow();
  });
});
