import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createFetchSession,
  FetchFailed,
  PlaceStopped,
  PolicyError,
  sniffKind,
  USER_AGENT,
  type FetchSessionOptions,
} from './fetch.ts';
import { renderReachability } from './reachability.ts';
import type { Schedule, SourceConfig } from './source-config.ts';

type Reply = { status?: number; body?: string; headers?: Record<string, string> };
type Route = Reply | ((headers: Record<string, string>) => Reply);

/** A fake set of servers on a fake clock: what was asked for, and when. */
function fakeServer(routes: Record<string, Route>) {
  let time = 0;
  const log: { url: string; at: number; headers: Record<string, string> }[] = [];
  return {
    log,
    urls: () => log.map((r) => r.url),
    now: () => time,
    sleep: async (ms: number) => {
      time += ms;
    },
    fetchImpl: (async (input: string, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      log.push({ url: input, at: time, headers });
      const route = routes[input] ?? { status: 404 };
      const {
        status = 200,
        body = '',
        headers: h,
      } = typeof route === 'function' ? route(headers) : route;
      return new Response(status === 304 ? null : body, { status, headers: h });
    }) as unknown as typeof fetch,
  };
}

const ROBOTS = 'https://a.example.se/robots.txt';
const DOC = 'https://a.example.se/doc';

const config = (
  slug = 'malmo',
  hosts: [string, Schedule][] = [['a.example.se', 'allowed']],
): SourceConfig => ({
  level: 'kommun',
  slug,
  adapter: 'test',
  hosts: hosts.map(([host, schedule]) => ({ host, schedule, reason: 'test', robotsRead: null })),
  start: [`https://${hosts[0]![0]}/`],
});

let cacheDir: string;
beforeEach(() => {
  cacheDir = mkdtempSync(join(tmpdir(), 'local-cache-'));
});
afterEach(() => rmSync(cacheDir, { recursive: true, force: true }));

const session = (server: ReturnType<typeof fakeServer>, extra: Partial<FetchSessionOptions> = {}) =>
  createFetchSession({
    mode: 'scheduled',
    cacheDir,
    env: {},
    fetchImpl: server.fetchImpl,
    now: server.now,
    sleep: server.sleep,
    ...extra,
  });

const stopOf = async (promise: Promise<unknown>) => {
  const err = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(PlaceStopped);
  return err as PlaceStopped;
};

