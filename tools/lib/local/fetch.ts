/**
 * The only way the local ingest talks to a council's servers (docs/local-ingest.md, "Fetching").
 * Every request, redirect hops included, passes the never list, the place's config, the schedule
 * for the run's mode and the host's robots.txt, and hosts get at most one request per second (or
 * their Crawl-delay). A refusal, a challenge, a login, a disallow or a redirect to where the rules
 * forbid stops the place; nothing is retried and nothing is routed around.
 *
 * The one fixed route: the hosts in PROXIED_HOSTS do not answer a GitHub runner, so when
 * LOCAL_PROXY_URL and LOCAL_PROXY_KEY are set their requests are sent through a forwarding
 * host (docs/local-ingest.md, "Proxy for Malmö"). Only the address on the wire changes; every
 * check above is made on the real URL.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { writeFileAtomic, writeJsonAtomic } from '../json.ts';
import { isAllowed, NO_RULES, parseRobots, type RobotsRules } from './robots.ts';
import { neverReason, placeKey, type FetchMode, type SourceConfig } from './source-config.ts';

/** The name robots.txt groups are matched against. */
export const PRODUCT_TOKEN = 'brutna-loften-tools';
export const USER_AGENT = `${PRODUCT_TOKEN} (+https://github.com/brutnaloften/hemsida; sequential, 1 request/s, cached)`;

const MIN_INTERVAL_MS = 1000;
const TIMEOUT_MS = 60_000;
const MAX_BYTES = 100 * 1024 * 1024;
const MAX_ROBOTS_BYTES = 500 * 1024;
const MAX_REDIRECTS = 5;
/** A site asking for more than this between requests stops the place instead of stalling the run. */
const MAX_CRAWL_DELAY_S = 120;

/** Fetched through the proxy when it is set. The proxy's own config must list the same hosts. */
export const PROXIED_HOSTS: ReadonlySet<string> = new Set([
  'malmo.se',
  'motenmedborgarportal.malmo.se',
]);
const PROXY_KEY_HEADER = 'X-Proxy-Key';
/** Set by the proxy on a request it turns away, so that its 403 is not taken for the site's. */
const PROXY_REJECTED_HEADER = 'x-proxy-rejected';
/** Said instead of naming the target of a redirect that came through the proxy. */
const UNNAMED_REDIRECT = 'redirects where the rules do not allow';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

interface Proxy {
  /** Without a trailing slash. */
  base: string;
  key: string;
}

/** Undefined when either variable is unset (GitHub gives an unset secret as an empty string). */
function proxyFromEnv(env: Record<string, string | undefined>): Proxy | undefined {
  const address = env.LOCAL_PROXY_URL?.trim();
  const key = env.LOCAL_PROXY_KEY?.trim();
  if (!address || !key) return undefined;
  // The messages never quote a value: they can end up in a public log.
  const url = URL.canParse(address) ? new URL(address) : undefined;
  const secure =
    url?.protocol === 'https:' || (url?.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname));
  if (!url || !secure || url.username || url.password || url.search || url.hash) {
    throw new PolicyError('LOCAL_PROXY_URL must be a plain https URL');
  }
  if (!/^[\x21-\x7e]+$/.test(key)) {
    throw new PolicyError('LOCAL_PROXY_KEY must be printable ASCII without spaces');
  }
  return { base: url.href.replace(/\/+$/, ''), key };
}

/** Where a request for `url` is sent, and what is added to it. */
function route(
  url: URL,
  proxy: Proxy | undefined,
): { address: string; headers: Record<string, string>; proxied: boolean } {
  // `host` includes a non-default port, and the proxy only speaks https onwards.
  if (!proxy || url.protocol !== 'https:' || !PROXIED_HOSTS.has(url.host)) {
    return { address: url.href, headers: {}, proxied: false };
  }
  return {
    address: `${proxy.base}/${url.host}${url.pathname}${url.search}`,
    headers: { [PROXY_KEY_HEADER]: proxy.key },
    proxied: true,
  };
}

/** Statuses that mean the server does not want this client. */
const REFUSALS = new Set([401, 403, 407, 429, 451]);

export type ContentKind = 'pdf' | 'zip' | 'html' | 'json' | 'other';

