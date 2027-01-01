/**
 * Reverse check (hemsida-5l60.19): before a contested decision is shown as having no linked promise,
 * judge it against its closest promises. Which decisions, which promises, and the record of what was
 * checked. Pure except for reading and writing the record file; the run is tools/reverse-check.ts.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { mainPoint } from '../../src/lib/decision-page.ts';
import { checkedUnlinkedSchema, type CheckedUnlinked } from '../../src/schema/decisions-checked.ts';
import { writeJsonAtomic } from './json.ts';
import type { Decision } from './schema.ts';
import { contentWords, stem } from './sfs-law-text.ts';

/** A bill (a proposition) whose main point went to a recorded vote. */
export function isContestedBill(d: Decision): boolean {
  return mainPoint(d)?.method === 'vote' && d.proposals.some((p) => p.kind === 'proposition');
}

/** The contested bills of `terms` with no linked promise, oldest id first. */
export function contestedUnlinked(
  decisions: readonly Decision[],
  linked: ReadonlySet<string>,
  terms: ReadonlySet<string>,
): Decision[] {
  return decisions
    .filter((d) => terms.has(d.term) && isContestedBill(d) && !linked.has(d.id))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export interface RankPromise {
  id: string;
  title: string;
  keywords?: readonly string[];
  committee?: string;
}

/** What a decision says it is about: everything its facts file names. */
export function decisionProfile(d: Decision): string {
  return [
    d.title,
    ...d.proposals.map((p) => p.title),
    ...d.summary,
    ...d.points.map((p) => p.rubrik),
    ...d.laws.map((l) => l.title),
  ]
    .join('\n')
    .toLowerCase();
}

const wordsOf = (text: string): string[] => [...new Set(text.match(/[a-zåäöéü]+/g) ?? [])].sort();

/** Whether a word of the sorted list starts with `prefix`. */
function hasPrefix(words: readonly string[], prefix: string): boolean {
  let lo = 0;
  let hi = words.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (words[mid]! < prefix) lo = mid + 1;
    else hi = mid;
  }
  return words[lo]?.startsWith(prefix) ?? false;
}

/** A term found in the decision's title counts this much more. */
const TITLE_WEIGHT = 1;
/** A word of the promise's title counts this much next to a keyword. */
const TITLE_WORD_WEIGHT = 0.5;
/** Added when the promise belongs to the decision's committee. */
const COMMITTEE_BONUS = 2;

/**
 * For each decision, the `per` promises whose keywords and title words are most specific to it:
 * each one found in the decision's profile counts its rarity among all the decisions' profiles
 * (log N/df), more in the title, plus a bonus for the promise's own committee. A promise with no
 * word in the profile is never proposed. `decisions` is the whole corpus of the term (the rarity
 * base); `targets` those to rank for. `skip` holds `<promise>::<dok_id>` pairs not to propose.
 */
export function rankPromises(
  targets: readonly Decision[],
  decisions: readonly Decision[],
  promises: readonly RankPromise[],
  opts: { per: number; skip?: ReadonlySet<string> },
): Map<string, string[]> {
  const corpus = decisions.map((d) => wordsOf(decisionProfile(d)));
  const idfCache = new Map<string, number>();
  const stemsOf = (phrase: string): string[] => contentWords(phrase).map(stem);
  const inWords = (words: readonly string[], stems: readonly string[]): boolean =>
    stems.every((s) => hasPrefix(words, s));
  const idf = (stems: readonly string[]): number => {
    const key = stems.join(' ');
    let value = idfCache.get(key);
    if (value === undefined) {
      const df = corpus.filter((words) => inWords(words, stems)).length;
      value = Math.log(Math.max(1, corpus.length) / Math.max(1, df));
      idfCache.set(key, value);
    }
    return value;
  };
  const queries = promises.map((p) => {
    const terms = new Map<string, { stems: string[]; weight: number }>();
    const add = (phrase: string, weight: number): void => {
      const stems = stemsOf(phrase);
      const key = stems.join(' ');
      if (stems.length && !terms.has(key)) terms.set(key, { stems, weight });
    };
    for (const k of p.keywords ?? []) add(k, 1);
    for (const w of contentWords(p.title)) add(w, TITLE_WORD_WEIGHT);
    return { promise: p, terms: [...terms.values()] };
  });

  return new Map(
    targets.map((d) => {
      const words = wordsOf(decisionProfile(d));
      const title = wordsOf(d.title.toLowerCase());
      const scored = queries.flatMap(({ promise, terms }) => {
        if (opts.skip?.has(`${promise.id}::${d.dok_id}`)) return [];
        let score = 0;
        for (const { stems, weight } of terms) {
          if (!inWords(words, stems)) continue;
          score += weight * idf(stems) * (inWords(title, stems) ? 1 + TITLE_WEIGHT : 1);
        }
        if (score === 0) return [];
        if (promise.committee === d.committee) score += COMMITTEE_BONUS;
        return [{ id: promise.id, score }];
      });
      scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
      return [d.id, scored.slice(0, opts.per).map((s) => s.id)];
    }),
  );
}

export const checkedPath = (root: string, term: string): string =>
  resolve(root, 'src/data', term, 'decisions-checked-unlinked.json');

export function loadChecked(root: string, term: string): CheckedUnlinked {
  const path = checkedPath(root, term);
  return existsSync(path)
    ? checkedUnlinkedSchema.parse(JSON.parse(readFileSync(path, 'utf8')))
    : [];
}

/** The record with `entries` added or replaced, without the linked ones, sorted by id. */
export function updateChecked(
  record: CheckedUnlinked,
  entries: CheckedUnlinked,
  linked: ReadonlySet<string>,
): CheckedUnlinked {
  const byId = new Map([...record, ...entries].map((e) => [e.id, e]));
  return [...byId.values()]
    .filter((e) => !linked.has(e.id))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Drops the entries of decisions that have got a linked promise from every term's record file, so
 * the record never contradicts the evidence. Returns the repo-relative paths it rewrote. Every
 * automated writer of promise evidence or decision files calls this before it commits.
 */
export function pruneChecked(root: string, linked: ReadonlySet<string>): string[] {
  const data = resolve(root, 'src/data');
  const changed: string[] = [];
  for (const term of readdirSync(data).filter((n) => /^\d{4}-\d{4}$/.test(n))) {
    const record = loadChecked(root, term);
    const next = updateChecked(record, [], linked);
    if (next.length === record.length) continue;
    writeJsonAtomic(checkedPath(root, term), next);
    changed.push(`src/data/${term}/decisions-checked-unlinked.json`);
  }
  return changed;
}
