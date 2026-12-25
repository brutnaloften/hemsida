import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  classifySourceLine,
  MAX_QUOTE_LENGTH,
  MAX_WEB_NOTES_LENGTH,
} from '../../tools/lib/submission/issue.ts';
import { OUTCOME_REASONS } from '../../tools/lib/submission/outcome-marker.ts';
import { MAX_SOURCE_REFS } from '../../tools/lib/submission/types.ts';
import { MIN_QUOTE_LENGTH as PIPELINE_MIN_QUOTE } from '../../tools/lib/quote-length.ts';

// The Worker's modules are read as text: importing them would type-check them against the site's
// DOM lib instead of the Workers runtime types.
const workerSource = (file: string) =>
  readFileSync(new URL(`../../worker/src/${file}`, import.meta.url), 'utf8');
const WORKER_STATES = [
  .../export const PUBLIC_STATES = \[([^\]]+)\]/
    .exec(workerSource('status.ts'))![1]!
    .matchAll(/'([a-z_]+)'/g),
].map((m) => m[1]);
const REPLY_TOKEN_RE = new RegExp(
  /export const REPLY_TOKEN_RE = \/(.+)\/;/.exec(workerSource('crypto.ts'))![1]!,
);
import {
  createSubmissionApi,
  documentId,
  documentProblem,
  ERROR_CODES,
  errorText,
  GENERIC_ERROR,
  issueLink,
  MAX_DOCUMENTS,
  MAX_NOTES_LENGTH,
  MAX_QUOTE_LENGTH as SITE_MAX_QUOTE,
  MIN_QUOTE_LENGTH,
  parseInskickLocation,
  parseSaved,
  PUBLIC_STATES,
  quoteLength,
  REASON_TEXT,
  replyLink,
  STATE_LABELS,
  STATE_TEXT,
  statusLink,
  statusSentences,
  withoutSaved,
  withSaved,
} from './web-submission';

const TOKEN = 'a'.repeat(40) + '_-9';