describe('robots.txt', () => {
  it('is read first, and a disallowed path is not requested and stops the place', async () => {
    const server = fakeServer({
      [ROBOTS]: { body: 'User-agent: *\nDisallow: /admin\n' },
      [DOC]: { body: 'ok' },
    });
    const place = session(server).place(config());
    expect((await stopOf(place.get('https://a.example.se/admin/x'))).reason).toBe('robots');
    await stopOf(place.get(DOC));
    expect(server.urls()).toEqual([ROBOTS]);
    expect(place.report().stopped?.reason).toBe('robots');
  });

  it('honours Crawl-delay, else one request a second, per host', async () => {
    const server = fakeServer({
      [ROBOTS]: { body: 'User-agent: *\nCrawl-delay: 30\n' },
      [DOC]: { body: 'ok' },
      'https://b.example.se/x': { body: 'ok' },
    });
    const place = session(server).place(
      config('malmo', [
        ['a.example.se', 'allowed'],
        ['b.example.se', 'allowed'],
      ]),
    );
    await Promise.all([place.get(DOC), place.get(DOC)]);
    // After the first host's calls: the fake clock is shared.
    await place.get('https://b.example.se/x');
    await place.get('https://b.example.se/x');
    const times = (host: string) =>
      server.log.filter((r) => new URL(r.url).host === host).map((r) => r.at);
    const gaps = (at: number[]) => at.slice(1).map((t, i) => t - at[i]!);
    expect(gaps(times('a.example.se'))).toEqual([30_000, 30_000]);
    expect(gaps(times('b.example.se')).at(-1)).toBe(1000);
    expect(server.log.every((r) => r.headers['User-Agent'] === USER_AGENT)).toBe(true);
  });

  it('applies the group naming us over *', async () => {
    const server = fakeServer({
      [ROBOTS]: {
        body: 'User-agent: *\nAllow: /\n\nUser-agent: Brutna-Loften-Tools\nDisallow: /doc\n',
      },
    });
    await stopOf(session(server).place(config()).get(DOC));
  });

  it.each([500, 400])('stops the place when robots.txt answers %d', async (status) => {
    const server = fakeServer({ [ROBOTS]: { status } });
    const err = await stopOf(session(server).place(config()).get(DOC));
    expect(err.reason).toBe('robots-unavailable');
    expect(server.urls()).toEqual([ROBOTS]);
  });

  it('treats 404 as no rules and is asked once per run for all places', async () => {
    const server = fakeServer({ [DOC]: { body: 'ok' } });
    const run = session(server);
    await run.place(config('malmo')).get(DOC);
    await run.place(config('lund')).get(DOC);
    expect(server.urls()).toEqual([ROBOTS, DOC, DOC]);
  });

  it('is checked again on a redirect to another host, which must be configured', async () => {
    const server = fakeServer({
      [DOC]: { status: 302, headers: { location: 'https://b.example.se/private' } },
      'https://b.example.se/robots.txt': { body: 'User-agent: *\nDisallow: /private\n' },
    });
    const both = config('malmo', [
      ['a.example.se', 'allowed'],
      ['b.example.se', 'allowed'],
    ]);
    expect((await stopOf(session(server).place(both).get(DOC))).reason).toBe('robots');
    expect(server.urls()).not.toContain('https://b.example.se/private');
    const alone = session(server).place(config());
    expect((await stopOf(alone.get(DOC))).reason).toBe('redirect');
    expect(alone.report().stopped?.reason).toBe('redirect');
    await stopOf(alone.get('https://a.example.se/other'));
    expect(server.urls()).not.toContain('https://a.example.se/other');
  });

  it.each<[string, string, Schedule | undefined]>([
    ['a host the config marks never', 'b.example.se', 'never'],
    ['an ask-first host in a scheduled run', 'b.example.se', 'ask-first'],
    ['a host the config does not list', 'b.example.se', undefined],
    ['a host on the never list', 'www.skane.se', undefined],
  ])('does not follow its own redirect to %s', async (_, host, schedule) => {
    const server = fakeServer({
      [ROBOTS]: { status: 302, headers: { location: `https://${host}/robots.txt` } },
    });
    const place = session(server).place(
      config('malmo', [
        ['a.example.se', 'allowed'],
        ...(schedule ? [[host, schedule] as [string, Schedule]] : []),
      ]),
    );
    expect((await stopOf(place.get(DOC))).reason).toBe('redirect');
    expect(server.urls()).toEqual([ROBOTS]);
  });

  it('follows its redirect for a place that lists the host, and only for that one', async () => {
    const server = fakeServer({
      [ROBOTS]: { status: 301, headers: { location: 'https://b.example.se/robots.txt' } },
      'https://b.example.se/robots.txt': { body: 'User-agent: *\nDisallow: /admin\n' },
      [DOC]: { body: 'ok' },
    });
    const run = session(server);
    const both: [string, Schedule][] = [
      ['a.example.se', 'allowed'],
      ['b.example.se', 'allowed'],
    ];
    await run.place(config('malmo', both)).get(DOC);
    expect((await stopOf(run.place(config('lund')).get(DOC))).reason).toBe('redirect');
    expect((await stopOf(run.place(config('ystad', both)).get(`${DOC}/../admin`))).reason).toBe(
      'robots',
    );
    expect(server.urls()).toEqual([ROBOTS, 'https://b.example.se/robots.txt', DOC]);
  });

  it('follows its redirect on the same host without a config entry for it', async () => {
    const server = fakeServer({
      [ROBOTS]: { status: 301, headers: { location: '/robots.txt/' } },
    });
    expect(await session(server).robots('https://a.example.se')).toMatchObject({
      outcome: 'none',
      status: 404,
    });
  });

  it('stops the place on a Crawl-delay too long to wait for', async () => {
    const server = fakeServer({ [ROBOTS]: { body: 'User-agent: *\nCrawl-delay: 3000000\n' } });
    expect((await stopOf(session(server).place(config()).get(DOC))).reason).toBe('crawl-delay');
    expect(server.urls()).toEqual([ROBOTS]);
  });
});

