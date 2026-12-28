/**
 * The Worker's only state: one SQLite-backed Durable Object (docs/design/submission-flow.md,
 * section 4.3, "Daily quotas"). It holds
 *
 *  - quota counters: per IP hash per minute (`burst:`), per IP hash per UTC day (`ipday:`) and in
 *    total per UTC day (`global:`). Exact across Cloudflare locations, unlike the rate-limit
 *    binding, which is approximate and per location;
 *  - used Turnstile tokens (`tt:`, by hash), because siteverify's own reuse detection is only
 *    eventually consistent;
 *  - recently filed submissions (`dup:`, by hash of the rendered body) for the 10-minute
 *    duplicate check;
 *  - reply-link records (`tok:`, keyed by a hash of the token, never the token) and a small
 *    per-issue index (`iss:`) of every issue the Worker filed, and which of them was withdrawn or
 *    superseded by a follow-up.
 *
 * Nothing here is personal data in clear: IPs arrive as a keyed, daily-rotated HMAC, tokens as a
 * hash, submissions as a hash. Counters, used-token and duplicate entries are deleted within three
 * days by the alarm (they are kept for two, and the alarm runs once a day); reply records and the index after `REPLY_RECORD_DAYS`.
 *
 * `SubmissionStoreLogic` is pure over a minimal key-value interface (the Durable Object storage
 * API matches it), so the tests run it on a `Map`. A Durable Object runs one request at a time
 * for storage purposes (input gates), and no method here awaits anything but storage, so each
 * method is atomic.
 */

export interface KvStorage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
  list<T>(options: { prefix: string }): Promise<Map<string, T>>;
}

export interface Limits {
  perIpPerMinute: number;
  perIpPerDay: number;
  globalPerDay: number;
}

export interface Reservation {
  day: string;
  minute: string;
  ipHash: string;
  dupHash: string;
}

export type ReserveResult =
  | { ok: true; reservation: Reservation }
  | {
      ok: false;
      error: 'turnstile_reused' | 'rate_limited' | 'ip_daily_limit' | 'daily_limit' | 'duplicate';
    };

export type SubmissionKind = 'evidence' | 'promise';
export type FollowupKind = 'reply' | 'retry';

export interface ReplyRecord {
  /** Every issue filed for this submission, oldest first; the last one is current. */
  issues: number[];
  kind: SubmissionKind;
  replies: number;
  retries: number;
  /** A follow-up in flight (set by `beginFollowup`), so two parallel calls cannot both pass. */
  pending: { kind: FollowupKind; at: number } | null;
  withdrawn: boolean;
  createdAt: number;
  expiresAt: number;
}

export interface IssueInfo {
  /** The Worker filed this issue itself. `GET /status` answers only for these, without asking
   * GitHub about any other number (so walking issue numbers cannot drain the App's rate limit). */
  known?: boolean;
  supersededBy?: number;
  withdrawn?: boolean;
  expiresAt: number;
}

/** Follow-ups allowed per submission (owner decision on hemsida-pbqx). */
export const MAX_REPLIES = 2;
/** Retries of a submission deferred by the daily budget (hemsida-aco0). */
export const MAX_RETRIES = 2;

/** How long the reply link keeps working, and the per-issue index is kept. */
export const REPLY_RECORD_DAYS = 365;
const DAY_MS = 86_400_000;
const DUPLICATE_WINDOW_MS = 10 * 60_000;
const SHORT_RETENTION_MS = 2 * DAY_MS;
const PENDING_TIMEOUT_MS = 2 * 60_000;

export function utcDay(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function utcMinute(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 16);
}

interface Stamped {
  at: number;
}

export class SubmissionStoreLogic {
  private readonly kv: KvStorage;
  constructor(kv: KvStorage) {
    this.kv = kv;
  }

  private async count(key: string): Promise<number> {
    return (await this.kv.get<number>(key)) ?? 0;
  }

