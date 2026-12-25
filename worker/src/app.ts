/**
 * The submission Worker's request handling (docs/design/submission-flow.md, sections 4.2-4.5;
 * beads hemsida-pbqx and hemsida-aco0). Everything runtime-specific (the Durable Object, the Cache
 * API, the real GitHub and siteverify) comes in through `Deps`, so the tests drive this file with
 * fakes; `./index.ts` wires the real ones.
 *
 * Endpoints (full contract in `worker/README.md`):
 *   GET  /health                 {open}
 *   POST /submit                 file a new submission; returns {number, token}
 *   GET  /status/:number         public status of a web submission, by number
 *   POST /submission             status and allowed actions, by reply token
 *   POST /submission/reply       more documents for a rejected evidence submission
 *   POST /submission/retry       file a deferred submission again
 *   POST /submission/withdraw    withdraw: erase the issue text and close it
 *
 * THE REPLY TOKEN is a bearer capability. It travels only in POST bodies (never in a URL, so not
 * in any access log), is stored only as a hash (`./crypto.ts`'s `replyTokenKey`), is never written
 * to GitHub, and this package contains no logging at all (`app.test.ts` checks both).
 *
 * TRUST: follow-ups never post comments that the pipeline reads. A reply or retry files a NEW
 * App-authored issue through the same `issues: opened` path as a first submission, so it gets
 * every pipeline check (caps, daily cost ledger, 90-day memory, blind reviewer) and needs no new
 * trigger. The preamble line linking the earlier issue sits above the first `###` heading, which
 * the parser ignores.
 */
import {
  parseSubmissionIssue,
  PARTY_DISPLAY_NAMES,
  renderSubmissionIssueBody,
} from '../../tools/lib/submission/issue.ts';
import {
  isPipelineBotAuthor,
  parseOutcomeMarker,
} from '../../tools/lib/submission/outcome-marker.ts';
import type { Submission } from '../../tools/lib/submission/types.ts';
import { WEB_SUBMISSION_LABEL } from '../../tools/lib/submission/web-author.ts';
import { ipHash, quotaSubject, replyTokenKey, sha256Hex } from './crypto.ts';
import { GitHubError, type GhComment, type GhIssue, type GitHubApi } from './github.ts';
import {
  buildEvidenceSubmission,
  buildPromiseSubmission,
  documentRefs,
  replyRequestSchema,
  retryRequestSchema,
  submitRequestSchema,
  tokenRequestSchema,
  type Catalog,
} from './requests.ts';
import {
  MAX_REPLIES,
  MAX_RETRIES,
  utcDay,
  type FollowupKind,
  type IssueInfo,
  type Limits,
  type ReplyRecord,
  type Reservation,
  type ReserveResult,
  type StoreClient,
} from './store.ts';
import {
  allowedActions,
  deriveStatus,
  hadProposal,
  isWebIssue,
  type PublicStatus,
} from './status.ts';
import type { TurnstileVerifier } from './turnstile.ts';

export interface Config {
  /** Kill switch: only `SUBMISSIONS_OPEN=true` accepts new submissions, replies and retries. */
  open: boolean;
  /** False while any secret is missing: then only `/health` answers. */
  configured: boolean;
  allowedOrigin: string;
  webBotLogin: string;
  ipHashKey: string;
  limits: Limits;
}

export interface StatusCache {
  match(key: string): Promise<Response | undefined>;
  put(key: string, response: Response): Promise<void>;
  delete(key: string): Promise<unknown>;
}

export interface Deps {
  config: Config;
  github: GitHubApi;
  store: StoreClient;
  verifyTurnstile: TurnstileVerifier;
  catalog: Catalog;
  now: () => number;
  newToken: () => string;
  cache?: StatusCache;
}

/** Largest request body read, well above the 20 KiB issue body limit. */
export const MAX_REQUEST_BYTES = 32 * 1024;
/** How long a status answer is cached (design 4.2). */
export const STATUS_CACHE_SECONDS = 60;
/** A deferred submission can be retried this long after the budget comment (the daily cost cap
 * is a rolling 24 hours, so an immediate retry would only be deferred again). */
export const RETRY_AFTER_MS = 12 * 3_600_000;

/** Body of a withdrawn issue. Replaces everything the submitter wrote. */
export const WITHDRAWN_BODY = 'Den som skickade in det här har dragit tillbaka inskicket.';

const SUBMISSION_LABEL = 'user-submission';