describe('refusals', () => {
  it.each([401, 403, 429])('%d stops the place without a retry', async (status) => {
    const server = fakeServer({ [DOC]: { status } });
    const place = session(server).place(config());
    expect(await stopOf(place.get(DOC))).toMatchObject({ reason: 'status', status });
    await stopOf(place.get('https://a.example.se/other'));
    expect(server.urls()).toEqual([ROBOTS, DOC]);
  });

  it('403 on robots.txt stops the place', async () => {
    const server = fakeServer({ [ROBOTS]: { status: 403 } });
    await stopOf(session(server).place(config()).get(DOC));
    expect(server.urls()).toEqual([ROBOTS]);
  });

  it('429 closes the host for other places too; 403 does not', async () => {
    for (const [status, asked] of [
      [429, 1],
      [403, 2],
    ] as const) {
      const server = fakeServer({ [DOC]: { status } });
      const run = session(server);
      await stopOf(run.place(config('malmo')).get(DOC));
      await stopOf(run.place(config('lund')).get(DOC));
      expect(server.urls().filter((u) => u === DOC)).toHaveLength(asked);
    }
  });

  it.each<[string, Reply]>([
    ['a Cloudflare challenge', { status: 503, headers: { 'cf-mitigated': 'challenge' } }],
    ['a CAPTCHA page with status 200', { body: '<!DOCTYPE html><title>Just a moment...</title>' }],
  ])('stops on %s', async (_, reply) => {
    const server = fakeServer({ [DOC]: reply });
    expect((await stopOf(session(server).place(config()).get(DOC))).reason).toBe('challenge');
  });

  it('stops on a redirect to a login without following it', async () => {
    const server = fakeServer({
      [DOC]: { status: 302, headers: { location: '/Account/Login?ReturnUrl=%2Fdoc' } },
    });
    expect((await stopOf(session(server).place(config()).get(DOC))).reason).toBe('login');
    expect(server.urls()).toEqual([ROBOTS, DOC]);
  });

  it('a 500 fails the document only, without a retry', async () => {
    const server = fakeServer({ [DOC]: { status: 500 }, 'https://a.example.se/b': { body: 'ok' } });
    const place = session(server).place(config());
    await expect(place.get(DOC)).rejects.toThrow(FetchFailed);
    await place.get('https://a.example.se/b');
    expect(server.urls().filter((u) => u === DOC)).toHaveLength(1);
  });
});

describe('schedule and never list', () => {
  const askFirst = config('malmo', [['a.example.se', 'ask-first']]);

  it('a scheduled run requests nothing from an ask-first host; a manual one does', async () => {
    const server = fakeServer({ [DOC]: { body: 'ok' } });
    const place = session(server).place(askFirst);
    await place.prepare();
    await expect(place.get(DOC)).rejects.toThrow(/ask-first/);
    expect(server.urls()).toEqual([]);
    await session(server, { mode: 'manual' }).place(askFirst).get(DOC);
    expect(server.urls()).toEqual([ROBOTS, DOC]);
  });

  it('a cron run cannot use the manual mode', () => {
    const server = fakeServer({});
    expect(() =>
      session(server, { mode: 'manual', env: { GITHUB_EVENT_NAME: 'schedule' } }),
    ).toThrow(PolicyError);
  });

  it.each([
    'https://skane.se/x',
    'https://www.skane.se/x',
    'https://WWW.SKANE.SE./x',
    'https://opengov.360online.com/Meetings/REGIONBLEKINGE',
    'https://umea.opengov.360online.com/',
    'https://malmo.vansterpartiet.se/',
    'https://www.svt.se/',
    'https://drive.google.com/uc?id=1',
    'https://drive.google.com/%75c?id=1',
  ])('refuses %s in every mode, even from a config that lists it', async (url) => {
    const server = fakeServer({});
    const listed = config('malmo', [[new URL(url).host, 'allowed']]);
    for (const extra of [
      { mode: 'scheduled' },
      { mode: 'manual' },
      { mode: 'manual', offline: true },
    ] as const) {
      await expect(session(server, extra).place(listed).get(url)).rejects.toThrow(/never fetched/);
    }
    expect(server.urls()).toEqual([]);
  });

  it('refuses a redirect to a never host', async () => {
    const server = fakeServer({
      [DOC]: { status: 301, headers: { location: 'https://www.skane.se/doc' } },
    });
    expect((await stopOf(session(server).place(config()).get(DOC))).reason).toBe('redirect');
    expect(server.urls()).toEqual([ROBOTS, DOC]);
  });

  it('refuses a host the config does not list', async () => {
    const server = fakeServer({});
    await expect(session(server).place(config()).get('https://c.example.se/')).rejects.toThrow(
      PolicyError,
    );
    expect(server.urls()).toEqual([]);
  });
});