  private async bump(key: string, by: number): Promise<void> {
    const next = (await this.count(key)) + by;
    if (next <= 0) await this.kv.delete(key);
    else await this.kv.put(key, next);
  }

  /**
   * Checks every limit and, only if all pass, records the use. Order: a replayed Turnstile token
   * first (cheapest to explain), then the per-IP limits, then the global one, then duplicates.
   */
  async reserve(input: {
    nowMs: number;
    ipHash: string;
    turnstileHash: string;
    dupHash: string;
    limits: Limits;
  }): Promise<ReserveResult> {
    const { nowMs, ipHash, turnstileHash, dupHash, limits } = input;
    const day = utcDay(nowMs);
    const minute = utcMinute(nowMs);
    const ttKey = `tt:${turnstileHash}`;
    if ((await this.kv.get<Stamped>(ttKey)) !== undefined) {
      return { ok: false, error: 'turnstile_reused' };
    }
    const burstKey = `burst:${minute}:${ipHash}`;
    const ipDayKey = `ipday:${day}:${ipHash}`;
    const globalKey = `global:${day}`;
    if ((await this.count(burstKey)) >= limits.perIpPerMinute) {
      return { ok: false, error: 'rate_limited' };
    }
    if ((await this.count(ipDayKey)) >= limits.perIpPerDay) {
      return { ok: false, error: 'ip_daily_limit' };
    }
    if ((await this.count(globalKey)) >= limits.globalPerDay) {
      return { ok: false, error: 'daily_limit' };
    }
    const dupKey = `dup:${dupHash}`;
    const dup = await this.kv.get<Stamped>(dupKey);
    if (dup !== undefined && nowMs - dup.at < DUPLICATE_WINDOW_MS) {
      return { ok: false, error: 'duplicate' };
    }
    // The Turnstile token is spent even if a later step fails: a token is single-use by design.
    await this.kv.put<Stamped>(ttKey, { at: nowMs });
    await this.bump(burstKey, 1);
    await this.bump(ipDayKey, 1);
    await this.bump(globalKey, 1);
    await this.kv.put<Stamped>(dupKey, { at: nowMs });
    return { ok: true, reservation: { day, minute, ipHash, dupHash } };
  }

  /** Gives the quota back when GitHub refused to create the issue. The Turnstile token stays
   * spent. */
  async release(r: Reservation): Promise<void> {
    await this.bump(`burst:${r.minute}:${r.ipHash}`, -1);
    await this.bump(`ipday:${r.day}:${r.ipHash}`, -1);
    await this.bump(`global:${r.day}`, -1);
    await this.kv.delete(`dup:${r.dupHash}`);
  }

  async createReplyRecord(input: {
    tokenKey: string;
    issue: number;
    kind: SubmissionKind;
    nowMs: number;
  }): Promise<void> {
    const record: ReplyRecord = {
      issues: [input.issue],
      kind: input.kind,
      replies: 0,
      retries: 0,
      pending: null,
      withdrawn: false,
      createdAt: input.nowMs,
      expiresAt: input.nowMs + REPLY_RECORD_DAYS * DAY_MS,
    };
    await this.kv.put(`tok:${input.tokenKey}`, record);
    // Also here, not only in `registerIssue`: a reply link must never point at an issue the status
    // index does not know, even if the separate registration call failed.
    await this.setIssueInfo(input.issue, { known: true }, input.nowMs);
  }

  async getReplyRecord(tokenKey: string, nowMs: number): Promise<ReplyRecord | null> {
    const record = await this.kv.get<ReplyRecord>(`tok:${tokenKey}`);
    if (record === undefined) return null;
    if (record.expiresAt <= nowMs) {
      await this.kv.delete(`tok:${tokenKey}`);
      return null;
    }
    return record;
  }

