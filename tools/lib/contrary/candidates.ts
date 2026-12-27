/**
 * Contrary-decision candidates (hemsida-fu6g): which promises a Riksdag decision may go against.
 *
 * The link judge only ever asks "does this document deliver this promise?", so a decision that
 * counts toward one promise is never tested against the same party's other promises on the topic,
 * where it may be the opposite. The motivating case: Bet. 2026/27:KU9 and SFS 2026:1894 (the
 * abortion right in the constitution, with the opening to restrict it for foreign citizens) were
 * linked to C's promise to protect the abortion right, while C's promise to tear that opening up got
 * only Bet. 2026/27:SoU3 and stayed `unassessed`.
 *
 * Pure: the caller passes the promises (head and, for "new" decisions, base). A candidate is only a
 * question for the stricter contrary judge (`./judge.ts`); nothing here sets a verdict.
 *
 * A decision is a `bet` or `sfs` evidence entry. It is a candidate against a target promise when:
 * - the target shares a party with the promise the decision is on (or is that promise itself, when
 *   the decision is already tagged `contradicts` there);
 * - the two are on the same topic: they share another Riksdag document, or two keywords (case-folded,
 *   either one a prefix of the other, at least 4 characters; one shared keyword such as "grundlag"
 *   alone pulls in every constitutional promise of the party);
 * - the target does not already carry the document as support (`full`/`partial`);
 * - the target is open: `unassessed`, `no_evidence` or `in_progress`, set by a model run or still
 *   unassessed (a hand-set verdict is never touched), and not a `budget` promise (judged by the
 *   budget flow);
 * - for a law, the target has a government or support party: government acts never break an
 *   opposition-only promise, which only the party's own vote on a betänkande can.
 */
import type { PromiseRecord, RiksdagEvidence } from '../schema.ts';
import { isRiksdagEvidence } from '../schema.ts';

export const DECISION_KINDS: ReadonlySet<string> = new Set(['bet', 'sfs']);
/** Verdicts the contrary judge may replace with `broken`. */
export const OPEN_VERDICTS: ReadonlySet<string> = new Set([
  'unassessed',
  'no_evidence',
  'in_progress',
]);
const MIN_KEYWORD_LENGTH = 4;

export interface Decision {
  /** The promise whose evidence holds the decision. */
  sourceId: string;
  entry: RiksdagEvidence;
}

export interface CandidateDecision {
  entry: RiksdagEvidence;
  /** Promises the decision was found on (sorted). */
  sourceIds: string[];
  /** Why the target is on the same topic, e.g. "shared document HE01SoU3", "keyword abort". */
  overlap: string[];
}

export interface ContraryTarget {
  promise: PromiseRecord;
  decisions: CandidateDecision[];
}

const supporting = (e: RiksdagEvidence) => e.relevance !== 'contradicts';

/**
 * The bet and sfs entries of `head` promises that are not on the same promise in `base` (by
 * dok_id). A promise missing from `base` contributes all of them. `base` undefined = every entry.
 */
export function newDecisions(
  head: readonly PromiseRecord[],
  base?: ReadonlyMap<string, PromiseRecord | undefined>,
): Decision[] {
  const out: Decision[] = [];
  for (const p of head) {
    const before = base?.get(p.id);
    const known = new Set(
      base && before ? before.evidence.filter(isRiksdagEvidence).map((e) => e.dok_id) : [],
    );
    for (const e of p.evidence.filter(isRiksdagEvidence)) {
      if (!DECISION_KINDS.has(e.kind)) continue;
      if (base && known.has(e.dok_id)) continue;
      out.push({ sourceId: p.id, entry: e });
    }
  }
  return out;
}

const fold = (s: string) => s.trim().toLocaleLowerCase('sv');

/** Keywords of `a` and `b` that match (equal, or one a prefix of the other), as "keyword <a's>". */
export function sharedKeywords(a: readonly string[], b: readonly string[]): string[] {
  const left = [...new Set(a.map(fold))].filter((k) => k.length >= MIN_KEYWORD_LENGTH);
  const right = [...new Set(b.map(fold))].filter((k) => k.length >= MIN_KEYWORD_LENGTH);
  return left.filter((k) => right.some((r) => r.startsWith(k) || k.startsWith(r)));
}