type ErrorCode =
  | 'not_found'
  | 'method_not_allowed'
  | 'origin'
  | 'content_type'
  | 'too_large'
  | 'bad_request'
  | 'not_configured'
  | 'closed'
  | 'invalid'
  | 'turnstile'
  | 'turnstile_reused'
  | 'rate_limited'
  | 'ip_daily_limit'
  | 'daily_limit'
  | 'duplicate'
  | 'unknown_token'
  | 'not_allowed'
  | 'busy'
  | 'limit'
  | 'github';

const ERROR_STATUS: Record<ErrorCode, number> = {
  not_found: 404,
  method_not_allowed: 405,
  origin: 403,
  content_type: 415,
  too_large: 413,
  bad_request: 400,
  not_configured: 503,
  closed: 503,
  invalid: 422,
  turnstile: 403,
  turnstile_reused: 403,
  rate_limited: 429,
  ip_daily_limit: 429,
  daily_limit: 429,
  duplicate: 409,
  unknown_token: 404,
  not_allowed: 409,
  busy: 409,
  limit: 409,
  github: 502,
};

class HttpError extends Error {
  readonly code: ErrorCode;
  readonly problems?: string[];
  constructor(code: ErrorCode, problems?: string[]) {
    super(code);
    this.code = code;
    this.problems = problems;
  }
}

function json(body: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });
}

async function readJson(request: Request): Promise<unknown> {
  const type = request.headers.get('Content-Type') ?? '';
  if (!/^application\/json\b/i.test(type)) throw new HttpError('content_type');
  const declared = Number(request.headers.get('Content-Length') ?? '0');
  if (declared > MAX_REQUEST_BYTES) throw new HttpError('too_large');
  if (!request.body) throw new HttpError('bad_request');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_REQUEST_BYTES) {
      await reader.cancel();
      throw new HttpError('too_large');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new HttpError('bad_request');
  }
}

function parseWith<T>(
  schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } },
  value: unknown,
): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new HttpError('bad_request');
  return r.data;
}

function issueTitle(submission: Submission, followup: FollowupKind | null): string {
  const what =
    submission.type === 'evidence'
      ? `nytt belägg för ${submission.promiseId}`
      : `nytt löfte från ${PARTY_DISPLAY_NAMES[submission.party]}`;
  const suffix =
    followup === 'reply' ? ' (komplettering)' : followup === 'retry' ? ' (nytt försök)' : '';
  return `Inskick: ${what}${suffix}`;
}

function followupPreamble(kind: FollowupKind, previous: number): string {
  return kind === 'reply'
    ? `Det här inskicket kompletterar inskick #${previous} med fler dokument.`
    : `Det här är ett nytt försök med inskick #${previous}, som fick vänta på grund av dagens budget.`;
}