describe('cache', () => {
  it('revalidates with the ETag and says whether the bytes changed', async () => {
    let version = 'one';
    const server = fakeServer({
      [DOC]: (h) =>
        h['If-None-Match'] === version
          ? { status: 304 }
          : { body: version, headers: { etag: version } },
    });
    const get = () => session(server).place(config()).get(DOC);
    expect(await get()).toMatchObject({ changed: true, fromCache: false });
    const same = await get();
    expect(same).toMatchObject({ changed: false, fromCache: true });
    expect(same.text()).toBe('one');
    version = 'two';
    expect(await get()).toMatchObject({ changed: true, fromCache: false });
  });

  it('does not request an immutable document again, and reads the cache offline', async () => {
    const server = fakeServer({ [DOC]: { body: '%PDF-1.7' } });
    await session(server).place(config()).get(DOC, { immutable: true });
    const again = await session(server).place(config()).get(DOC, { immutable: true });
    expect(again).toMatchObject({ fromCache: true, kind: 'pdf' });
    expect(server.urls().filter((u) => u === DOC)).toHaveLength(1);
    const before = server.log.length;
    const offline = session(server, { offline: true }).place(config());
    await offline.get(DOC);
    await expect(offline.get('https://a.example.se/b')).rejects.toThrow(/offline/);
    expect(server.log).toHaveLength(before);
  });
});

describe('sniffKind', () => {
  it('goes by the content', () => {
    const kind = (s: string) => sniffKind(Buffer.from(s, 'latin1'));
    expect(kind('PK\x03\x04rest')).toBe('zip');
    expect(kind('%PDF-1.4\n')).toBe('pdf');
    expect(kind('  <!doctype html><html>')).toBe('html');
    expect(kind('[{"a":1}]')).toBe('json');
    expect(kind('hello')).toBe('other');
  });
});