/** By the bytes, never by the file name or the Content-Type: a "protocol" download can be a ZIP. */
export function sniffKind(bytes: Uint8Array): ContentKind {
  const head = Buffer.from(bytes.subarray(0, 1024)).toString('latin1');
  if (head.startsWith('PK\x03\x04') || head.startsWith('PK\x05\x06')) return 'zip';
  if (head.includes('%PDF-')) return 'pdf';
  const text = head.replace(/^\xef\xbb\xbf/, '').trimStart();
  if (/^<(!doctype html|html|head|body|!--)/i.test(text)) return 'html';
  if (/^[[{]/.test(text)) return 'json';
  return 'other';
}

export type StopReason =
  | 'robots'
  | 'robots-unavailable'
  | 'crawl-delay'
  | 'status'
  | 'challenge'
  | 'login'
  /** To a host or URL the never list, the place's config or the mode forbids. */
  | 'redirect';

/** The place is stopped for the rest of the run. Report it; do not work around it. */
export class PlaceStopped extends Error {
  readonly reason: StopReason;
  readonly url: string;
  readonly status: number | undefined;
  constructor(reason: StopReason, url: string, status?: number, detail?: string) {
    const what = `${reason}${status === undefined ? '' : ` ${status}`}`;
    super(`stopped (${what}${detail ? `, ${detail}` : ''}): ${url}`);
    this.name = 'PlaceStopped';
    this.reason = reason;
    this.url = url;
    this.status = status;
  }
}

/** A request the project's own rules forbid. Nothing was sent. */
export class PolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PolicyError';
  }
}

/** One URL could not be fetched (404, 500, timeout). Not retried; the place goes on. */
export class FetchFailed extends Error {
  readonly url: string;
  readonly status: number | undefined;
  /** The message without the URL. */
  readonly detail: string;
  constructor(url: string, detail: string, status?: number) {
    super(`${detail}: ${url}`);
    this.name = 'FetchFailed';
    this.detail = detail;
    this.url = url;
    this.status = status;
  }
}

export interface FetchedDocument {
  /** After redirects. */
  url: string;
  bytes: Uint8Array;
  sha256: string;
  contentType: string;
  kind: ContentKind;
  /** Differs from the cached copy, or there was none. */
  changed: boolean;
  /** No body was transferred. */
  fromCache: boolean;
  text(): string;
}

export interface GetOptions {
  /** A document that never changes under its URL: a cached copy is used without a request. */
  immutable?: boolean;
}

export interface PlaceReport {
  place: string;
  requests: number;
  stopped?: { reason: StopReason; url: string; status?: number };
}

export interface PlaceFetcher {
  /** Read robots.txt for every host of the place. `get` does it first if this was not called. */
  prepare(): Promise<void>;
  get(url: string, options?: GetOptions): Promise<FetchedDocument>;
  report(): PlaceReport;
}

/** What an origin's robots.txt gave. */
export interface RobotsResult {
  url: string;
  /** Absent when no response came. */
  status?: number;
  outcome: 'rules' | 'none' | 'stop';
  rules: RobotsRules;
  stop?: StopReason;
  error?: string;
}

export interface FetchSessionOptions {
  mode: FetchMode;
  /** `tools/out/local-cache`. */
  cacheDir: string;
  /** Read the cache only; nothing is requested. */
  offline?: boolean;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  env?: Record<string, string | undefined>;
  maxBytes?: number;
}

interface CacheMeta {
  url: string;
  finalUrl: string;
  sha256: string;
  contentType: string;
  etag?: string;
  lastModified?: string;
}

interface RawResponse {
  status: number;
  headers: Headers;
  bytes: Uint8Array;
  /** Came through the proxy, so its Location may be the forwarding side's own. */
  proxied: boolean;
}

function decodeText(bytes: Uint8Array, contentType: string): string {
  const charset = /charset="?([\w-]+)/i.exec(contentType)?.[1];
  if (charset) {
    try {
      return new TextDecoder(charset).decode(bytes);
    } catch {
      // An unknown label: fall through to UTF-8.
    }
  }
  return new TextDecoder().decode(bytes);
}

