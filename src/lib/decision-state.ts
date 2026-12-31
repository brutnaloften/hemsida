/**
 * Whether a decision still applies, and which later decisions change the same law. Deterministic,
 * from the laws in the decision files (docs/data-model.md, "Later decisions and repealed acts").
 * A wrong "no longer applies" or a wrong link is a false public claim, so anything unclear leaves
 * the decision as it is. Plain Node loads this too (tools/lib/invariants.ts): type imports only.
 */
import type { Decision } from '../schema/decision.ts';

type Law = Decision['laws'][number];

/** The provisions an Omfattning names: `kap:§` keys, whole chapters, or the whole act. */
export interface Provisions {
  all: boolean;
  sections: Set<string>;
  chapters: Set<string>;
}

const none = (): Provisions => ({ all: false, sections: new Set(), chapters: new Set() });

/** `bil.`, `N kap.`, `§`, or a number (`17 a`, `3-5`). */
const TOKEN =
  /bil(?:\.|agan?|agorna)?(?:\s*(\d+))?|§§?|kap\b\.?|(\d+)(?:\s?([a-z])(?![a-zåäö]))?(?:\s*[-–]\s*(\d+)(?![\d a-z]*kap))?/g;

/**
 * The provisions of an Omfattning (`ändr. 1 kap. 2, 3 §§; nya 5 a §, rubr. närmast före 5 a §`).
 * Headings, transitional provisions and references to other acts are not provisions.
 */
export function parseOmfattning(omfattning: string): Provisions {
  const out = none();
  if (/^\s*upph\.?\s*$/i.test(omfattning)) return { ...out, all: true };
  if (/utgår/i.test(omfattning)) return out;
  for (const segment of omfattning.split(';')) {
    const text = segment
      .replace(/författningsrubr\.?|kapitelrubr\.?/gi, '')
      // Everything after "rubr." lists headings.
      .replace(/rubr(?:\.|ik(?:en|erna)?)?(?![a-zåäö]).*$/i, '')
      // "p 3 ikrafttr.- och övergångsbest. till 2014:481", "punkt 2 i ikraftträdande- och ...".
      .replace(
        /(?:\b(?:p|punkt(?:en|erna)?)\b\.?[^;§]*?)?(?:ikraft[a-zåäö.]*\s*-?\s*och\s+)?övergångsbest\.?(?:\s*till)?/gi,
        '',
      )
      .replace(/\d{4}:\d+/g, '');
    let chapter = '';
    let pending: string[] = [];
    const flush = () => {
      for (const p of pending) out.sections.add(`${chapter}:${p}`);
      pending = [];
    };
    for (const m of text.matchAll(TOKEN)) {
      const [token, annex, number, letter, to] = m;
      if (token.startsWith('bil')) out.sections.add(`:bil${annex ?? ''}`);
      else if (token.startsWith('§')) flush();
      else if (token.startsWith('kap')) {
        // The numbers before "kap." are chapters: the last one heads the sections that follow,
        // and one with no section after it (checked below) stands for the whole chapter.
        chapter = pending.pop() ?? '';
        for (const other of pending) out.chapters.add(other);
        pending = [];
        const rest = text.slice(m.index + token.length);
        if (chapter && !/^\s*\d+(?!\d|\s?[a-z]?\s*kap)/.test(rest)) out.chapters.add(chapter);
      } else if (to && !letter) {
        for (let n = Number(number); n <= Number(to) && n - Number(number) < 100; n++) {
          pending.push(String(n));
        }
      } else pending.push(`${number}${letter ?? ''}`);
    }
    flush();
  }
  return out;
}

export function overlaps(a: Provisions, b: Provisions): boolean {
  const empty = (p: Provisions) => !p.all && p.sections.size === 0 && p.chapters.size === 0;
  if (empty(a) || empty(b)) return false;
  if (a.all || b.all) return true;
  const chapterOf = (key: string) => key.slice(0, key.indexOf(':'));
  const inChapters = (x: Provisions, y: Provisions) =>
    [...y.sections].some((s) => x.chapters.has(chapterOf(s)));
  return (
    [...a.sections].some((s) => b.sections.has(s)) ||
    [...a.chapters].some((c) => b.chapters.has(c)) ||
    inChapters(a, b) ||
    inChapters(b, a)
  );
}

/** A new act is changed as a whole by the decision that enacts it; an amendment as it says. */
function changed(law: Law): Provisions {
  if (law.sfs === law.base_sfs) return { ...none(), all: true };
  return law.omfattning ? parseOmfattning(law.omfattning) : none();
}

export type StateDecision = Pick<Decision, 'id' | 'date' | 'laws'>;

