import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseSubmissionIssue } from '../../tools/lib/submission/issue.ts';
import { isWebSubmissionIssue } from '../../tools/lib/submission/web-author.ts';
import { isWithdrawn } from '../../tools/lib/submission/withdrawal.ts';
import { RETRY_AFTER_MS, WITHDRAWN_BODY } from './app.ts';
import {
  BOT,
  evidence,
  get,
  harness,
  ORIGIN,
  post,
  promise,
  turnstileToken,
  WORKER,
  type Harness,
} from './test-helpers.ts';

const REJECTED = '<!-- submission-outcome v1 state=rejected reason=evidence_not_supported -->';
const DEFERRED = '<!-- submission-outcome v1 state=deferred reason=daily_budget -->';
const PROPOSAL = '<!-- submission-outcome v1 state=proposal reason=pr_opened -->';
const ESCALATED = '<!-- submission-outcome v1 state=needs_human reason=review_escalated -->';

async function body(res: Response): Promise<any> {
  return res.json();
}

async function submitEvidence(h: Harness, extra: Record<string, unknown> = {}) {
  const res = await h.app(post('/submit', evidence(extra)));
  expect(res.status).toBe(201);
  return (await body(res)) as { number: number; token: string; issueUrl: string };
}

describe('configuration and transport', () => {
  it('reports health without needing any secret', async () => {
    const h = harness({ configured: false, open: false });
    const res = await h.app(get('/health'));
    expect(res.status).toBe(200);
    expect(await body(res)).toEqual({ open: false });
  });

  it('answers 503 everywhere else while unconfigured', async () => {
    const h = harness({ configured: false, open: false });
    expect((await h.app(post('/submit', evidence()))).status).toBe(503);
    expect((await h.app(get('/status/1'))).status).toBe(503);
    expect(h.github.calls).toEqual([]);
  });

  it('kill switch refuses new submissions but not status', async () => {
    const h = harness({ open: false });
    const res = await h.app(post('/submit', evidence()));
    expect(res.status).toBe(503);
    expect(await body(res)).toEqual({ error: 'closed' });
    expect((await h.app(get('/status/1'))).status).toBe(404);
  });

  it('refuses POSTs without the site origin', async () => {
    const h = harness();
    expect((await h.app(post('/submit', evidence(), { origin: null }))).status).toBe(403);
    expect(
      (await h.app(post('/submit', evidence(), { origin: 'https://evil.example' }))).status,
    ).toBe(403);
    expect(h.turnstile.calls).toEqual([]);
  });

  it('answers the CORS preflight only for the site origin', async () => {
    const h = harness();
    const ok = await h.app(
      new Request(`${WORKER}/submit`, { method: 'OPTIONS', headers: { Origin: ORIGIN } }),
    );
    expect(ok.status).toBe(204);
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    const bad = await h.app(
      new Request(`${WORKER}/submit`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.example' },
      }),
    );
    expect(bad.status).toBe(403);
    expect(bad.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('requires JSON, caps the body size and rejects malformed or unknown fields', async () => {
    const h = harness();
    const form = new Request(`${WORKER}/submit`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'a=b',
    });
    expect((await h.app(form)).status).toBe(415);
    expect((await h.app(post('/submit', 'x'.repeat(40_000)))).status).toBe(413);
    expect((await h.app(post('/submit', '{not json'))).status).toBe(400);
    expect((await h.app(post('/submit', evidence({ extra: 1 })))).status).toBe(400);
    expect((await h.app(post('/submit', { ...evidence(), documents: [] }))).status).toBe(400);
  });

  it('has no unknown routes or wrong methods', async () => {
    const h = harness();
    expect((await h.app(get('/'))).status).toBe(404);
    expect((await h.app(get('/submit'))).status).toBe(405);
    expect((await h.app(get('/status/0'))).status).toBe(404);
    expect((await h.app(get('/status/abc'))).status).toBe(404);
  });
});

describe('POST /submit', () => {
  it('files an evidence submission the pipeline parses back exactly', async () => {
    const h = harness();
    const res = await submitEvidence(h, {
      documents: ['https://data.riksdagen.se/dokument/HB03167.html', 'HB03167', 'HD01FöU1'],
      notes: 'Se #12 och @någon',
    });
    expect(res.number).toBe(401);
    const issue = h.github.issues.get(401)!;
    expect(issue.title).toBe('Inskick: nytt belägg för tido-test-lofte');
    expect(isWebSubmissionIssue(issue, BOT)).toBe(true);
    const parsed = parseSubmissionIssue(issue.body!);
    expect(parsed.ok && parsed.submission).toEqual({
      type: 'evidence',
      promiseId: 'tido-test-lofte',
      refs: [
        { kind: 'riksdag', dokId: 'HB03167' },
        { kind: 'riksdag', dokId: 'HD01FöU1' },
      ],
      notes: 'Se ＃12 och ＠någon',
    });
    expect(h.turnstile.calls).toEqual([{ token: expect.any(String), ip: '203.0.113.7' }]);
  });

  it('files a new-promise submission with the chosen source', async () => {
    const h = harness();
    const res = await h.app(post('/submit', promise()));
    expect(res.status).toBe(201);
    const parsed = parseSubmissionIssue(h.github.issues.get(401)!.body!);
    expect(parsed.ok && parsed.submission).toMatchObject({
      type: 'promise',
      party: 'M',
      refs: [{ kind: 'url', url: 'tidoavtalet' }],
    });
    expect(h.github.issues.get(401)!.title).toBe('Inskick: nytt löfte från Moderaterna');
  });

  it('refuses avoidable rejections before Turnstile and GitHub', async () => {
    const h = harness();
    for (const bad of [
      evidence({ promiseId: 'finns-inte' }),
      evidence({ documents: ['https://example.com/nyhet'] }),
      promise({ sourceId: 'okand-kalla' }),
      promise({ quote: 'för kort' }),
      evidence({ notes: 'x'.repeat(501) }),
      evidence({ notes: 'dold\u202Etext' }),
    ]) {
      const res = await h.app(post('/submit', bad));
      expect(res.status).toBe(422);
      const json = await body(res);
      expect(json.error).toBe('invalid');
      expect(json.problems.length).toBeGreaterThan(0);
    }
    expect(h.turnstile.calls).toEqual([]);
    expect(h.github.calls).toEqual([]);
  });

  it('refuses a failed Turnstile check without filing', async () => {
    const h = harness();
    h.turnstile.accept = false;
    const res = await h.app(post('/submit', evidence()));
    expect(res.status).toBe(403);
    expect(await body(res)).toEqual({ error: 'turnstile' });
    expect(h.github.calls).toEqual([]);
  });

  it('refuses a replayed Turnstile token even if siteverify accepts it', async () => {
    const h = harness();
    const req = evidence();
    expect((await h.app(post('/submit', req))).status).toBe(201);
    const again = await h.app(post('/submit', { ...req, documents: ['HD01FöU1'] }));
    expect(again.status).toBe(403);
    expect(await body(again)).toEqual({ error: 'turnstile_reused' });
  });

  it('enforces the per-minute, per-day and global limits', async () => {
    const h = harness();
    const docs = ['HB0001', 'HB0002', 'HB0003', 'HB0004', 'HB0005', 'HB0006', 'HB0007'];
    for (let i = 0; i < 3; i++) await submitEvidence(h, { documents: [docs[i]] });
    const burst = await h.app(post('/submit', evidence({ documents: [docs[3]] })));
    expect(burst.status).toBe(429);
    expect(await body(burst)).toEqual({ error: 'rate_limited' });
    h.clock.now += 60_000;
    await submitEvidence(h, { documents: [docs[3]] });
    await submitEvidence(h, { documents: [docs[4]] });
    const day = await h.app(post('/submit', evidence({ documents: [docs[5]] })));
    expect(await body(day)).toEqual({ error: 'ip_daily_limit' });
    // Another IP is not affected by the first one's daily limit, but the global one counts all.
    const g = harness({ limits: { perIpPerMinute: 10, perIpPerDay: 10, globalPerDay: 2 } });
    await g.app(post('/submit', evidence({ documents: [docs[0]] }), { ip: '198.51.100.1' }));
    await g.app(post('/submit', evidence({ documents: [docs[1]] }), { ip: '198.51.100.2' }));
    const full = await g.app(
      post('/submit', evidence({ documents: [docs[2]] }), { ip: '198.51.100.3' }),
    );
    expect(await body(full)).toEqual({ error: 'daily_limit' });
  });

  it('counts an IPv6 client by its /64', async () => {
    const h = harness();
    const docs = ['HB0001', 'HB0002', 'HB0003', 'HB0004'];
    for (let i = 0; i < 3; i++) {
      await h.app(
        post('/submit', evidence({ documents: [docs[i]] }), { ip: `2001:db8:1:2::${i + 1}` }),
      );
    }
    const res = await h.app(
      post('/submit', evidence({ documents: [docs[3]] }), { ip: '2001:db8:1:2:ffff:1:2:3' }),
    );
    expect(await body(res)).toEqual({ error: 'rate_limited' });
    const other = await h.app(
      post('/submit', evidence({ documents: [docs[3]] }), { ip: '2001:db8:1:3::1' }),
    );
    expect(other.status).toBe(201);
  });

  it('refuses the same submission twice within ten minutes', async () => {
    const h = harness();
    await submitEvidence(h);
    const dup = await h.app(post('/submit', evidence()));
    expect(dup.status).toBe(409);
    h.clock.now += 10 * 60_000;
    expect((await h.app(post('/submit', evidence()))).status).toBe(201);
  });

  it('gives the quota back when GitHub fails', async () => {
    const h = harness({ limits: { perIpPerMinute: 1, perIpPerDay: 1, globalPerDay: 1 } });
    h.github.failCreate = true;
    expect((await h.app(post('/submit', evidence()))).status).toBe(502);
    h.github.failCreate = false;
    expect((await h.app(post('/submit', evidence()))).status).toBe(201);
  });

  it('never stores the raw IP, and keeps the reply token only as a hash', async () => {
    const h = harness();
    const { token } = await submitEvidence(h);
    const stored = JSON.stringify([...h.kv.map.entries()]);
    expect(stored).not.toContain('203.0.113.7');
    expect(stored).not.toContain(token);
  });
});

describe('GET /status/:number', () => {
  it('derives the state from pipeline markers only', async () => {
    const h = harness();
    const { number } = await submitEvidence(h);
    expect(await body(await h.app(get(`/status/${number}`)))).toMatchObject({
      number,
      state: 'received',
      reason: null,
    });
    h.cache.map.clear();
    // A marker in a comment by the App itself or by a person is text, never state.
    h.github.comments.set(number, [
      { user: { login: BOT, type: 'Bot' }, body: PROPOSAL, created_at: '2026-12-25T10:00:00Z' },
      {
        user: { login: 'someone', type: 'User' },
        body: PROPOSAL,
        created_at: '2026-12-25T10:01:00Z',
      },
    ]);
    expect((await body(await h.app(get(`/status/${number}`)))).state).toBe('received');
    h.cache.map.clear();
    h.github.pipelineSays(number, REJECTED);
    const res = await h.app(get(`/status/${number}`));
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=60');
    expect(await body(res)).toMatchObject({ state: 'rejected', reason: 'evidence_not_supported' });
  });

  it('reports published once the issue is closed as completed', async () => {
    const h = harness();
    const { number } = await submitEvidence(h);
    h.github.pipelineSays(number, PROPOSAL);
    h.github.issues.get(number)!.state = 'closed';
    h.github.issues.get(number)!.state_reason = 'completed';
    expect((await body(await h.app(get(`/status/${number}`)))).state).toBe('published');
  });

  it('answers 404 for numbers the Worker did not file without asking GitHub', async () => {
    const h = harness();
    // A real web issue the store does not know (e.g. filed before a store reset) is not served.
    await h.github.createIssue({
      title: 't',
      body: 'b',
      labels: ['user-submission', 'web-submission'],
    });
    h.github.calls.length = 0;
    for (const n of [1, 2, 401, 9999]) {
      expect((await h.app(get(`/status/${n}`))).status).toBe(404);
    }
    expect(h.github.calls).toEqual([]);
  });

  it('does not keep a cached 404 for a number the Worker then files', async () => {
    const h = harness();
    expect((await h.app(get('/status/401'))).status).toBe(404);
    await submitEvidence(h);
    expect((await h.app(get('/status/401'))).status).toBe(200);
  });

  it('refuses issues the App did not open', async () => {
    const h = harness();
    const { number } = await submitEvidence(h);
    h.github.issues.get(number)!.user = { login: 'mallory', type: 'User' };
    expect((await h.app(get(`/status/${number}`))).status).toBe(404);
    expect((await h.app(get('/status/9999'))).status).toBe(404);
  });

  it('serves repeated reads from the cache', async () => {
    const h = harness();
    const { number } = await submitEvidence(h);
    await h.app(get(`/status/${number}`));
    const before = h.github.calls.length;
    const again = await h.app(get(`/status/${number}`));
    expect(again.status).toBe(200);
    expect(again.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    expect(h.github.calls.length).toBe(before);
  });
});

describe('the reply link', () => {
  it('shows the status and the allowed actions by token', async () => {
    const h = harness();
    const { number, token } = await submitEvidence(h);
    const res = await h.app(post('/submission', { token }));
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await body(res)).toMatchObject({
      kind: 'evidence',
      issues: [number],
      status: { state: 'received' },
      actions: { reply: false, retry: false, withdraw: true },
      repliesLeft: 2,
    });
    const unknown = await h.app(post('/submission', { token: 'x'.repeat(43) }));
    expect(unknown.status).toBe(404);
    expect((await h.app(post('/submission', { token: 'short' }))).status).toBe(400);
  });

  it('replies with more documents to a rejected submission, at most twice', async () => {
    const h = harness();
    const { number, token } = await submitEvidence(h);
    // Not before the pipeline has refused it.
    const early = await h.app(
      post('/submission/reply', {
        token,
        documents: ['HD01FöU1'],
        turnstileToken: turnstileToken(),
      }),
    );
    expect(early.status).toBe(409);

    h.github.pipelineSays(number, REJECTED);
    // The same documents again would only hit the pipeline's 90-day memory.
    const same = await h.app(
      post('/submission/reply', {
        token,
        documents: ['HB03167'],
        turnstileToken: turnstileToken(),
      }),
    );
    expect(same.status).toBe(422);

    const res = await h.app(
      post('/submission/reply', {
        token,
        documents: ['HB03167', 'HD01FöU1'],
        notes: 'Betänkandet visar beslutet.',
        turnstileToken: turnstileToken(),
      }),
    );
    expect(res.status).toBe(201);
    const { number: second } = await body(res);
    const issue = h.github.issues.get(second)!;
    expect(
      issue.body!.startsWith(
        `Det här inskicket kompletterar inskick #${number} med fler dokument.\n\n### `,
      ),
    ).toBe(true);
    expect(issue.title).toBe('Inskick: nytt belägg för tido-test-lofte (komplettering)');
    const parsed = parseSubmissionIssue(issue.body!);
    expect(parsed.ok && parsed.submission).toMatchObject({
      promiseId: 'tido-test-lofte',
      refs: [
        { kind: 'riksdag', dokId: 'HB03167' },
        { kind: 'riksdag', dokId: 'HD01FöU1' },
      ],
      notes: 'Betänkandet visar beslutet.',
    });
    expect(isWebSubmissionIssue(issue, BOT)).toBe(true);
    expect(await body(await h.app(get(`/status/${number}`)))).toMatchObject({
      state: 'superseded',
      supersededBy: second,
    });

    h.github.pipelineSays(second, REJECTED);
    h.clock.now += 11 * 60_000;
    const third = await h.app(
      post('/submission/reply', { token, documents: ['HB0009'], turnstileToken: turnstileToken() }),
    );
    expect(third.status).toBe(201);
    const { number: thirdNumber } = await body(third);
    h.github.pipelineSays(thirdNumber, REJECTED);
    const view = await body(await h.app(post('/submission', { token })));
    expect(view).toMatchObject({
      issues: [number, second, thirdNumber],
      repliesLeft: 0,
      actions: { reply: false },
    });
    const fourth = await h.app(
      post('/submission/reply', { token, documents: ['HB0010'], turnstileToken: turnstileToken() }),
    );
    expect(fourth.status).toBe(409);
  });

  it('does not use up a reply when filing fails', async () => {
    const h = harness();
    const { number, token } = await submitEvidence(h);
    h.github.pipelineSays(number, REJECTED);
    h.github.failCreate = true;
    const failed = await h.app(
      post('/submission/reply', { token, documents: ['HB0009'], turnstileToken: turnstileToken() }),
    );
    expect(failed.status).toBe(502);
    expect((await body(await h.app(post('/submission', { token })))).repliesLeft).toBe(2);
  });

  it('offers no reply for a new-promise submission', async () => {
    const h = harness();
    const res = await h.app(post('/submit', promise()));
    const { number, token } = await body(res);
    h.github.pipelineSays(number, REJECTED);
    const view = await body(await h.app(post('/submission', { token })));
    expect(view.actions).toEqual({ reply: false, retry: false, withdraw: true });
  });

  it('retries a deferred submission once the budget has had time to recover (hemsida-aco0)', async () => {
    const h = harness();
    const { number, token } = await submitEvidence(h);
    h.github.pipelineSays(number, DEFERRED, new Date(h.clock.now).toISOString());
    const early = await body(await h.app(post('/submission', { token })));
    expect(early.actions.retry).toBe(false);
    expect(early.retryAt).toBe(new Date(h.clock.now + RETRY_AFTER_MS).toISOString());
    expect(
      (await h.app(post('/submission/retry', { token, turnstileToken: turnstileToken() }))).status,
    ).toBe(409);

    h.clock.now += RETRY_AFTER_MS;
    const res = await h.app(post('/submission/retry', { token, turnstileToken: turnstileToken() }));
    expect(res.status).toBe(201);
    const { number: second } = await body(res);
    const original = h.github.issues.get(number)!;
    expect(original.state).toBe('closed');
    expect(original.state_reason).toBe('not_planned');
    const again = h.github.issues.get(second)!;
    expect(again.body!.split('\n\n')[0]).toBe(
      `Det här är ett nytt försök med inskick #${number}, som fick vänta på grund av dagens budget.`,
    );
    const a = parseSubmissionIssue(original.body!);
    const b = parseSubmissionIssue(again.body!);
    expect(b).toEqual(a);
  });

  it('withdraws: erases every issue of the submission and closes it', async () => {
    const h = harness();
    const { number, token } = await submitEvidence(h, { notes: 'Mitt namn är Test' });
    h.github.pipelineSays(number, REJECTED);
    h.github.issues.get(number)!.state = 'closed';
    h.github.issues.get(number)!.state_reason = 'not_planned';
    const reply = await body(
      await h.app(
        post('/submission/reply', {
          token,
          documents: ['HB0009'],
          turnstileToken: turnstileToken(),
        }),
      ),
    );
    const res = await h.app(post('/submission/withdraw', { token }));
    expect(res.status).toBe(200);
    expect(await body(res)).toEqual({ withdrawn: true, issues: [number, reply.number] });
    for (const n of [number, reply.number]) {
      const issue = h.github.issues.get(n)!;
      expect(issue.body).toBe(WITHDRAWN_BODY);
      expect(issue.state).toBe('closed');
      expect(parseSubmissionIssue(issue.body!).ok).toBe(false);
      expect((await body(await h.app(get(`/status/${n}`)))).state).toBe('withdrawn');
    }
    expect((await h.app(post('/submission/withdraw', { token }))).status).toBe(409);
    const view = await body(await h.app(post('/submission', { token })));
    expect(view.actions).toEqual({ reply: false, retry: false, withdraw: false });
  });

  it('allows only withdrawal once a proposal existed, even after the review escalated', async () => {
    const h = harness();
    const { number, token } = await submitEvidence(h);
    h.github.pipelineSays(number, PROPOSAL, '2026-12-25T10:00:00Z');
    h.github.pipelineSays(number, ESCALATED, '2026-12-25T11:00:00Z');
    const view = await body(await h.app(post('/submission', { token })));
    expect(view.status.state).toBe('needs_human');
    expect(view.actions).toEqual({ reply: false, retry: false, withdraw: true });
    // A later rejection does not reopen the follow-ups either.
    h.github.pipelineSays(number, REJECTED, '2026-12-25T12:00:00Z');
    expect(
      (
        await h.app(
          post('/submission/reply', {
            token,
            documents: ['HB0009'],
            turnstileToken: turnstileToken(),
          }),
        )
      ).status,
    ).toBe(409);
    expect(h.github.calls.filter((c) => c.op === 'create')).toHaveLength(1);
    expect(h.github.calls.some((c) => c.op === 'update')).toBe(false);
    expect(h.github.issues.get(number)!.state).toBe('open');
  });

  it('allows no follow-up while older comments are out of view (comment spam)', async () => {
    const h = harness();
    const { number, token } = await submitEvidence(h);
    h.github.pipelineSays(number, REJECTED);
    h.github.commentsIncomplete = true;
    const view = await body(await h.app(post('/submission', { token })));
    expect(view.status.state).toBe('rejected');
    expect(view.actions).toEqual({ reply: false, retry: false, withdraw: true });
  });

  it('refuses a reply whose documents are a subset of the previous ones', async () => {
    const h = harness();
    const { number, token } = await submitEvidence(h, { documents: ['HB03167', 'HD01FöU1'] });
    h.github.pipelineSays(number, REJECTED);
    const res = await h.app(
      post('/submission/reply', {
        token,
        documents: ['HB03167'],
        turnstileToken: turnstileToken(),
      }),
    );
    expect(res.status).toBe(422);
    expect(h.turnstile.calls).toHaveLength(1);
  });

  it('keeps the reply link and status working when the separate registration fails', async () => {
    const h = harness();
    h.failOps.add('registerIssue');
    const { number, token } = await submitEvidence(h);
    expect((await h.app(get(`/status/${number}`))).status).toBe(200);
    h.github.pipelineSays(number, REJECTED);
    const res = await h.app(
      post('/submission/reply', { token, documents: ['HB0009'], turnstileToken: turnstileToken() }),
    );
    expect(res.status).toBe(201);
    const { number: second } = await body(res);
    expect((await body(await h.app(post('/submission', { token })))).status.number).toBe(second);
  });

  it('still answers 201 when the store fails after the follow-up issue exists', async () => {
    const h = harness();
    const { number, token } = await submitEvidence(h);
    h.github.pipelineSays(number, REJECTED);
    h.failOps.add('completeFollowup');
    const res = await h.app(
      post('/submission/reply', { token, documents: ['HB0009'], turnstileToken: turnstileToken() }),
    );
    expect(res.status).toBe(201);
  });

  it('withdraws a submission that already became a proposal (hemsida-3oja)', async () => {
    const h = harness();
    const { number, token } = await submitEvidence(h);
    h.github.pipelineSays(number, PROPOSAL);
    expect((await h.app(post('/submission/withdraw', { token }))).status).toBe(200);
    const issue = h.github.issues.get(number)!;
    expect(isWithdrawn(issue, BOT)).toBe(true);
    expect(issue.state_reason).toBe('not_planned');
  });

  it('does not withdraw what is already published', async () => {
    const h = harness();
    const { number, token } = await submitEvidence(h);
    h.github.pipelineSays(number, PROPOSAL);
    h.github.issues.get(number)!.state = 'closed';
    h.github.issues.get(number)!.state_reason = 'completed';
    expect((await h.app(post('/submission/withdraw', { token }))).status).toBe(409);
    expect(h.github.calls.some((c) => c.op === 'update')).toBe(false);
  });

  it('never sends the reply token to GitHub', async () => {
    const h = harness();
    const { number, token } = await submitEvidence(h);
    h.github.pipelineSays(number, REJECTED);
    await h.app(post('/submission', { token }));
    await h.app(
      post('/submission/reply', { token, documents: ['HB0009'], turnstileToken: turnstileToken() }),
    );
    await h.app(post('/submission/withdraw', { token }));
    expect(h.tokens).toContain(token);
    expect(h.github.sentText()).not.toContain(token);
  });
});

describe('the package itself', () => {
  const src = resolve(import.meta.dirname);
  const files = readdirSync(src).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));

  it('contains no logging at all (no IP or token can reach a log)', () => {
    for (const f of files) {
      expect(readFileSync(resolve(src, f), 'utf8'), f).not.toMatch(/\bconsole\./);
    }
  });

  it('keeps Workers request logs switched off', () => {
    const config = readFileSync(resolve(src, '../wrangler.jsonc'), 'utf8');
    expect(config).toMatch(/"observability":\s*\{\s*"enabled":\s*false/);
    expect(config).toMatch(/"SUBMISSIONS_OPEN":\s*"false"/);
  });
});