/** fetch() says only "fetch failed"; the code (DNS, TLS, timeout) is on the cause. */
function errorDetail(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const code = (err.cause as { code?: string } | undefined)?.code;
  return code ? `${err.message} (${code})` : err.message;
}

const CHALLENGE_TITLE =
  /just a moment|attention required|access denied|checking your browser|captcha|are you (a )?(human|robot)|verify(ing)? (that )?you are|request rejected|robot check/i;

/** A CAPTCHA or bot wall, whatever status it comes with. */
function isChallenge(res: RawResponse): boolean {
  if (res.headers.has('cf-mitigated')) return true;
  const waf = res.headers.get('x-amzn-waf-action');
  if (waf === 'challenge' || waf === 'captcha') return true;
  const contentType = res.headers.get('content-type') ?? '';
  if (sniffKind(res.bytes) !== 'html' && !contentType.includes('text/html')) return false;
  const html = decodeText(res.bytes.subarray(0, 200_000), contentType);
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1] ?? '';
  return CHALLENGE_TITLE.test(title) || /_cf_chl_opt|Incapsula incident ID/.test(html);
}

const LOGIN_PATH = /\/(log-?in|sign-?in|logon|auth|adfs|saml2?|oauth2?)(\/|\.|$)/i;

const isLoginRedirect = (to: URL) =>
  LOGIN_PATH.test(to.pathname) || to.hostname === 'login.microsoftonline.com';

const isRedirect = (status: number) => [301, 302, 303, 307, 308].includes(status);

