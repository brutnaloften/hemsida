/**
 * Fakes for the Worker tests: an in-memory GitHub, a fake siteverify and the real store logic on a
 * `Map`. Not bundled (nothing in `./index.ts` imports it).
 */
import { createApp, type Config, type Deps, type StatusCache } from './app.ts';
import type { GhComment, GhIssue, GitHubApi } from './github.ts';
import { GitHubError } from './github.ts';
import type { Catalog } from './requests.ts';
import { MemoryKv, runStoreOp, SubmissionStoreLogic, type StoreOp } from './store.ts';

export const ORIGIN = 'https://brutnaloften.se';
export const BOT = 'brutnaloften-inskick[bot]';
export const WORKER = 'https://inskick.brutnaloften.se';

export interface FakeCall {
  op: 'create' | 'get' | 'comments' | 'update';
  number?: number;
  payload?: unknown;
}

export class FakeGitHub implements GitHubApi {
  readonly issues = new Map<number, GhIssue>();
  readonly comments = new Map<number, GhComment[]>();
  readonly calls: FakeCall[] = [];
  next = 400;
  failCreate = false;
  failUpdate = false;
  /** Pretend the issue has more comments than the Worker reads. */
  commentsIncomplete = false;

  async createIssue(input: { title: string; body: string; labels: string[] }) {
    this.calls.push({ op: 'create', payload: input });
    if (this.failCreate) throw new GitHubError(500, 'boom');
    const number = ++this.next;
    const issue: GhIssue = {
      number,
      state: 'open',
      state_reason: null,
      html_url: `https://github.com/brutnaloften/hemsida/issues/${number}`,
      title: input.title,
      body: input.body,
      user: { login: BOT, type: 'Bot' },
      labels: input.labels.map((name) => ({ name })),
    };
    this.issues.set(number, issue);
    return structuredClone(issue);
  }

  async getIssue(number: number) {
    this.calls.push({ op: 'get', number });
    const issue = this.issues.get(number);
    return issue ? structuredClone(issue) : null;
  }

  async listComments(number: number) {
    this.calls.push({ op: 'comments', number });
    return {
      comments: structuredClone(this.comments.get(number) ?? []),
      complete: !this.commentsIncomplete,
    };
  }

  async updateIssue(
    number: number,
    patch: { body?: string; state?: 'open' | 'closed'; state_reason?: 'not_planned' },
  ) {
    this.calls.push({ op: 'update', number, payload: patch });
    if (this.failUpdate) throw new GitHubError(500, 'boom');
    const issue = this.issues.get(number);
    if (!issue) throw new GitHubError(404, 'missing');
    if (patch.body !== undefined) issue.body = patch.body;
    if (patch.state !== undefined) issue.state = patch.state;
    if (patch.state_reason !== undefined) issue.state_reason = patch.state_reason;
  }

  /** The pipeline posting an outcome comment as github-actions[bot]. */
  pipelineSays(number: number, marker: string, createdAt = '2026-12-25T10:00:00Z') {
    const list = this.comments.get(number) ?? [];
    list.push({
      user: { login: 'github-actions[bot]', type: 'Bot' },
      body: `Text.\n\n${marker}`,
      created_at: createdAt,
    });
    this.comments.set(number, list);
  }

  /** Everything the Worker ever sent to GitHub, as one string (for leak checks). */
  sentText(): string {
    return JSON.stringify(this.calls);
  }
}

export class MemoryCache implements StatusCache {
  readonly map = new Map<string, Response>();
  async match(key: string) {
    return this.map.get(key)?.clone();
  }
  async put(key: string, response: Response) {
    this.map.set(key, response);
  }
  async delete(key: string) {
    return this.map.delete(key);
  }
}

export const CATALOG: Catalog = {
  promiseIds: new Set(['tido-test-lofte', 'annat-lofte']),
  sourceIds: new Set(['tidoavtalet', 'samarbetsregeringen-2026']),
};

export interface Harness {
  app: (request: Request) => Promise<Response>;
  github: FakeGitHub;
  kv: MemoryKv;
  cache: MemoryCache;
  turnstile: { calls: Array<{ token: string; ip: string | null }>; accept: boolean };
  clock: { now: number };
  tokens: string[];
  /** Store operations that throw, as a Durable Object outage would. */
  failOps: Set<string>;
}

export function harness(overrides: Partial<Config> = {}, deps: Partial<Deps> = {}): Harness {
  const github = new FakeGitHub();
  const kv = new MemoryKv();
  const logic = new SubmissionStoreLogic(kv);
  const cache = new MemoryCache();
  const turnstile = { calls: [] as Array<{ token: string; ip: string | null }>, accept: true };
  const clock = { now: Date.parse('2026-12-25T12:00:00Z') };
  const tokens: string[] = [];
  const failOps = new Set<string>();
  let tokenSeq = 0;
  const config: Config = {
    open: true,
    configured: true,
    allowedOrigin: ORIGIN,
    webBotLogin: BOT,
    ipHashKey: 'k'.repeat(32),
    limits: { perIpPerMinute: 3, perIpPerDay: 5, globalPerDay: 20 },
    ...overrides,
  };
  const app = createApp({
    config,
    github,
    // Round-trip through JSON, as the Durable Object hop does.
    store: async <T>(msg: StoreOp) => {
      if (failOps.has(msg.op)) throw new Error(`store ${msg.op} failed`);
      return JSON.parse(
        JSON.stringify((await runStoreOp(logic, JSON.parse(JSON.stringify(msg)))) ?? null),
      ) as T;
    },
    verifyTurnstile: async (token, ip) => {
      turnstile.calls.push({ token, ip });
      return turnstile.accept;
    },
    catalog: CATALOG,
    now: () => clock.now,
    newToken: () => {
      const t = `tok${String(++tokenSeq).padStart(2, '0')}`.padEnd(43, 'A');
      tokens.push(t);
      return t;
    },
    cache,
    ...deps,
  });
  return { app, github, kv, cache, turnstile, clock, tokens, failOps };
}

let ttSeq = 0;
export function turnstileToken(): string {
  return `turnstile-${++ttSeq}`;
}

export function post(
  path: string,
  body: unknown,
  init: { origin?: string | null; ip?: string } = {},
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const origin = init.origin === undefined ? ORIGIN : init.origin;
  if (origin !== null) headers.Origin = origin;
  headers['CF-Connecting-IP'] = init.ip ?? '203.0.113.7';
  return new Request(`${WORKER}${path}`, {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

export function get(path: string, origin: string | null = ORIGIN) {
  return new Request(`${WORKER}${path}`, { headers: origin ? { Origin: origin } : {} });
}

export function evidence(extra: Record<string, unknown> = {}) {
  return {
    type: 'evidence',
    promiseId: 'tido-test-lofte',
    documents: ['HB03167'],
    turnstileToken: turnstileToken(),
    ...extra,
  };
}

export const QUOTE =
  'Vi ska bygga fler kärnkraftverk och korta tillståndsprocessen för nya reaktorer i Sverige.';

export function promise(extra: Record<string, unknown> = {}) {
  return {
    type: 'promise',
    party: 'M',
    sourceId: 'tidoavtalet',
    quote: QUOTE,
    turnstileToken: turnstileToken(),
    ...extra,
  };
}