describe('rules duplicated from the pipeline and the Worker', () => {
  it('uses the same limits', () => {
    expect(MAX_DOCUMENTS).toBe(MAX_SOURCE_REFS);
    expect(MAX_NOTES_LENGTH).toBe(MAX_WEB_NOTES_LENGTH);
    expect(SITE_MAX_QUOTE).toBe(MAX_QUOTE_LENGTH);
    expect(MIN_QUOTE_LENGTH).toBe(PIPELINE_MIN_QUOTE);
  });

  it('recognises document lines exactly like classifySourceLine', () => {
    const lines = [
      'HB03167',
      '  HB03167  ',
      'hb03167',
      '2023',
      'ABCDEFG',
      'H',
      'HB031670000000',
      'https://data.riksdagen.se/dokument/HB03167.html',
      'https://data.riksdagen.se/dokumentstatus/HB03167.json',
      'https://data.riksdagen.se/dokument/../x.html',
      'https://www.riksdagen.se/sv/dokument-och-lagar/dokument/proposition/en-titel_HB03167',
      'https://riksdagen.se/sv/dokument-och-lagar/dokument/proposition/en-titel_HB03167/',
      'https://www.riksdagen.se/sv/dokument-och-lagar/dokument/proposition/en-titel',
      'https://www.riksdagen.se/sv/ledamoter-och-partier/',
      'https://evil.example/dokument-och-lagar/dokument/proposition/x_HB03167',
      'https://www.regeringen.se/rattsliga-dokument/proposition/2023/01/prop.-202223100/',
      'inte en länk',
      '',
    ];
    for (const line of lines) {
      const ref = classifySourceLine(line);
      const expected = ref.kind === 'riksdag' ? ref.dokId : null;
      expect(documentId(line), line).toBe(expected);
    }
  });

  it('has a sentence for every outcome reason and every public state', () => {
    expect(Object.keys(REASON_TEXT).sort()).toEqual([...OUTCOME_REASONS].sort());
    expect(WORKER_STATES.length).toBeGreaterThan(5);
    expect([...PUBLIC_STATES].sort()).toEqual([...WORKER_STATES].sort());
    expect(Object.keys(STATE_LABELS).sort()).toEqual([...PUBLIC_STATES].sort());
    expect(Object.keys(STATE_TEXT).sort()).toEqual([...PUBLIC_STATES].sort());
  });

  it('knows every error code the Worker can send', () => {
    const app = workerSource('app.ts');
    const union = /type ErrorCode =([^;]+);/.exec(app)?.[1] ?? '';
    const codes = [...union.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(codes.length).toBeGreaterThan(10);
    for (const code of [...codes, 'internal']) expect(ERROR_CODES).toContain(code);
  });

  it('uses the Worker token shape for reply links', () => {
    expect(REPLY_TOKEN_RE.test(TOKEN)).toBe(true);
  });
});

describe('documentProblem', () => {
  it('explains each kind of bad line and accepts good ones', () => {
    expect(documentProblem('HB03167')).toBeNull();
    expect(documentProblem('   ')).toBeNull();
    expect(documentProblem('https://www.dn.se/nyheter/')).toMatch(/går inte till riksdagen\.se/);
    expect(documentProblem('https://www.riksdagen.se/sv/')).toMatch(/går inte till ett dokument/);
    expect(documentProblem('någon text')).toMatch(/varken en länk eller ett dokument-id/);
  });
});

describe('quoteLength', () => {
  it('counts whitespace runs once, like the pipeline', () => {
    expect(quoteLength('  a \n\n b  ')).toBe(3);
  });
});

describe('statusSentences and errorText', () => {
  it('adds the reason only where it explains the state', () => {
    expect(statusSentences('rejected', 'promise_not_found')).toEqual([
      STATE_TEXT.rejected,
      `Skäl: ${REASON_TEXT.promise_not_found}`,
    ]);
    expect(statusSentences('proposal', 'pr_opened')).toEqual([STATE_TEXT.proposal]);
    expect(statusSentences('rejected', 'something_new')).toEqual([STATE_TEXT.rejected]);
    expect(statusSentences('weird', null)).toHaveLength(1);
  });

  it('falls back to a generic sentence for unknown codes', () => {
    expect(errorText('daily_limit')).toMatch(/i morgon/);
    expect(errorText('network')).toBe(GENERIC_ERROR);
    expect(errorText('__proto__')).toBe(GENERIC_ERROR);
  });
});

describe('reply link', () => {
  it('keeps the token in the fragment only', () => {
    const link = replyLink('https://brutnaloften.se/', 412, TOKEN);
    expect(link).toBe(`https://brutnaloften.se/inskick/#412.${TOKEN}`);
    const url = new URL(link);
    expect(url.pathname + url.search).not.toContain(TOKEN);
    expect(statusLink('https://brutnaloften.se', 412)).toBe(
      'https://brutnaloften.se/inskick/?nr=412',
    );
  });

  it('only links issues of this repository', () => {
    const repo = 'https://github.com/o/r';
    expect(issueLink({ number: 4, issueUrl: `${repo}/issues/4` }, repo)).toBe(`${repo}/issues/4`);
    for (const bad of [
      'javascript:alert(1)',
      'https://evil.example/issues/4',
      `${repo}/issues/4/../../x`,
      `${repo}/issues/`,
    ]) {
      expect(issueLink({ number: 4, issueUrl: bad }, repo)).toBe(`${repo}/issues/4`);
    }
  });

  it('parses what /inskick/ was opened for', () => {
    expect(parseInskickLocation(`#412.${TOKEN}`, '')).toEqual({
      kind: 'reply',
      number: 412,
      token: TOKEN,
    });
    expect(parseInskickLocation('#412.short', '?nr=7')).toEqual({ kind: 'status', number: 7 });
    expect(parseInskickLocation('', '?nr=0')).toEqual({ kind: 'list' });
    expect(parseInskickLocation('', '?nr=12abc')).toEqual({ kind: 'list' });
    expect(parseInskickLocation('', '')).toEqual({ kind: 'list' });
  });
});

describe('saved submissions', () => {
  it('drops malformed entries', () => {
    expect(parseSaved(null)).toEqual([]);
    expect(parseSaved('not json')).toEqual([]);
    expect(parseSaved('{"a":1}')).toEqual([]);
    expect(
      parseSaved(
        JSON.stringify([
          { number: 3, token: TOKEN, sent: '2026-12-25T10:00' },
          { number: -1 },
          { number: 4, token: 'bad' },
          'x',
        ]),
      ),
    ).toEqual([
      { number: 3, token: TOKEN, sent: '2026-12-25' },
      { number: 4, token: null, sent: '' },
    ]);
  });

  it('puts the newest first and keeps a known token', () => {
    let list = withSaved([], { number: 1, token: TOKEN, sent: '2026-12-24' });
    list = withSaved(list, { number: 2, token: null, sent: '2026-12-25' });
    list = withSaved(list, { number: 1, token: null, sent: '2026-12-24' });
    expect(list.map((s) => s.number)).toEqual([1, 2]);
    expect(list[0]!.token).toBe(TOKEN);
    expect(withoutSaved(list, 1).map((s) => s.number)).toEqual([2]);
  });
});

describe('createSubmissionApi', () => {
  function fake(status: number, body: unknown) {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(body), { status });
    }) as unknown as typeof fetch;
    return { calls, fetchFn };
  }

  it('posts JSON without credentials or referrer and returns the data', async () => {
    const { calls, fetchFn } = fake(201, { number: 5, issueUrl: 'u', token: TOKEN });
    const api = createSubmissionApi('https://inskick.example/', fetchFn);
    const r = await api.submit({ type: 'evidence', promiseId: 'p', documents: ['HB03167'] }, 'tt');
    expect(r).toEqual({ ok: true, data: { number: 5, issueUrl: 'u', token: TOKEN } });
    expect(calls[0]!.url).toBe('https://inskick.example/submit');
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.init.credentials).toBe('omit');
    expect(calls[0]!.init.referrerPolicy).toBe('no-referrer');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      type: 'evidence',
      promiseId: 'p',
      documents: ['HB03167'],
      turnstileToken: 'tt',
    });
  });

  it('sends the token only in a POST body', async () => {
    const { calls, fetchFn } = fake(200, {});
    const api = createSubmissionApi('https://inskick.example', fetchFn);
    await api.submission(TOKEN);
    await api.withdraw(TOKEN);
    await api.reply(TOKEN, ['HB03167'], undefined, 'tt');
    await api.retry(TOKEN, 'tt');
    for (const c of calls) {
      expect(c.url).not.toContain(TOKEN);
      expect(c.init.method).toBe('POST');
      expect(c.init.body as string).toContain(TOKEN);
    }
  });

  it('returns the error code and problems', async () => {
    const { fetchFn } = fake(422, { error: 'invalid', problems: ['Citatet är för kort.', 3] });
    const r = await createSubmissionApi('https://x', fetchFn).status(1);
    expect(r).toEqual({ ok: false, error: 'invalid', problems: ['Citatet är för kort.'] });
  });

  it('treats a network failure and a non-JSON answer as errors', async () => {
    const down = (async () => {
      throw new TypeError('offline');
    }) as unknown as typeof fetch;
    expect(await createSubmissionApi('https://x', down).status(1)).toEqual({
      ok: false,
      error: 'network',
      problems: [],
    });
    expect(await createSubmissionApi('https://x', down).health()).toBe(false);
    const html = (async () => new Response('<html>', { status: 502 })) as unknown as typeof fetch;
    expect(await createSubmissionApi('https://x', html).status(1)).toMatchObject({
      error: 'internal',
    });
  });

  it('reports health only when the Worker says open', async () => {
    expect(await createSubmissionApi('https://x', fake(200, { open: true }).fetchFn).health()).toBe(
      true,
    );
    expect(
      await createSubmissionApi('https://x', fake(200, { open: false }).fetchFn).health(),
    ).toBe(false);
  });
});