  /**
   * Claims one follow-up of `kind` for the record. Refuses while another follow-up is in flight
   * (unless it has hung for `PENDING_TIMEOUT_MS`) and once the per-kind maximum is used up. The
   * count is taken now and given back by `abortFollowup` if the follow-up issue is never filed.
   */
  async beginFollowup(input: {
    tokenKey: string;
    kind: FollowupKind;
    nowMs: number;
  }): Promise<'ok' | 'not_found' | 'busy' | 'limit' | 'withdrawn'> {
    const key = `tok:${input.tokenKey}`;
    const record = await this.getReplyRecord(input.tokenKey, input.nowMs);
    if (!record) return 'not_found';
    if (record.withdrawn) return 'withdrawn';
    if (record.pending && input.nowMs - record.pending.at < PENDING_TIMEOUT_MS) return 'busy';
    if (input.kind === 'reply' && record.replies >= MAX_REPLIES) return 'limit';
    if (input.kind === 'retry' && record.retries >= MAX_RETRIES) return 'limit';
    if (input.kind === 'reply') record.replies++;
    else record.retries++;
    record.pending = { kind: input.kind, at: input.nowMs };
    await this.kv.put(key, record);
    return 'ok';
  }

  async abortFollowup(input: { tokenKey: string; kind: FollowupKind; nowMs: number }) {
    const record = await this.getReplyRecord(input.tokenKey, input.nowMs);
    if (!record) return;
    if (input.kind === 'reply') record.replies = Math.max(0, record.replies - 1);
    else record.retries = Math.max(0, record.retries - 1);
    record.pending = null;
    await this.kv.put(`tok:${input.tokenKey}`, record);
  }

  async completeFollowup(input: {
    tokenKey: string;
    previousIssue: number;
    newIssue: number;
    nowMs: number;
  }): Promise<void> {
    const record = await this.getReplyRecord(input.tokenKey, input.nowMs);
    if (!record) return;
    record.issues.push(input.newIssue);
    record.pending = null;
    await this.kv.put(`tok:${input.tokenKey}`, record);
    await this.setIssueInfo(input.previousIssue, { supersededBy: input.newIssue }, input.nowMs);
    await this.setIssueInfo(input.newIssue, { known: true }, input.nowMs);
  }

  /** Records that the Worker filed `issue` (`IssueInfo.known`). */
  async registerIssue(input: { issue: number; nowMs: number }): Promise<void> {
    await this.setIssueInfo(input.issue, { known: true }, input.nowMs);
  }

  async markWithdrawn(input: { tokenKey: string; nowMs: number }): Promise<number[]> {
    const record = await this.getReplyRecord(input.tokenKey, input.nowMs);
    if (!record) return [];
    record.withdrawn = true;
    record.pending = null;
    await this.kv.put(`tok:${input.tokenKey}`, record);
    for (const n of record.issues) await this.setIssueInfo(n, { withdrawn: true }, input.nowMs);
    return record.issues;
  }

  private async setIssueInfo(
    issue: number,
    patch: Omit<IssueInfo, 'expiresAt'>,
    nowMs: number,
  ): Promise<void> {
    const key = `iss:${issue}`;
    const existing = await this.kv.get<IssueInfo>(key);
    await this.kv.put<IssueInfo>(key, {
      ...existing,
      ...patch,
      expiresAt: nowMs + REPLY_RECORD_DAYS * DAY_MS,
    });
  }

  async getIssueInfo(issue: number, nowMs: number): Promise<IssueInfo | null> {
    const info = await this.kv.get<IssueInfo>(`iss:${issue}`);
    if (info === undefined || info.expiresAt <= nowMs) return null;
    return info;
  }

