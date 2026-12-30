/**
 * Threads of the same commitment across election years, and which of them show a promise made before
 * and not fulfilled (hemsida-gx7d.4). Pure functions.
 */
import type { ManifestoPromise } from './candidates.ts';

export const RELATIONS = ['same', 'variant', 'opposite', 'different'] as const;
export type Relation = (typeof RELATIONS)[number];

export interface ConfirmedPair {
  earlier: string;
  later: string;
  relation: Relation;
  /** The model's doubt that the earlier promise is undelivered (no Riksdag document needed). */
  maybe_delivered: boolean;
  note: string;
}

/** `same` and `variant` are the same commitment; `opposite` and `different` are not. */
export const isMatch = (p: Pick<ConfirmedPair, 'relation'>): boolean =>
  p.relation === 'same' || p.relation === 'variant';

/** Connected components of the matched pairs. */
export function buildThreads(pairs: ConfirmedPair[]): string[][] {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    const p = parent.get(x) ?? x;
    if (p === x) return x;
    const root = find(p);
    parent.set(x, root);
    return root;
  };
  const seen = new Set<string>();
  for (const p of pairs.filter(isMatch)) {
    seen.add(p.earlier);
    seen.add(p.later);
    const [a, b] = [find(p.earlier), find(p.later)];
    if (a !== b) parent.set(a, b);
  }
  const groups = new Map<string, string[]>();
  for (const id of [...seen].sort()) {
    const root = find(id);
    groups.set(root, [...(groups.get(root) ?? []), id]);
  }
  return [...groups.values()].sort((a, b) => (a[0]! < b[0]! ? -1 : 1));
}

/**
 * Verdicts that make an earlier promise a candidate for citation. `expired` only records that the term
 * ended without a decisive verdict, not that the promise failed (docs/data-model.md), so a card may
 * claim no more than that. On a negative promise it proves nothing at all: a kept one ends `expired` too.
 */
export const FAILED = new Set(['expired', 'unfulfilled', 'broken', 'abandoned']);
export const countsAsFailed = (p: Pick<ManifestoPromise, 'verdict' | 'negative'>): boolean =>
  FAILED.has(p.verdict) && !(p.negative && p.verdict === 'expired');
/** Verdicts that mean it was, at least in part: no card. */
export const DELIVERED = new Set(['fulfilled', 'partially_fulfilled']);
/** Types whose delivery leaves a Riksdag document, so `expired` is good evidence. */
const DOCUMENTED_TYPES = new Set(['legislative', 'inquiry']);

export interface Candidate {
  /** The later promise the card would be on. */
  promise: string;
  party: string;
  year: number;
  /** Earlier promises of the thread with a failed verdict: what the card cites. */
  earlier: string[];
  /** `strong`: no check reason applies. Still model-judged: read the pair before showing it. */
  tier: 'strong' | 'check';
  check: string[];
}

/**
 * For each later promise in a thread: an earlier member matched with it directly must have failed, and
 * no earlier member may be delivered. `unassessed`, `no_evidence`, `not_assessable` and `in_progress` never count as failed.
 * `deliveredAgreement` says whether an agreement promise was fulfilled, at least in part. `reviewed`
 * holds the later promises whose citations a reviewer found doubtful.
 */
export function buildCandidates(
  threads: string[][],
  pairs: ConfirmedPair[],
  promises: Map<string, ManifestoPromise>,
  deliveredAgreement: (id: string) => boolean,
  reviewed: ReadonlySet<string> = new Set(),
): Candidate[] {
  const doubtful = new Set(
    pairs.filter((p) => isMatch(p) && p.maybe_delivered).map((p) => p.earlier),
  );
  // What a card cites must have been compared with it: a thread chains promises that never were.
  const direct = new Map(pairs.filter(isMatch).map((p) => [`${p.earlier} ${p.later}`, p.relation]));
  const out: Candidate[] = [];
  for (const thread of threads) {
    const members = thread.map((id) => promises.get(id)!);
    for (const p of members) {
      const before = members.filter((m) => m.year < p.year);
      const failed = before.filter((m) => countsAsFailed(m) && direct.has(`${m.id} ${p.id}`));
      if (!failed.length || before.some((m) => DELIVERED.has(m.verdict))) continue;
      const check: string[] = [];
      if (reviewed.has(p.id)) check.push('reviewed_doubtful');
      if (failed.some((m) => !DOCUMENTED_TYPES.has(m.type))) check.push('type_without_document');
      if (before.some((m) => doubtful.has(m.id))) check.push('maybe_delivered');
      if (before.some((m) => m.agreementPromises.some(deliveredAgreement))) {
        check.push('agreement_promise_delivered');
      }
      if (before.some((m) => m.verdict === 'in_progress')) check.push('earlier_in_progress');
      if (!failed.some((m) => direct.get(`${m.id} ${p.id}`) === 'same')) check.push('variant_only');
      out.push({
        promise: p.id,
        party: p.party,
        year: p.year,
        earlier: failed.map((m) => m.id),
        tier: check.length ? 'check' : 'strong',
        check,
      });
    }
  }
  return out.sort((a, b) => (a.promise < b.promise ? -1 : 1));
}
