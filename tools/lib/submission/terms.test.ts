/**
 * Every term with promise data must accept an evidence submission end to end (hemsida-fngu.20:
 * the 2018-2022 link config was missing, so every submission on such a promise crashed). Runs the
 * real orchestrator offline against the repo's own per-term files; a term added without what the
 * pipeline needs fails here.
 */
import {
  cpSync,
  existsSync,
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
import { createReviewMemoryCache } from '../data-review/cache.ts';
import { createFakeFileJudge } from '../data-review/judge.ts';
import { createFakeRelabelJudge } from '../data-review/retry-judge.ts';
import { createTextFetcher } from '../riksdag-text.ts';
import { createBudget } from '../run-budget.ts';
import { promiseSchema } from '../schema.ts';
import { createFakeReasoningJudge } from '../write-reasoning.ts';
import { createFakePromiseDraftJudge } from './promise-draft.ts';
import { createFakePromiseReviewJudge } from './promise-review.ts';
import { processSubmission } from './run.ts';
import { createFakeSourceDeps } from './sources.ts';

const repoRoot = resolve(import.meta.dirname, '../../..');

const terms = readdirSync(resolve(repoRoot, 'src/data'))
  .filter((name) => /^\d{4}-\d{4}$/.test(name))
  .filter((name) => existsSync(resolve(repoRoot, 'src/data', name, 'promises')));

/** The first inquiry promise of the term, reset to a state any directive can move. */
function sampleInquiry(term: string): Record<string, unknown> & { id: string } {
  const dir = resolve(repoRoot, 'src/data', term, 'promises');
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()) {
    const record = JSON.parse(readFileSync(resolve(dir, file), 'utf8'));
    if (record.type !== 'inquiry') continue;
    return {
      ...record,
      verdict: { value: 'unassessed', reasoning: '', date: record.verdict.date, history: [] },
      evidence: [],
    };
  }
  throw new Error(`no inquiry promise in ${term}`);
}

describe('evidence submissions work on every term with data', () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it.each(terms)('%s', async (term) => {
    const promise = sampleInquiry(term);
    const startYear = Number(term.slice(0, 4));
    const dokId = 'HB01TEST1';
    dir = mkdtempSync(join(tmpdir(), 'submission-terms-'));
    cpSync(resolve(repoRoot, 'docs/data-model.md'), resolve(dir, 'docs/data-model.md'));
    cpSync(resolve(repoRoot, 'tools/link-configs'), resolve(dir, 'tools/link-configs'), {
      recursive: true,
    });
    mkdirSync(resolve(dir, 'src/data', term, 'promises'), { recursive: true });
    cpSync(
      resolve(repoRoot, 'src/data', term, 'term.json'),
      resolve(dir, 'src/data', term, 'term.json'),
    );
    const path = resolve(dir, 'src/data', term, 'promises', `${promise.id}.json`);
    writeFileSync(path, JSON.stringify(promise));

    const sourceDeps = createFakeSourceDeps(
      dir,
      {
        riksdagDocuments: {
          [dokId]: {
            doktyp: 'dir',
            rm: String(startYear),
            beteckning: '1',
            titel: 'Ett kommittédirektiv',
            // The status API's own format, with a time of day.
            datum: `${startYear}-11-01 00:00:00`,
            dokument_url_html: `https://data.riksdagen.se/dokument/${dokId}.html`,
            text: 'En särskild utredare ska utreda den fråga som löftet gäller och lämna förslag.',
          },
        },
      },
      { cacheDir: resolve(dir, 'tools/out/fake-submission') },
    );

    const outcome = await processSubmission(
      {
        issueNumber: 1,
        issueBody: [
          '### Typ av inskick',
          'Nytt belägg för ett befintligt löfte',
          '### Löfte (länk till löftessidan eller löftets id)',
          promise.id,
          '### Källor (en URL eller ett dok_id per rad, högst 5)',
          dokId,
        ].join('\n\n'),
      },
      {
        root: dir,
        today: `${startYear + 1}-06-01`,
        sourceDeps,
        fetchText: createTextFetcher({
          cacheDir: sourceDeps.riksdagTextCacheDir,
          fetch: sourceDeps.fetch,
          minIntervalMs: 0,
        }),
        reviewCache: createReviewMemoryCache(),
        budget: createBudget(2),
        judgeKind: 'fake',
        draftModel: 'claude-sonnet-5-5',
        reviewerModel: 'claude-opus-5-5',
        evidenceDrafterJudge: createFakeRelabelJudge(),
        fileReviewerJudge: createFakeFileJudge(),
        promiseDrafterJudge: createFakePromiseDraftJudge(),
        promiseReviewerJudge: createFakePromiseReviewJudge(),
        reasoningJudge: createFakeReasoningJudge(),
      },
    );

    expect(outcome.reasons).toEqual([]);
    expect(outcome.action).toBe('open_pr');
    const written = promiseSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
    expect(written.evidence.map((e) => ('dok_id' in e ? e.date : ''))).toEqual([
      `${startYear}-11-01`,
    ]);
  });
});