  /** Deletes what has outlived its use. Run daily by the Durable Object's alarm. */
  async purge(nowMs: number): Promise<number> {
    let deleted = 0;
    const today = utcDay(nowMs);
    const yesterday = utcDay(nowMs - DAY_MS);
    const keepDays = new Set([today, yesterday]);
    for (const prefix of ['burst:', 'ipday:', 'global:']) {
      for (const key of (await this.kv.list<number>({ prefix })).keys()) {
        const day = key.slice(prefix.length, prefix.length + 10);
        if (!keepDays.has(day)) {
          await this.kv.delete(key);
          deleted++;
        }
      }
    }
    for (const prefix of ['tt:', 'dup:']) {
      for (const [key, value] of await this.kv.list<Stamped>({ prefix })) {
        if (nowMs - value.at >= SHORT_RETENTION_MS) {
          await this.kv.delete(key);
          deleted++;
        }
      }
    }
    for (const prefix of ['tok:', 'iss:']) {
      for (const [key, value] of await this.kv.list<{ expiresAt: number }>({ prefix })) {
        if (value.expiresAt <= nowMs) {
          await this.kv.delete(key);
          deleted++;
        }
      }
    }
    return deleted;
  }
}

// ---------------------------------------------------------------------------
// Wire protocol between the Worker and the Durable Object (plain fetch, JSON)
// ---------------------------------------------------------------------------

export type StoreOp =
  | { op: 'reserve'; args: Parameters<SubmissionStoreLogic['reserve']>[0] }
  | { op: 'release'; args: Reservation }
  | { op: 'createReplyRecord'; args: Parameters<SubmissionStoreLogic['createReplyRecord']>[0] }
  | { op: 'getReplyRecord'; args: { tokenKey: string; nowMs: number } }
  | { op: 'beginFollowup'; args: Parameters<SubmissionStoreLogic['beginFollowup']>[0] }
  | { op: 'abortFollowup'; args: Parameters<SubmissionStoreLogic['abortFollowup']>[0] }
  | { op: 'completeFollowup'; args: Parameters<SubmissionStoreLogic['completeFollowup']>[0] }
  | { op: 'markWithdrawn'; args: Parameters<SubmissionStoreLogic['markWithdrawn']>[0] }
  | { op: 'registerIssue'; args: Parameters<SubmissionStoreLogic['registerIssue']>[0] }
  | { op: 'getIssueInfo'; args: { issue: number; nowMs: number } };

/** Runs one operation against the logic. Used by the Durable Object and by the in-memory store
 * the tests use, so both speak exactly the same protocol. */
export async function runStoreOp(logic: SubmissionStoreLogic, msg: StoreOp): Promise<unknown> {
  switch (msg.op) {
    case 'reserve':
      return logic.reserve(msg.args);
    case 'release':
      return logic.release(msg.args);
    case 'createReplyRecord':
      return logic.createReplyRecord(msg.args);
    case 'getReplyRecord':
      return logic.getReplyRecord(msg.args.tokenKey, msg.args.nowMs);
    case 'beginFollowup':
      return logic.beginFollowup(msg.args);
    case 'abortFollowup':
      return logic.abortFollowup(msg.args);
    case 'completeFollowup':
      return logic.completeFollowup(msg.args);
    case 'markWithdrawn':
      return logic.markWithdrawn(msg.args);
    case 'registerIssue':
      return logic.registerIssue(msg.args);
    case 'getIssueInfo':
      return logic.getIssueInfo(msg.args.issue, msg.args.nowMs);
  }
}

/** What the request handlers see: the logic's methods, possibly across a Durable Object hop. */
export type StoreClient = <T>(msg: StoreOp) => Promise<T>;

/** A Map-backed `KvStorage`, for the tests and for local reasoning. */
export class MemoryKv implements KvStorage {
  readonly map = new Map<string, unknown>();
  async get<T>(key: string) {
    const v = this.map.get(key);
    return v === undefined ? undefined : (structuredClone(v) as T);
  }
  async put<T>(key: string, value: T) {
    this.map.set(key, structuredClone(value));
  }
  async delete(key: string) {
    return this.map.delete(key);
  }
  async list<T>(options: { prefix: string }) {
    const out = new Map<string, T>();
    for (const [k, v] of [...this.map.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      if (k.startsWith(options.prefix)) out.set(k, structuredClone(v) as T);
    }
    return out;
  }
}