export function createApp(deps: Deps): (request: Request) => Promise<Response> {
  const { config, github, store } = deps;

  function corsHeaders(request: Request): Record<string, string> {
    const origin = request.headers.get('Origin');
    if (origin !== config.allowedOrigin) return {};
    return {
      'Access-Control-Allow-Origin': config.allowedOrigin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '600',
      Vary: 'Origin',
    };
  }

  function clientIp(request: Request): string {
    return request.headers.get('CF-Connecting-IP') ?? 'unknown';
  }

  async function reserve(
    request: Request,
    turnstileToken: string,
    body: string,
  ): Promise<Reservation> {
    const nowMs = deps.now();
    const result = await store<ReserveResult>({
      op: 'reserve',
      args: {
        nowMs,
        ipHash: await ipHash(config.ipHashKey, utcDay(nowMs), quotaSubject(clientIp(request))),
        turnstileHash: await sha256Hex(`turnstile:v1:${turnstileToken}`),
        dupHash: await sha256Hex(`dup:v1:${body}`),
        limits: config.limits,
      },
    });
    if (!result.ok) throw new HttpError(result.error);
    return result.reservation;
  }

  async function verifyTurnstile(request: Request, token: string): Promise<void> {
    if (!(await deps.verifyTurnstile(token, request.headers.get('CF-Connecting-IP')))) {
      throw new HttpError('turnstile');
    }
  }

  function render(submission: Submission): string {
    const rendered = renderSubmissionIssueBody(submission);
    if (!rendered.ok) throw new HttpError('invalid', rendered.problems);
    return rendered.body;
  }

  /** Best effort: an unregistered issue only loses its public status by number. */
  async function register(number: number): Promise<void> {
    try {
      await store({ op: 'registerIssue', args: { issue: number, nowMs: deps.now() } });
      // A status read just before the issue existed may have cached a 404 for its number.
      await forget([number]);
    } catch {
      // see above
    }
  }

  async function createIssue(
    title: string,
    body: string,
    reservation: Reservation,
  ): Promise<GhIssue> {
    let issue: GhIssue;
    try {
      issue = await github.createIssue({
        title,
        body,
        labels: [SUBMISSION_LABEL, WEB_SUBMISSION_LABEL],
      });
    } catch (err) {
      await store({ op: 'release', args: reservation });
      if (err instanceof GitHubError) throw new HttpError('github');
      throw err;
    }
    await register(issue.number);
    return issue;
  }

  async function issueInfo(number: number): Promise<IssueInfo | null> {
    return store<IssueInfo | null>({
      op: 'getIssueInfo',
      args: { issue: number, nowMs: deps.now() },
    });
  }

  /**
   * Status of one issue the Worker filed, with its comments and whether they were all read. Any
   * number the store does not know is refused before GitHub is asked anything.
   */
  async function loadStatus(number: number): Promise<{
    issue: GhIssue;
    comments: GhComment[];
    complete: boolean;
    status: PublicStatus;
  } | null> {
    const info = await issueInfo(number);
    if (!info?.known) return null;
    let issue: GhIssue | null;
    let listed: { comments: GhComment[]; complete: boolean };
    try {
      issue = await github.getIssue(number);
      if (!issue || !isWebIssue(issue, config.webBotLogin)) return null;
      listed = await github.listComments(number);
    } catch (err) {
      if (err instanceof GitHubError) throw new HttpError('github');
      throw err;
    }
    return { issue, ...listed, status: deriveStatus(issue, listed.comments, info) };
  }

  function cacheKey(number: number): string {
    return `https://status.cache.invalid/status/${number}`;
  }

  async function forget(numbers: readonly number[]): Promise<void> {
    if (!deps.cache) return;
    for (const n of numbers) await deps.cache.delete(cacheKey(n));
  }

  /** When the pipeline's latest deferred marker was posted, if the current state is deferred. */
  function deferredSince(comments: readonly GhComment[]): number | null {
    let at: number | null = null;
    for (const c of comments) {
      if (!isPipelineBotAuthor(c.user.login, c.user.type)) continue;
      const m = parseOutcomeMarker(c.body ?? '');
      if (!m) continue;
      const t = Date.parse(c.created_at);
      if (Number.isNaN(t)) continue;
      if (m.state === 'deferred' && (at === null || t > at)) at = t;
    }
    return at;
  }

  async function loadRecord(token: string): Promise<{ key: string; record: ReplyRecord }> {
    const key = await replyTokenKey(token);
    const record = await store<ReplyRecord | null>({
      op: 'getReplyRecord',
      args: { tokenKey: key, nowMs: deps.now() },
    });
    if (!record) throw new HttpError('unknown_token');
    return { key, record };
  }

  async function currentOf(record: ReplyRecord) {
    const number = record.issues.at(-1)!;
    const loaded = await loadStatus(number);
    if (!loaded) throw new HttpError('not_found');
    const actions = allowedActions(
      loaded.status,
      record,
      { maxReplies: MAX_REPLIES, maxRetries: MAX_RETRIES },
      { proposed: hadProposal(loaded.comments), complete: loaded.complete },
    );
    let retryAt: number | null = null;
    if (actions.retry) {
      const since = deferredSince(loaded.comments);
      retryAt = since === null ? null : since + RETRY_AFTER_MS;
      if (retryAt !== null && retryAt > deps.now()) actions.retry = false;
    }
    return { ...loaded, actions, retryAt };
  }

  // --- handlers -------------------------------------------------------------------------------

  async function submit(request: Request): Promise<Response> {
    if (!config.open) throw new HttpError('closed');
    const req = parseWith(submitRequestSchema, await readJson(request));
    const built =
      req.type === 'evidence'
        ? buildEvidenceSubmission(req, deps.catalog)
        : buildPromiseSubmission(req, deps.catalog);
    if (!built.ok) throw new HttpError('invalid', built.problems);
    const body = render(built.submission);
    // Validation before Turnstile: a visitor who has to fix a field keeps their unspent token.
    await verifyTurnstile(request, req.turnstileToken);
    const reservation = await reserve(request, req.turnstileToken, body);
    const issue = await createIssue(issueTitle(built.submission, null), body, reservation);
    // The issue exists now, so a store failure must not turn this into an error the visitor would
    // answer by sending again: they get the number without a reply link instead.
    let token: string | null = deps.newToken();
    try {
      await store({
        op: 'createReplyRecord',
        args: {
          tokenKey: await replyTokenKey(token),
          issue: issue.number,
          kind: built.submission.type,
          nowMs: deps.now(),
        },
      });
    } catch {
      token = null;
    }
    return json({ number: issue.number, issueUrl: issue.html_url, token }, 201);
  }

  async function status(number: number): Promise<Response> {
    const key = cacheKey(number);
    const cached = await deps.cache?.match(key);
    if (cached) return cached;
    const loaded = await loadStatus(number);
    if (!loaded) {
      const missing = json({ error: 'not_found' }, 404, {
        'Cache-Control': `public, max-age=${STATUS_CACHE_SECONDS}`,
      });
      if (deps.cache) await deps.cache.put(key, missing.clone());
      return missing;
    }
    const response = json(loaded.status, 200, {
      'Cache-Control': `public, max-age=${STATUS_CACHE_SECONDS}`,
    });
    if (deps.cache) await deps.cache.put(key, response.clone());
    return response;
  }

  async function bySubmissionToken(request: Request): Promise<Response> {
    const { token } = parseWith(tokenRequestSchema, await readJson(request));
    const { record } = await loadRecord(token);
    const current = await currentOf(record);
    return json(
      {
        kind: record.kind,
        issues: record.issues,
        withdrawn: record.withdrawn,
        status: current.status,
        actions: current.actions,
        repliesLeft: Math.max(0, MAX_REPLIES - record.replies),
        retriesLeft: Math.max(0, MAX_RETRIES - record.retries),
        retryAt: current.retryAt === null ? null : new Date(current.retryAt).toISOString(),
      },
      200,
      { 'Cache-Control': 'no-store' },
    );
  }

  async function followup(
    request: Request,
    kind: FollowupKind,
    token: string,
    turnstileToken: string,
    build: (previous: Submission) => Submission,
  ): Promise<Response> {
    if (!config.open) throw new HttpError('closed');
    const { key, record } = await loadRecord(token);
    const current = await currentOf(record);
    if (!current.actions[kind]) throw new HttpError('not_allowed');
    const parsed = parseSubmissionIssue(current.issue.body ?? '');
    if (!parsed.ok) throw new HttpError('not_allowed');
    const next = build(parsed.submission);
    const previous = current.issue.number;
    const body = `${followupPreamble(kind, previous)}\n\n${render(next)}`;
    await verifyTurnstile(request, turnstileToken);
    const begun = await store<string>({
      op: 'beginFollowup',
      args: { tokenKey: key, kind, nowMs: deps.now() },
    });
    if (begun === 'busy' || begun === 'limit') throw new HttpError(begun);
    if (begun !== 'ok') throw new HttpError('not_allowed');
    let issue: GhIssue;
    try {
      const reservation = await reserve(request, turnstileToken, body);
      issue = await createIssue(issueTitle(next, kind), body, reservation);
    } catch (err) {
      await store({ op: 'abortFollowup', args: { tokenKey: key, kind, nowMs: deps.now() } });
      throw err;
    }
    // The new issue exists now: a store failure must not turn into an error the visitor answers
    // by sending again. The pending flag then times out by itself (`PENDING_TIMEOUT_MS`).
    try {
      await store({
        op: 'completeFollowup',
        args: { tokenKey: key, previousIssue: previous, newIssue: issue.number, nowMs: deps.now() },
      });
    } catch {
      // see above
    }
    if (current.issue.state === 'open') {
      // A deferred issue left open could still be run by hand later, next to its replacement.
      // Best effort: the store already marks it superseded, so the status page is right even if
      // this call fails.
      try {
        await github.updateIssue(previous, { state: 'closed', state_reason: 'not_planned' });
      } catch {
        // ignored, see above
      }
    }
    await forget([previous]);
    return json({ number: issue.number, issueUrl: issue.html_url }, 201);
  }

  async function reply(request: Request): Promise<Response> {
    const req = parseWith(replyRequestSchema, await readJson(request));
    return followup(request, 'reply', req.token, req.turnstileToken, (previous) => {
      if (previous.type !== 'evidence') throw new HttpError('not_allowed');
      const refs = documentRefs(req.documents);
      if (!refs.ok) throw new HttpError('invalid', refs.problems);
      const dokIds = (s: Submission) =>
        new Set(s.refs.flatMap((r) => (r.kind === 'riksdag' ? [r.dokId] : [])));
      const before = dokIds(previous);
      const next: Submission = {
        type: 'evidence',
        promiseId: previous.promiseId,
        refs: refs.refs,
        notes: req.notes === undefined || req.notes.trim() === '' ? undefined : req.notes,
      };
      if (![...dokIds(next)].some((id) => !before.has(id))) {
        throw new HttpError('invalid', [
          'Skicka med minst ett dokument som inte fanns med i det förra inskicket.',
        ]);
      }
      return next;
    });
  }

  async function retry(request: Request): Promise<Response> {
    const req = parseWith(retryRequestSchema, await readJson(request));
    return followup(request, 'retry', req.token, req.turnstileToken, (previous) => previous);
  }

  async function withdraw(request: Request): Promise<Response> {
    const { token } = parseWith(tokenRequestSchema, await readJson(request));
    const { key, record } = await loadRecord(token);
    if (record.withdrawn) throw new HttpError('not_allowed');
    const current = await currentOf(record);
    if (!current.actions.withdraw) throw new HttpError('not_allowed');
    for (const number of record.issues) {
      const issue =
        number === current.issue.number
          ? current.issue
          : await github.getIssue(number).catch((err: unknown) => {
              throw err instanceof GitHubError ? new HttpError('github') : err;
            });
      if (!issue || !isWebIssue(issue, config.webBotLogin)) continue;
      try {
        await github.updateIssue(number, {
          body: WITHDRAWN_BODY,
          ...(issue.state === 'open'
            ? { state: 'closed' as const, state_reason: 'not_planned' as const }
            : {}),
        });
      } catch (err) {
        if (err instanceof GitHubError) throw new HttpError('github');
        throw err;
      }
    }
    const issues = await store<number[]>({
      op: 'markWithdrawn',
      args: { tokenKey: key, nowMs: deps.now() },
    });
    await forget(issues);
    return json({ withdrawn: true, issues }, 200);
  }

  async function route(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    if (request.method === 'OPTIONS') {
      const cors = corsHeaders(request);
      if (!cors['Access-Control-Allow-Origin']) throw new HttpError('origin');
      return new Response(null, { status: 204, headers: cors });
    }
    if (path === '/health') {
      if (request.method !== 'GET') throw new HttpError('method_not_allowed');
      return json({ open: config.open && config.configured }, 200, { 'Cache-Control': 'no-store' });
    }
    if (!config.configured) throw new HttpError('not_configured');
    const statusMatch = /^\/status\/([1-9][0-9]{0,8})$/.exec(path);
    if (statusMatch) {
      if (request.method !== 'GET') throw new HttpError('method_not_allowed');
      return status(Number(statusMatch[1]));
    }
    const post: Record<string, (r: Request) => Promise<Response>> = {
      '/submit': submit,
      '/submission': bySubmissionToken,
      '/submission/reply': reply,
      '/submission/retry': retry,
      '/submission/withdraw': withdraw,
    };
    const handler = post[path];
    if (!handler) throw new HttpError('not_found');
    if (request.method !== 'POST') throw new HttpError('method_not_allowed');
    // Every state-changing call must come from the site itself. A JSON content type (checked in
    // readJson) also forces a CORS preflight in browsers.
    if (request.headers.get('Origin') !== config.allowedOrigin) throw new HttpError('origin');
    return handler(request);
  }

  return async (request) => {
    const cors = corsHeaders(request);
    let response: Response;
    try {
      response = await route(request);
    } catch (err) {
      if (!(err instanceof HttpError)) {
        // Deliberately no logging (no request data, no token, no IP may reach a log).
        response = json({ error: 'internal' }, 500);
      } else {
        response = json(
          err.problems ? { error: err.code, problems: err.problems } : { error: err.code },
          ERROR_STATUS[err.code],
        );
      }
    }
    const headers = new Headers(response.headers);
    for (const [k, v] of Object.entries(cors)) headers.set(k, v);
    headers.set('X-Content-Type-Options', 'nosniff');
    if (!headers.has('Cache-Control')) headers.set('Cache-Control', 'no-store');
    return new Response(response.body, { status: response.status, headers });
  };
}