/**
 * Why `a` and `b` are on the same topic (empty = not): a shared Riksdag document other than
 * `exceptDokId` (the decision itself), or at least two shared keywords.
 */
export function topicOverlap(a: PromiseRecord, b: PromiseRecord, exceptDokId?: string): string[] {
  const docs = (p: PromiseRecord) =>
    new Set(
      p.evidence
        .filter(isRiksdagEvidence)
        .map((e) => e.dok_id)
        .filter((d) => d !== exceptDokId),
    );
  const theirs = docs(b);
  const shared = [...docs(a)].filter((d) => theirs.has(d)).sort();
  const keywords = sharedKeywords(a.keywords, b.keywords);
  if (shared.length === 0 && keywords.length < 2) return [];
  return [...shared.map((d) => `shared document ${d}`), ...keywords.map((k) => `keyword ${k}`)];
}

const hasGoverningParty = (p: PromiseRecord) =>
  Object.values(p.roles).some((r) => r === 'government' || r === 'support');

/** Whether the contrary judge may set `broken` on `p` at all. */
export function isOpenTarget(p: PromiseRecord): boolean {
  if (p.type === 'budget') return false;
  if (!OPEN_VERDICTS.has(p.verdict.value)) return false;
  return p.verdict.value === 'unassessed' || p.verdict.assessedBy === 'ai';
}

/**
 * Every target with the decisions to test against it, most overlap first, then by id; each target's
 * decisions newest first. `maxTargets` caps the list (the rest is reported by the caller, never
 * dropped silently); `maxDecisionsPerTarget` caps each request.
 */
export function findContraryCandidates(
  promises: readonly PromiseRecord[],
  decisions: readonly Decision[],
  opts: { maxDecisionsPerTarget?: number } = {},
): ContraryTarget[] {
  const maxDecisions = opts.maxDecisionsPerTarget ?? 4;
  const byId = new Map(promises.map((p) => [p.id, p]));
  const targets = new Map<string, Map<string, CandidateDecision>>();
  const add = (target: PromiseRecord, d: Decision, overlap: string[]) => {
    let docs = targets.get(target.id);
    if (!docs) targets.set(target.id, (docs = new Map()));
    const seen = docs.get(d.entry.dok_id);
    if (seen) {
      if (!seen.sourceIds.includes(d.sourceId))
        seen.sourceIds = [...seen.sourceIds, d.sourceId].sort();
      seen.overlap = [...new Set([...seen.overlap, ...overlap])].sort();
      return;
    }
    docs.set(d.entry.dok_id, {
      entry: d.entry,
      sourceIds: [d.sourceId],
      overlap: [...overlap].sort(),
    });
  };

  for (const d of decisions) {
    const source = byId.get(d.sourceId);
    if (!source) continue;
    for (const target of promises) {
      if (!isOpenTarget(target) || target.term !== source.term) continue;
      if (d.entry.kind === 'sfs' && !hasGoverningParty(target)) continue;
      const own = target.evidence
        .filter(isRiksdagEvidence)
        .find((e) => e.dok_id === d.entry.dok_id);
      if (own && supporting(own)) continue;
      if (target.id === source.id) {
        // The decision already sits on this promise as `contradicts`: is it the contrary act?
        if (d.entry.relevance === 'contradicts') add(target, d, ['tagged contradicts']);
        continue;
      }
      if (!target.parties.some((x) => source.parties.includes(x))) continue;
      const overlap = topicOverlap(source, target, d.entry.dok_id);
      if (overlap.length > 0) add(target, d, overlap);
    }
  }

  return [...targets.entries()]
    .map(([id, docs]) => ({
      promise: byId.get(id)!,
      decisions: [...docs.values()]
        .sort(
          (a, b) =>
            b.entry.date.localeCompare(a.entry.date) ||
            a.entry.dok_id.localeCompare(b.entry.dok_id),
        )
        .slice(0, maxDecisions),
    }))
    .sort(
      (a, b) =>
        Math.max(...b.decisions.map((d) => d.overlap.length)) -
          Math.max(...a.decisions.map((d) => d.overlap.length)) ||
        a.promise.id.localeCompare(b.promise.id),
    );
}
