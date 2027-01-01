/** The linked promises of each decision, and which decisions need an Analys written. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  buildPromiseIndex,
  countHandlers,
  partyStance,
  touchedPromises,
  type LinkedPromiseData,
} from '../../../src/lib/decision-page.ts';
import { loadDecisionData } from '../decision-texts/data.ts';
import { decisionAnalysisBasis, type Decision, type DecisionText } from '../schema.ts';

export interface LinkedPromise {
  id: string;
  title: string;
  description: string;
  parties: string[];
  roles: Partial<Record<string, string>>;
  keywords: string[];
  relevance: 'full' | 'partial' | 'contradicts';
  against: boolean;
}

type PromiseFile = LinkedPromiseData & { description?: string; keywords?: string[] };

export interface AnalysisData {
  decisions: Decision[];
  /** Only decisions that touch a promise. */
  linked: Map<string, LinkedPromise[]>;
  texts: Map<string, DecisionText>;
  /** By term: the parties in government or supporting it. */
  governing: Map<string, Set<string>>;
}

export function loadAnalysisData(root: string): AnalysisData {
  const { decisions, texts } = loadDecisionData(root);
  const data = resolve(root, 'src/data');
  const terms = readdirSync(data)
    .filter((n) => /^\d{4}-\d{4}$/.test(n))
    .sort();
  const governing = new Map(
    terms.map((t) => {
      const file = resolve(data, t, 'term.json');
      const roles: Record<string, string> = existsSync(file)
        ? (JSON.parse(readFileSync(file, 'utf8')).roles ?? {})
        : {};
      const parties = Object.keys(roles).filter((p) => roles[p] !== 'opposition');
      return [t, new Set(parties)] as const;
    }),
  );
  const promises = terms.flatMap((t) => {
    const dir = resolve(data, t, 'promises');
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .map(
        (f) =>
          ({
            evidence: [],
            ...JSON.parse(readFileSync(resolve(dir, f), 'utf8')),
          }) as PromiseFile,
      );
  });
  const index = buildPromiseIndex(promises);
  const handlers = countHandlers(decisions);
  const linked = new Map<string, LinkedPromise[]>();
  for (const d of decisions) {
    const { same, against } = touchedPromises(d, index, handlers);
    const list = [
      ...same.map((t) => ({ ...t, against: false })),
      ...against.map((t) => ({ ...t, against: true })),
    ].map((t): LinkedPromise => {
      const p = t.promise as PromiseFile;
      return {
        id: p.id,
        title: p.title ?? p.id,
        description: p.description ?? '',
        parties: p.parties ?? [],
        roles: p.roles ?? {},
        keywords: p.keywords ?? [],
        relevance: t.relevance,
        against: t.against,
      };
    });
    if (list.length > 0) linked.set(d.id, list);
  }
  return { decisions, linked, texts, governing };
}

/** True when the stored Analys was written from the decision and its promises as they are now. */
export function isCurrentAnalysis(
  d: Decision,
  linked: readonly LinkedPromise[],
  text: DecisionText | undefined,
): boolean {
  return text?.analysis?.basis === decisionAnalysisBasis(d, linked);
}

export interface Selection {
  /** Only these decisions (with `stale`, plus the stale ones). Undefined: all linked ones. */
  ids?: readonly string[] | undefined;
  /** Also every decision whose stored Analys is out of date. */
  stale?: boolean;
  term?: string | undefined;
  force?: boolean;
}

/** The linked decisions to write, newest first. */
export function selectDecisions(data: AnalysisData, selection: Selection): Decision[] {
  const ids = selection.ids ? new Set(selection.ids) : undefined;
  return data.decisions
    .filter((d) => {
      // A chamber vote has an Analys also without a promise (hemsida-w7hx).
      const linked = data.linked.get(d.id) ?? (d.chamber_vote ? [] : undefined);
      if (!linked || (selection.term && d.term !== selection.term)) return false;
      const text = data.texts.get(d.id);
      const listed = ids ? ids.has(d.id) : !selection.stale;
      const outdated = selection.stale === true && text?.analysis !== undefined;
      return (listed || outdated) && (selection.force || !isCurrentAnalysis(d, linked, text));
    })
    .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
}

/** The linked decisions that touch one of these promises, for the weekly pipeline. */
export function decisionsOfPromises(data: AnalysisData, promiseIds: readonly string[]): string[] {
  const wanted = new Set(promiseIds);
  return [...data.linked]
    .filter(([, list]) => list.some((p) => wanted.has(p.id)))
    .map(([id]) => id)
    .sort();
}

/** "ja" / "nej" / "avstår" / "frånvarande" for a party on a point's vote. */
export function stanceWord(stance: ReturnType<typeof partyStance>): string | undefined {
  return stance && { yes: 'ja', no: 'nej', abstain: 'avstår', absent: 'frånvarande' }[stance];
}