describe('proxy', () => {
  const MALMO = 'malmo.se';
  const PORTAL = 'motenmedborgarportal.malmo.se';
  const KEY = 'test-key';
  const malmo = () =>
    config('malmo', [
      [PORTAL, 'allowed'],
      [MALMO, 'allowed'],
    ]);

  let server: Server | undefined;
  afterEach(() => {
    server?.close();
    server = undefined;
  });

  /** A stand-in for the proxy on loopback, by request path. */
  async function loopback(routes: Record<string, Reply>) {
    const log: { method: string; path: string; headers: IncomingHttpHeaders }[] = [];
    server = createServer((req, res) => {
      log.push({ method: req.method!, path: req.url!, headers: req.headers });
      const { status = 200, body = '', headers = {} } = routes[req.url!] ?? { status: 404 };
      res.writeHead(status, headers).end(body);
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return { log, base, paths: () => log.map((r) => r.path) };
  }

  /** Anything that is not loopback fails the test instead of leaving the machine. */
  const loopbackOnly = (async (input: string, init: RequestInit) => {
    if (new URL(input).hostname !== '127.0.0.1') throw new Error(`not loopback: ${input}`);
    return fetch(input, init);
  }) as typeof fetch;

  const proxied = (base: string, key = KEY) =>
    createFetchSession({
      mode: 'scheduled',
      cacheDir,
      env: { LOCAL_PROXY_URL: `${base}/`, LOCAL_PROXY_KEY: key },
      fetchImpl: loopbackOnly,
      sleep: async () => {},
    });

  it('sends the listed hosts through it with the key, and reports the real URL', async () => {
    const proxy = await loopback({ [`/${MALMO}/a%2Fb?x=1&y=%C3%B6`]: { body: 'ok' } });
    const doc = await proxied(proxy.base).place(malmo()).get(`https://${MALMO}/a%2Fb?x=1&y=%C3%B6`);
    expect(doc.url).toBe(`https://${MALMO}/a%2Fb?x=1&y=%C3%B6`);
    expect(doc.text()).toBe('ok');
    expect(proxy.paths()).toEqual([
      `/${PORTAL}/robots.txt`,
      `/${MALMO}/robots.txt`,
      `/${MALMO}/a%2Fb?x=1&y=%C3%B6`,
    ]);
    for (const { headers } of proxy.log) {
      expect(headers['x-proxy-key']).toBe(KEY);
      expect(headers['user-agent']).toBe(USER_AGENT);
    }
  });

  it("applies the real host's robots.txt", async () => {
    const proxy = await loopback({
      [`/${MALMO}/robots.txt`]: { body: 'User-agent: *\nDisallow: /secret\n' },
    });
    const place = proxied(proxy.base).place(malmo());
    const err = await stopOf(place.get(`https://${MALMO}/secret`));
    expect(err.reason).toBe('robots');
    expect(err.url).toBe(`https://${MALMO}/secret`);
    expect(proxy.paths()).not.toContain(`/${MALMO}/secret`);
  });

  it('resolves a redirect against the real URL and checks it there', async () => {
    const proxy = await loopback({
      [`/${MALMO}/dir/a`]: { status: 302, headers: { location: 'b' } },
      [`/${MALMO}/dir/b`]: {
        status: 301,
        headers: { location: `https://${PORTAL}/c` },
      },
      [`/${PORTAL}/c`]: { body: 'ok' },
      [`/${MALMO}/away`]: { status: 302, headers: { location: 'https://other.example.se/' } },
    });
    const session = proxied(proxy.base);
    const doc = await session.place(malmo()).get(`https://${MALMO}/dir/a`);
    expect(doc.url).toBe(`https://${PORTAL}/c`);

    const err = await stopOf(session.place(malmo()).get(`https://${MALMO}/away`));
    expect(err.reason).toBe('redirect');
    expect(err.url).toBe(`https://${MALMO}/away`);
  });

  const PX = 'https://px.fwd-host.invalid';
  /** Nothing of the forwarding side, of a Location or of its encodings. */
  const LEAKS = /fwd-host|\/portal|rd=|from=|%2e/i;

  const named = (server: ReturnType<typeof fakeServer>) =>
    session(server, { env: { LOCAL_PROXY_URL: PX, LOCAL_PROXY_KEY: KEY } });

  const answers: Record<string, Route> = {
    'not found': { status: 404 },
    refused: { status: 403 },
    'redirected on': { status: 302, headers: { location: '/portal?rd=2' } },
    unreachable: () => {
      throw new Error('fetch failed', { cause: { code: 'ENOTFOUND' } });
    },
  };

  /** What each answer gives when the redirect was followed there. */
  const reached: Record<string, string> = {
    'not found': 'HTTP 404',
    refused: 'status 403',
    'redirected on': 'HTTP 404',
    unreachable: 'ENOTFOUND',
  };

  it.each([
    'https://auth.fwd-host.invalid/portal',
    'https://px%2Efwd-host%2Einvalid/',
    'https://auth.fwd-host.invalid/login?rd=x',
    '/login?rd=https://auth.fwd-host.invalid/',
    '/portal?rd=https://auth.fwd-host.invalid/',
    '/portal?rd=px%2Efwd-host%2Einvalid',
    `http://${MALMO}/?from=auth.fwd-host.invalid`,
    'http://[fwd-host.invalid',
  ])('names only the URL asked for after a forwarded redirect to %s', async (location) => {
    const redirect = { status: 302, headers: { location } };
    for (const [answer, route] of Object.entries(answers)) {
      // Whatever is asked after the redirect, on either way out, gets `route`.
      const targets = URL.canParse(location, `https://${MALMO}/`)
        ? new URL(location, `https://${MALMO}/`)
        : undefined;
      const followed: Record<string, Route> = {};
      if (targets?.host === MALMO) {
        const path = `${targets.pathname}${targets.search}`;
        followed[targets.protocol === 'https:' ? `${PX}/${MALMO}${path}` : targets.href] = route;
      }
      const server = fakeServer({
        ...followed,
        [`${PX}/${MALMO}/doc`]: redirect,
        [`${PX}/${PORTAL}/robots.txt`]: redirect,
      });
      const said: unknown[] = [];
      const failure = (e: unknown) => e as PlaceStopped | FetchFailed;

      const place = named(server).place(config('malmo', [[MALMO, 'allowed']]));
      const err = await place.get(`https://${MALMO}/doc`).then(() => undefined, failure);
      expect(err?.url, answer).toBe(`https://${MALMO}/doc`);
      // A login redirect is never followed.
      if (Object.keys(followed).length && !location.startsWith('/login'))
        expect(err!.message, answer).toContain(reached[answer]);
      said.push(err!.message, err!.url, place.report());

      const result = await named(server).robots(`https://${PORTAL}`);
      expect(result.url, answer).toBe(`https://${PORTAL}/robots.txt`);
      said.push(result);
      said.push(renderReachability([{ origin: result.url, places: [], starts: [], result }]));

      expect(JSON.stringify(said), answer).not.toMatch(LEAKS);
    }
  });

  it('names the URL asked for when robots.txt disallows where a forwarded redirect leads', async () => {
    const server = fakeServer({
      [`${PX}/${MALMO}/robots.txt`]: { body: 'User-agent: *\nDisallow: /portal\n' },
      [`${PX}/${MALMO}/doc`]: {
        status: 302,
        headers: { location: '/portal?rd=auth.fwd-host.invalid' },
      },
    });
    const place = named(server).place(config('malmo', [[MALMO, 'allowed']]));
    const err = await stopOf(place.get(`https://${MALMO}/doc`));
    expect(err.reason).toBe('robots');
    expect(err.url).toBe(`https://${MALMO}/doc`);
    expect(JSON.stringify([err.message, place.report()])).not.toMatch(LEAKS);
  });

  it("tells the proxy's rejection apart from the site's 403", async () => {
    const proxy = await loopback({
      [`/${PORTAL}/robots.txt`]: { status: 403, headers: { 'x-proxy-rejected': '1' } },
    });
    const place = proxied(proxy.base).place(malmo());
    const err = await stopOf(place.get(`https://${MALMO}/doc`));
    expect(err.reason).toBe('robots-unavailable');
    const found = await proxied(proxy.base).robots(`https://${PORTAL}`);
    expect(found.error).toContain('LOCAL_PROXY_KEY');
    expect(found.error).not.toContain(KEY);
  });

  it('is not used, and the key not sent, for other hosts, ports or plain http', async () => {
    const urls = [
      'https://a.example.se/x',
      `https://www.${MALMO}/x`,
      `https://${MALMO}:8443/x`,
      `http://${MALMO}/x`,
    ];
    const server = fakeServer(Object.fromEntries(urls.map((url) => [url, { body: 'ok' }])));
    const place = session(server, {
      env: { LOCAL_PROXY_URL: 'https://proxy.example.se', LOCAL_PROXY_KEY: KEY },
    }).place(
      config(
        'malmo',
        urls.map((url) => [new URL(url).host, 'allowed']),
      ),
    );
    for (const url of urls) await place.get(url).catch(() => {});
    // Each goes out under its own address, without the key.
    for (const url of urls) {
      const sent = server.log.filter((r) => r.url === url);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.headers).not.toHaveProperty('X-Proxy-Key');
    }
  });

  it.each([
    {},
    { LOCAL_PROXY_URL: '', LOCAL_PROXY_KEY: '' },
    { LOCAL_PROXY_URL: 'https://proxy.example.se' },
    { LOCAL_PROXY_KEY: KEY },
  ])('is off unless both variables are set (%o)', async (env) => {
    const server = fakeServer({ [`https://${MALMO}/x`]: { body: 'ok' } });
    await session(server, { env })
      .place(config('malmo', [[MALMO, 'allowed']]))
      .get(`https://${MALMO}/x`);
    expect(server.urls()).toEqual([`https://${MALMO}/robots.txt`, `https://${MALMO}/x`]);
    expect(server.log.some((r) => 'X-Proxy-Key' in r.headers)).toBe(false);
  });

  it.each([
    ['http://proxy.example.se', KEY],
    ['proxy.example.se', KEY],
    ['https://user:pw@proxy.example.se', KEY],
    ['https://proxy.example.se/?a=1', KEY],
    ['https://proxy.example.se', 'two words'],
  ])('refuses the setting %s / %s without quoting the key', (url, key) => {
    const create = () =>
      createFetchSession({
        mode: 'scheduled',
        cacheDir,
        env: { LOCAL_PROXY_URL: url, LOCAL_PROXY_KEY: key },
      });
    expect(create).toThrow(PolicyError);
    expect(create).not.toThrow(new RegExp(key));
  });
});
