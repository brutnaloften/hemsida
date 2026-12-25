/**
 * Entry point: wires the real GitHub App client, Turnstile siteverify, the Durable Object and the
 * Cache API into `./app.ts`. See `worker/README.md` for configuration and deployment.
 */
import catalogJson from './generated/catalog.json';
import { createApp, type Config, type StatusCache } from './app.ts';
import { newReplyToken } from './crypto.ts';
import { createGitHubApi } from './github.ts';
import { parseWebBotLogin } from '../../tools/lib/submission/web-author.ts';
import {
  runStoreOp,
  SubmissionStoreLogic,
  type KvStorage,
  type StoreClient,
  type StoreOp,
} from './store.ts';
import { createTurnstileVerifier } from './turnstile.ts';

export interface Env {
  SUBMISSION_STORE: DurableObjectNamespace;
  // Secrets (wrangler secret put).
  GITHUB_APP_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  GITHUB_INSTALLATION_ID?: string;
  TURNSTILE_SECRET?: string;
  IP_HASH_KEY?: string;
  // Plain variables (wrangler.jsonc "vars").
  SUBMISSIONS_OPEN?: string;
  ALLOWED_ORIGIN?: string;
  GITHUB_REPO?: string;
  WEB_BOT_LOGIN?: string;
  TURNSTILE_HOSTNAME?: string;
  TURNSTILE_ACTION?: string;
  GLOBAL_DAILY_LIMIT?: string;
  IP_DAILY_LIMIT?: string;
  IP_MINUTE_LIMIT?: string;
}

function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export function configFromEnv(env: Env): Config & { repo: string } {
  const webBotLogin = parseWebBotLogin(env.WEB_BOT_LOGIN);
  const repo = env.GITHUB_REPO ?? '';
  const configured = Boolean(
    env.GITHUB_APP_ID &&
    env.GITHUB_APP_PRIVATE_KEY &&
    env.GITHUB_INSTALLATION_ID &&
    env.TURNSTILE_SECRET &&
    env.IP_HASH_KEY &&
    env.IP_HASH_KEY.length >= 32 &&
    env.ALLOWED_ORIGIN &&
    env.TURNSTILE_HOSTNAME &&
    webBotLogin &&
    /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo),
  );
  return {
    configured,
    open: configured && env.SUBMISSIONS_OPEN === 'true',
    allowedOrigin: env.ALLOWED_ORIGIN ?? '',
    webBotLogin: webBotLogin ?? '',
    ipHashKey: env.IP_HASH_KEY ?? '',
    repo,
    limits: {
      globalPerDay: positiveInt(env.GLOBAL_DAILY_LIMIT, 20),
      perIpPerDay: positiveInt(env.IP_DAILY_LIMIT, 5),
      perIpPerMinute: positiveInt(env.IP_MINUTE_LIMIT, 3),
    },
  };
}

const catalog = {
  promiseIds: new Set<string>(catalogJson.promiseIds),
  sourceIds: new Set<string>(catalogJson.sourceIds),
};

function durableStore(env: Env): StoreClient {
  const stub = env.SUBMISSION_STORE.get(env.SUBMISSION_STORE.idFromName('global'));
  return async <T>(msg: StoreOp) => {
    const res = await stub.fetch('https://store.invalid/op', {
      method: 'POST',
      body: JSON.stringify(msg),
    });
    if (!res.ok) throw new Error('store operation failed');
    return (await res.json()) as T;
  };
}

function cfCache(): StatusCache {
  const cache = (caches as unknown as { default: Cache }).default;
  return {
    match: (key) => cache.match(key),
    put: (key, response) => cache.put(key, response),
    delete: (key) => cache.delete(key),
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const config = configFromEnv(env);
    const app = createApp({
      config,
      github: createGitHubApi({
        appId: env.GITHUB_APP_ID ?? '',
        privateKeyPem: env.GITHUB_APP_PRIVATE_KEY ?? '',
        installationId: env.GITHUB_INSTALLATION_ID ?? '',
        repo: config.repo,
      }),
      store: durableStore(env),
      verifyTurnstile: createTurnstileVerifier(env.TURNSTILE_SECRET ?? '', {
        hostname: env.TURNSTILE_HOSTNAME ?? '',
        action: env.TURNSTILE_ACTION ?? 'submit',
      }),
      catalog,
      now: Date.now,
      newToken: newReplyToken,
      cache: cfCache(),
    });
    return app(request);
  },
} satisfies ExportedHandler<Env>;

const DAY_MS = 86_400_000;

/**
 * The quota and reply-link store: one instance (`idFromName('global')`), SQLite-backed (the only
 * kind on the Workers Free plan), spoken to over plain fetch with `./store.ts`'s `StoreOp`
 * messages. A daily alarm deletes what has outlived its use.
 */
export class SubmissionStore {
  private readonly state: DurableObjectState;
  private readonly logic: SubmissionStoreLogic;

  constructor(state: DurableObjectState) {
    this.state = state;
    this.logic = new SubmissionStoreLogic(state.storage as unknown as KvStorage);
  }

  async fetch(request: Request): Promise<Response> {
    if ((await this.state.storage.getAlarm()) === null) {
      await this.state.storage.setAlarm(Date.now() + DAY_MS);
    }
    const msg = (await request.json()) as StoreOp;
    const result = await runStoreOp(this.logic, msg);
    return Response.json(result ?? null);
  }

  async alarm(): Promise<void> {
    await this.logic.purge(Date.now());
    await this.state.storage.setAlarm(Date.now() + DAY_MS);
  }
}
