/**
 * GitHub access through the web-submission GitHub App (docs/design/submission-flow.md, section
 * 4.2, "The GitHub App"). The App has Issues read/write and Metadata read on this one repository
 * and nothing else; the installation token is additionally narrowed to `issues: write` on the one
 * repository when it is minted, so even a bug here cannot reach anything else.
 *
 * `GitHubApi` is the seam the tests replace with a fake (`./fakes.test-helpers.ts`).
 */
import { base64UrlEncode } from './crypto.ts';

export interface GhUser {
  login: string;
  type: string;
}

export interface GhIssue {
  number: number;
  state: string;
  state_reason?: string | null;
  html_url: string;
  title: string;
  body: string | null;
  user: GhUser;
  labels: ReadonlyArray<{ name: string } | string>;
  /** Present when the "issue" is a pull request; the Worker never treats those as submissions. */
  pull_request?: unknown;
}

export interface GhComment {
  user: GhUser;
  body: string;
  created_at: string;
}

export interface GitHubApi {
  createIssue(input: { title: string; body: string; labels: string[] }): Promise<GhIssue>;
  /** null on 404 (or 410, a deleted issue). */
  getIssue(number: number): Promise<GhIssue | null>;
  /**
   * The issue's comments in creation order. When there are more than `MAX_COMMENT_PAGES` pages of
   * 100, only the NEWEST pages are returned and `complete` is false, so comment spam can push old
   * comments out of view but never hide the pipeline's latest marker behind older ones.
   */
  listComments(number: number): Promise<{ comments: GhComment[]; complete: boolean }>;
  updateIssue(
    number: number,
    patch: { body?: string; state?: 'open' | 'closed'; state_reason?: 'not_planned' },
  ): Promise<void>;
}

export class GitHubError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const API = 'https://api.github.com';
export const MAX_COMMENT_PAGES = 10;

/** The `rel="last"` page number of a GitHub `Link` header, or 1. */
export function lastPage(link: string | null): number {
  const m = link ? /<[^>]*[?&]page=(\d+)[^>]*>;\s*rel="last"/.exec(link) : null;
  return m ? Number(m[1]) : 1;
}

export interface AppCredentials {
  appId: string;
  /** PKCS#8 PEM (`-----BEGIN PRIVATE KEY-----`). GitHub hands out PKCS#1; convert once with
   * `openssl pkcs8 -topk8 -nocrypt`. */
  privateKeyPem: string;
  installationId: string;
  /** `owner/name`. */
  repo: string;
}

function pemToDer(pem: string): Uint8Array {
  if (/BEGIN RSA PRIVATE KEY/.test(pem)) {
    throw new Error('GITHUB_APP_PRIVATE_KEY must be PKCS#8; convert it with openssl pkcs8 -topk8');
  }
  const b64 = pem
    .replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '')
    .replace(/\\n/g, '')
    .replace(/\s+/g, '');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** A GitHub App JWT (RS256), valid nine minutes and backdated one minute for clock skew. */
export async function signAppJwt(
  appId: string,
  privateKeyPem: string,
  nowSeconds: number,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToDer(privateKeyPem),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const enc = new TextEncoder();
  const header = base64UrlEncode(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const payload = base64UrlEncode(
    enc.encode(JSON.stringify({ iat: nowSeconds - 60, exp: nowSeconds + 540, iss: appId })),
  );
  const signingInput = `${header}.${payload}`;
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(signingInput));
  return `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`;
}

const BASE_HEADERS = {
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'brutnaloften-submission-worker',
};

/** Installation tokens are cached per isolate until five minutes before they expire. */
let cachedToken: { token: string; expiresAt: number; installationId: string } | null = null;

/** Test hook. */
export function resetTokenCache(): void {
  cachedToken = null;
}

export function createGitHubApi(
  creds: AppCredentials,
  fetchImpl: typeof fetch = fetch,
  now: () => number = Date.now,
): GitHubApi {
  const [, repoName] = creds.repo.split('/');

  async function installationToken(): Promise<string> {
    const t = now();
    if (
      cachedToken &&
      cachedToken.installationId === creds.installationId &&
      cachedToken.expiresAt - 5 * 60_000 > t
    ) {
      return cachedToken.token;
    }
    const jwt = await signAppJwt(creds.appId, creds.privateKeyPem, Math.floor(t / 1000));
    const res = await fetchImpl(`${API}/app/installations/${creds.installationId}/access_tokens`, {
      method: 'POST',
      headers: { ...BASE_HEADERS, Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ repositories: [repoName], permissions: { issues: 'write' } }),
    });
    if (!res.ok) throw new GitHubError(res.status, 'installation token request failed');
    const json = (await res.json()) as { token: string; expires_at: string };
    cachedToken = {
      token: json.token,
      expiresAt: Date.parse(json.expires_at),
      installationId: creds.installationId,
    };
    return json.token;
  }

  async function call(method: string, path: string, body?: unknown): Promise<Response> {
    const token = await installationToken();
    return fetchImpl(`${API}/repos/${creds.repo}${path}`, {
      method,
      headers: {
        ...BASE_HEADERS,
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  return {
    async createIssue(input) {
      const res = await call('POST', '/issues', input);
      if (res.status !== 201) throw new GitHubError(res.status, 'create issue failed');
      return (await res.json()) as GhIssue;
    },
    async getIssue(number) {
      const res = await call('GET', `/issues/${number}`);
      if (res.status === 404 || res.status === 410) return null;
      if (!res.ok) throw new GitHubError(res.status, 'get issue failed');
      return (await res.json()) as GhIssue;
    },
    async listComments(number) {
      const page = async (n: number) => {
        const res = await call('GET', `/issues/${number}/comments?per_page=100&page=${n}`);
        if (!res.ok) throw new GitHubError(res.status, 'list comments failed');
        return { res, batch: (await res.json()) as GhComment[] };
      };
      const first = await page(1);
      const last = lastPage(first.res.headers.get('Link'));
      const complete = last <= MAX_COMMENT_PAGES;
      const from = complete ? 2 : last - MAX_COMMENT_PAGES + 1;
      const comments = complete ? [...first.batch] : [];
      for (let n = from; n <= last; n++) comments.push(...(await page(n)).batch);
      return { comments, complete };
    },
    async updateIssue(number, patch) {
      const res = await call('PATCH', `/issues/${number}`, patch);
      if (!res.ok) throw new GitHubError(res.status, 'update issue failed');
    },
  };
}