export function createFetchSession(options: FetchSessionOptions) {
  const {
    mode,
    cacheDir,
    offline = false,
    fetchImpl = fetch,
    now = Date.now,
    sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
    env = process.env,
    maxBytes = MAX_BYTES,
  } = options;
  if (mode !== 'scheduled' && env.GITHUB_EVENT_NAME === 'schedule') {
    throw new PolicyError('a cron run must use the scheduled mode');
  }
  const proxy = proxyFromEnv(env);

  /** Per host name: the queue, when its last response ended, and its Crawl-delay. */
  const queues = new Map<string, Promise<unknown>>();
  const lastEnd = new Map<string, number>();
  const delays = new Map<string, number>();
  /** Hosts that sent a 429 or a challenge: no place asks them again in this run. */
  const blocked = new Map<string, { reason: StopReason; status: number }>();
  /** robots.txt responses by URL, so that each is requested once per session. */
  const robotsResponses = new Map<string, Promise<RawResponse>>();

  async function readBody(response: Response, limit: number, url: string): Promise<Uint8Array> {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      chunks.push(chunk as Uint8Array);
      size += (chunk as Uint8Array).length;
      if (size > limit) throw new FetchFailed(url, `larger than ${limit} bytes`, response.status);
    }
    return Buffer.concat(chunks);
  }

  /** One request, in the host's turn. `check` runs when the turn comes, before anything is sent. */
  function request(
    url: URL,
    headers: Record<string, string>,
    limit: number,
    check: () => void,
  ): Promise<RawResponse> {
    const host = url.hostname;
    const turn = (queues.get(host) ?? Promise.resolve()).then(async () => {
      check();
      const interval = Math.max(MIN_INTERVAL_MS, (delays.get(host) ?? 0) * 1000);
      const wait = (lastEnd.get(host) ?? Number.NEGATIVE_INFINITY) + interval - now();
      if (wait > 0) await sleep(wait);
      const via = route(url, proxy);
      try {
        const response = await fetchImpl(via.address, {
          headers: { 'User-Agent': USER_AGENT, ...headers, ...via.headers },
          redirect: 'manual',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const bytes = await readBody(response, limit, url.href);
        if (via.proxied && response.headers.has(PROXY_REJECTED_HEADER)) {
          throw new FetchFailed(
            url.href,
            'the proxy rejected the request (check LOCAL_PROXY_KEY and the proxy config)',
          );
        }
        const { status, headers: received } = response;
        return { status, headers: received, bytes, proxied: via.proxied };
      } catch (err) {
        if (err instanceof FetchFailed) throw err;
        throw new FetchFailed(url.href, errorDetail(err));
      } finally {
        lastEnd.set(host, now());
      }
    });
    queues.set(
      host,
      turn.catch(() => undefined),
    );
    return turn;
  }

  /*
   * Redirects and the proxy. A redirect that came through it may be the forwarding side's own, and
   * its target may name that host, which must not reach a log or a report. No list of names can be
   * complete, so from the first such redirect on nothing taken from a Location is named at all:
   * messages, stops and reports carry the URL that was asked for, and a request that is itself
   * forwarded is named that way too. Following and checking are the same as for any redirect.
   */

  /** One forwarded redirect: where to go, or only the kind of stop. */
  function forwardedRedirect(
    location: string,
    from: URL,
    permit: (url: URL) => void,
  ): { to: URL } | { stop: 'login' | 'redirect' } {
    if (!URL.canParse(location, from)) return { stop: 'redirect' };
    const to = new URL(location, from);
    to.hash = '';
    if (isLoginRedirect(to)) return { stop: 'login' };
    try {
      permit(to);
    } catch (err) {
      if (!(err instanceof PolicyError)) throw err;
      return { stop: 'redirect' };
    }
    return { to };
  }

  function assertNotNever(url: URL) {
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new PolicyError(`not an http URL: ${url.href}`);
    }
    if (url.username || url.password) throw new PolicyError(`credentials in URL: ${url.host}`);
    const reason = neverReason(url);
    if (reason) throw new PolicyError(`never fetched (${reason}): ${url.href}`);
  }

  async function walkRobots(
    origin: string,
    permit: (url: URL) => void,
    count: () => void,
  ): Promise<RobotsResult> {
    let url = new URL('/robots.txt', origin);
    const asked = url.href;
    let forwarded = false;
    const named = () => (forwarded || route(url, proxy).proxied ? asked : url.href);
    const result = (
      outcome: RobotsResult['outcome'],
      extra: Partial<RobotsResult> = {},
    ): RobotsResult => ({ url: named(), outcome, rules: NO_RULES, ...extra });
    permit(url);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const held = blocked.get(url.hostname);
      if (held) return result('stop', { status: held.status, stop: held.reason });
      let response = robotsResponses.get(url.href);
      if (!response) {
        response = request(url, {}, MAX_ROBOTS_BYTES, count);
        robotsResponses.set(url.href, response);
      }
      let res: RawResponse;
      try {
        res = await response;
      } catch (err) {
        if (!(err instanceof FetchFailed)) throw err;
        // Not err.message: it names the URL that was requested.
        const error = `${err.detail}: ${named()}`;
        return result('stop', { stop: 'robots-unavailable', error });
      }
      const { status } = res;
      if (isChallenge(res)) {
        blocked.set(url.hostname, { reason: 'challenge', status });
        return result('stop', { status, stop: 'challenge' });
      }
      const location = res.headers.get('location');
      if (isRedirect(status) && location) {
        if (forwarded || res.proxied) {
          forwarded = true;
          const next = forwardedRedirect(location, url, permit);
          if ('to' in next) {
            url = next.to;
            continue;
          }
          const error = next.stop === 'redirect' ? UNNAMED_REDIRECT : undefined;
          return result('stop', { status, stop: next.stop, error });
        }
        const to = new URL(location, url);
        if (isLoginRedirect(to)) return result('stop', { status, stop: 'login' });
        url = to;
        try {
          permit(to);
        } catch (err) {
          if (!(err instanceof PolicyError)) throw err;
          return result('stop', { status, stop: 'redirect', error: err.message });
        }
        continue;
      }
      if (REFUSALS.has(status)) {
        if (status === 429) blocked.set(url.hostname, { reason: 'status', status });
        return result('stop', { status, stop: 'status' });
      }
      if (status === 404 || status === 410) return result('none', { status });
      if (status !== 200) return result('stop', { status, stop: 'robots-unavailable' });
      const rules = parseRobots(new TextDecoder().decode(res.bytes), PRODUCT_TOKEN);
      if ((rules.crawlDelay ?? 0) > MAX_CRAWL_DELAY_S) {
        return result('stop', { status, stop: 'crawl-delay', rules });
      }
      return result(rules.rules.length > 0 || rules.crawlDelay ? 'rules' : 'none', {
        status,
        rules,
      });
    }
    return result('stop', { stop: 'robots-unavailable', error: 'too many redirects' });
  }

  /**
   * robots.txt of an origin. A redirect is followed only where `permit` allows, which is the same
   * host name unless the caller says otherwise; `permit` throws a PolicyError to forbid a URL.
   */
  async function robots(
    origin: string,
    permit: (url: URL) => void = (url) => {
      assertNotNever(url);
      if (url.hostname !== new URL(origin).hostname) {
        throw new PolicyError(`robots.txt of ${origin} redirects to ${url.host}`);
      }
    },
    count: () => void = () => {},
  ): Promise<RobotsResult> {
    const found = await walkRobots(origin, permit, count);
    // A delay over the cap stops the place, so it is never waited for.
    const host = new URL(origin).hostname;
    const delay = found.outcome === 'stop' ? 0 : (found.rules.crawlDelay ?? 0);
    delays.set(host, Math.max(delays.get(host) ?? 0, delay));
    return found;
  }

  function place(config: SourceConfig): PlaceFetcher {
    const key = placeKey(config);
    let stopped: PlaceStopped | undefined;
    let requests = 0;
    const count = () => {
      requests++;
    };

    function stop(reason: StopReason, url: string, status?: number, detail?: string): never {
      stopped ??= new PlaceStopped(reason, url, status, detail);
      throw stopped;
    }

    /** The never list, the config and the mode. Throws before anything is sent. */
    function checkPolicy(url: URL) {
      assertNotNever(url);
      const host = config.hosts.find((h) => h.host === url.host);
      if (!host) throw new PolicyError(`${key}: ${url.host} is not in the place's config`);
      if (host.schedule === 'never') {
        throw new PolicyError(`${key}: ${url.host} is never fetched (${host.reason})`);
      }
      if (host.schedule === 'ask-first' && mode === 'scheduled') {
        throw new PolicyError(`${key}: ${url.host} is ask-first, not for a scheduled run`);
      }
    }

    /** `name` replaces the robots.txt URL in a stop. */
    async function readRobots(origin: string, name?: string) {
      const found = await robots(origin, checkPolicy, count);
      if (found.outcome === 'stop') stop(found.stop!, name ?? found.url, found.status);
      return found;
    }

    async function checkRobots(url: URL, name: string) {
      const found = await readRobots(url.origin, name === url.href ? undefined : name);
      if (!isAllowed(found.rules, url)) stop('robots', name);
    }

    let prepared: Promise<void> | undefined;
    const prepare = () => {
      prepared ??= (async () => {
        if (offline) return;
        for (const host of config.hosts) {
          if (host.schedule === 'never') continue;
          if (host.schedule === 'ask-first' && mode === 'scheduled') continue;
          const protocol =
            config.start.map((s) => new URL(s)).find((s) => s.host === host.host)?.protocol ??
            'https:';
          await readRobots(`${protocol}//${host.host}`);
        }
      })();
      return prepared;
    };

    const cachePaths = (url: URL) => {
      const dir = resolve(cacheDir, url.host.replace(':', '_'));
      const name = createHash('sha256').update(url.href).digest('hex');
      return { dir, body: resolve(dir, `${name}.bin`), meta: resolve(dir, `${name}.json`) };
    };

    function readCache(url: URL): { meta: CacheMeta; bytes: Uint8Array } | undefined {
      const paths = cachePaths(url);
      if (!existsSync(paths.meta) || !existsSync(paths.body)) return undefined;
      const meta = JSON.parse(readFileSync(paths.meta, 'utf8')) as CacheMeta;
      const bytes = readFileSync(paths.body);
      // A run killed between the two writes leaves a pair that does not match.
      if (createHash('sha256').update(bytes).digest('hex') !== meta.sha256) return undefined;
      return { meta, bytes };
    }

    const document = (
      meta: CacheMeta,
      bytes: Uint8Array,
      changed: boolean,
      fromCache: boolean,
    ): FetchedDocument => ({
      url: meta.finalUrl,
      bytes,
      sha256: meta.sha256,
      contentType: meta.contentType,
      kind: sniffKind(bytes),
      changed,
      fromCache,
      text: () => decodeText(bytes, meta.contentType),
    });

    async function get(input: string, getOptions: GetOptions = {}): Promise<FetchedDocument> {
      const first = new URL(input);
      first.hash = '';
      checkPolicy(first);
      if (stopped) throw stopped;
      const cached = readCache(first);
      if (offline) {
        if (!cached) throw new FetchFailed(first.href, 'not in the cache (offline)');
        return document(cached.meta, cached.bytes, false, true);
      }
      await prepare();
      if (stopped) throw stopped;

      let url = first;
      let redirectStatus: number | undefined;
      let forwarded = false;
      // What a message, a stop or a report says for the URL of this hop.
      const named = () => (forwarded || route(url, proxy).proxied ? first.href : url.href);
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        try {
          checkPolicy(url);
        } catch (err) {
          // The first URL passed above, so this is a redirect: the site moved, stop asking it.
          if (err instanceof PolicyError) stop('redirect', named(), redirectStatus);
          throw err;
        }
        await checkRobots(url, named());
        if (hop === 0 && getOptions.immutable && cached) {
          return document(cached.meta, cached.bytes, false, true);
        }
        const headers: Record<string, string> = {};
        // The validators belong to the URL that answered, not to one that redirects to it.
        if (cached && cached.meta.finalUrl === url.href) {
          if (cached.meta.etag) headers['If-None-Match'] = cached.meta.etag;
          if (cached.meta.lastModified) headers['If-Modified-Since'] = cached.meta.lastModified;
        }
        let res: RawResponse;
        try {
          res = await request(url, headers, maxBytes, () => {
            // Another call may have stopped the place while this one waited for its turn.
            if (stopped) throw stopped;
            const held = blocked.get(url.hostname);
            if (held) stop(held.reason, named(), held.status);
            requests++;
          });
        } catch (err) {
          if (!(err instanceof FetchFailed)) throw err;
          throw new FetchFailed(named(), err.detail, err.status);
        }
        const { status } = res;
        if (isChallenge(res)) {
          blocked.set(url.hostname, { reason: 'challenge', status });
          stop('challenge', named(), status);
        }
        if (status === 304 && cached) return document(cached.meta, cached.bytes, false, true);
        const location = res.headers.get('location');
        if (isRedirect(status) && location) {
          redirectStatus = status;
          if (forwarded || res.proxied) {
            forwarded = true;
            const next = forwardedRedirect(location, url, checkPolicy);
            if (!('to' in next)) {
              const detail = next.stop === 'redirect' ? UNNAMED_REDIRECT : undefined;
              stop(next.stop, first.href, status, detail);
            }
            url = next.to;
            continue;
          }
          const to = new URL(location, url);
          to.hash = '';
          if (isLoginRedirect(to)) stop('login', to.href, status);
          url = to;
          continue;
        }
        if (REFUSALS.has(status) || (status === 503 && res.headers.has('retry-after'))) {
          if (status === 429 || status === 503) {
            blocked.set(url.hostname, { reason: 'status', status });
          }
          stop('status', named(), status);
        }
        if (status !== 200) throw new FetchFailed(named(), `HTTP ${status}`, status);
        const meta: CacheMeta = {
          url: first.href,
          finalUrl: url.href,
          sha256: createHash('sha256').update(res.bytes).digest('hex'),
          contentType: res.headers.get('content-type') ?? '',
          etag: res.headers.get('etag') ?? undefined,
          lastModified: res.headers.get('last-modified') ?? undefined,
        };
        const paths = cachePaths(first);
        mkdirSync(paths.dir, { recursive: true });
        writeFileAtomic(paths.body, res.bytes);
        writeJsonAtomic(paths.meta, meta);
        return document(meta, res.bytes, cached?.meta.sha256 !== meta.sha256, false);
      }
      throw new FetchFailed(first.href, 'too many redirects');
    }

    return {
      prepare,
      get,
      report: () => ({
        place: key,
        requests,
        ...(stopped
          ? {
              stopped: {
                reason: stopped.reason,
                url: stopped.url,
                ...(stopped.status === undefined ? {} : { status: stopped.status }),
              },
            }
          : {}),
      }),
    };
  }

  return { place, robots };
}