export interface LaterDecision<D extends StateDecision = StateDecision> {
  decision: D;
  /** The overlapping later laws, by in-force date. */
  laws: Law[];
}

/** The decisions of every term by the base acts they have a law on. */
export function baseActIndex<D extends StateDecision>(decisions: readonly D[]): Map<string, D[]> {
  const index = new Map<string, D[]>();
  for (const d of decisions) {
    for (const base of new Set(d.laws.map((l) => l.base_sfs))) {
      let list = index.get(base);
      if (!list) index.set(base, (list = []));
      list.push(d);
    }
  }
  return index;
}

/**
 * The later decisions with a law on a base act `d` has a law on, that enters into force later and
 * changes some of the same provisions. Newest first.
 */
export function laterDecisions<D extends StateDecision>(
  d: StateDecision,
  index: ReadonlyMap<string, readonly D[]>,
): LaterDecision<D>[] {
  const found = new Map<string, { decision: D; laws: Map<string, Law> }>();
  const own = new Set(d.laws.map((l) => l.sfs));
  for (const mine of d.laws) {
    if (mine.in_force === null) continue;
    const provisions = changed(mine);
    for (const other of index.get(mine.base_sfs) ?? []) {
      if (other.id === d.id || other.date <= d.date) continue;
      for (const law of other.laws) {
        if (law.base_sfs !== mine.base_sfs || own.has(law.sfs)) continue;
        if (law.in_force === null || law.in_force <= mine.in_force) continue;
        if (!overlaps(provisions, changed(law))) continue;
        let entry = found.get(other.id);
        if (!entry) found.set(other.id, (entry = { decision: other, laws: new Map() }));
        entry.laws.set(law.sfs, law);
      }
    }
  }
  const byDate = (a: Law, b: Law) => a.in_force!.localeCompare(b.in_force!);
  const latest = (e: LaterDecision<D>) => e.laws.at(-1)!.in_force!;
  return [...found.values()]
    .map((e) => ({ decision: e.decision, laws: [...e.laws.values()].sort(byDate) }))
    .sort(
      (a, b) =>
        latest(b).localeCompare(latest(a)) ||
        b.decision.date.localeCompare(a.decision.date) ||
        a.decision.id.localeCompare(b.decision.id),
    );
}

export type DecisionState =
  | { state: 'ended'; since: string }
  | { state: 'amended' }
  | { state: 'current' };

const isRepealAct = (law: Law) =>
  /om upphävande av/i.test(law.title) || /^\s*upph\.?\s*$/i.test(law.omfattning ?? '');

/** The decisions of every term by the laws they enact. */
export function lawIndex<D extends StateDecision>(decisions: readonly D[]): Map<string, D[]> {
  const index = new Map<string, D[]>();
  for (const d of decisions) {
    for (const law of d.laws) {
      let list = index.get(law.sfs);
      if (!list) index.set(law.sfs, (list = []));
      list.push(d);
    }
  }
  return index;
}

/**
 * True when the law's act is repealed, after the law entered into force, and nothing shows the
 * content moving to a new act. Most acts are repealed by the act that replaces them, which often
 * carries the same rules on (a new VAT act keeps the rates), so only a repeal by a separate
 * repealing act counts, and only when the decisions that enact it enact no new act. Anything else
 * needs reading (hemsida-5l60.14). A law with no in-force date and a law that itself repeals are
 * left alone.
 */
function abolished(law: Law, today: string, byLaw: ReadonlyMap<string, readonly StateDecision[]>) {
  if (!law.repealed || law.repealed > today || law.in_force === null) return false;
  if (law.in_force >= law.repealed || isRepealAct(law) || !law.repealed_by) return false;
  const repealing = byLaw.get(law.repealed_by) ?? [];
  return (
    repealing.length > 0 &&
    repealing.every((d) => d.laws.every((l) => l.sfs !== l.base_sfs || isRepealAct(l)))
  );
}

/**
 * `ended` when every law the decision enacts belongs to an act that is abolished on `today`
 * (`since` is the last of the dates), else `amended` when `later` lists a decision, else `current`.
 */
export function decisionState(
  d: Pick<StateDecision, 'laws'>,
  later: readonly unknown[],
  today: string,
  byLaw: ReadonlyMap<string, readonly StateDecision[]>,
): DecisionState {
  if (d.laws.length > 0 && d.laws.every((l) => abolished(l, today, byLaw))) {
    const since = d.laws
      .map((l) => l.repealed!)
      .sort()
      .at(-1)!;
    return { state: 'ended', since };
  }
  return later.length > 0 ? { state: 'amended' } : { state: 'current' };
}
