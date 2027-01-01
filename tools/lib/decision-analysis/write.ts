/**
 * One decision's Analys: one writing call, the code checks, one screen. A paragraph that fails
 * either is left out; nothing is asked again.
 */
import type { Request } from '../match/model.ts';
import { CHAMBER_MAJORITY, PARTIES, type DecisionAnalysis } from '../schema.ts';
import { decisionAnalysisBasis } from '../schema.ts';
import { citableIds, partiesIn, sectionProblems, voteNumbers, type SectionKind } from './checks.ts';
import type { DecisionMaterial } from './material.ts';
import {
  ITEM_KEYS,
  parseDraft,
  parseScreen,
  screenRequest,
  writeRequest,
  type Draft,
  type ItemKey,
} from './prompt.ts';

/** Answers one request, or undefined when it failed. Throws when the cost cap is reached. */
export type Send = <T>(request: Request, parse: (output: unknown) => T) => Promise<T | undefined>;

export interface Attempt {
  analysis: DecisionAnalysis;
  /** Why each left-out paragraph was left out. */
  dropped: string[];
}

const kindOf = (key: ItemKey): SectionKind =>
  key.startsWith('meaning') ? 'meaning' : (key as SectionKind);

/** The paragraphs that pass the code checks, and why the others do not. */
export function checkDraft(m: DecisionMaterial, draft: Draft) {
  const d = m.decision;
  const citable = citableIds(d);
  const promiseParties = new Set(m.linked.flatMap((p) => p.parties));
  const allowed: Record<SectionKind, Set<string>> = {
    // The debate before a chamber vote is every party's.
    meaning: new Set(d.chamber_vote ? PARTIES : [...promiseParties, ...m.opposing]),
    votes: promiseParties,
    opposition: new Set(m.opposing),
  };
  const common = [
    d.title,
    ...d.summary,
    ...d.laws.flatMap((l) => [l.title, l.in_force ?? '']),
    d.date,
    voteNumbers(d),
    // The rule of a chamber vote; the protocol says "more than half of the members".
    ...(d.chamber_vote ? [String(CHAMBER_MAJORITY)] : []),
  ];
  const items: Partial<Record<ItemKey, string>> = {};
  const dropped: string[] = [];
  for (const key of ITEM_KEYS) {
    const text = draft[key];
    if (!text) continue;
    const kind = kindOf(key);
    const cites =
      kind === 'meaning'
        ? draft.meaning_cites
        : kind === 'opposition'
          ? draft.opposition_cites
          : [];
    const cited = cites.flatMap((c) => {
      const doc = m.documents.find((x) => x.id === c);
      return doc && citable.has(c) ? [doc.fullText] : [];
    });
    const sources =
      kind === 'votes'
        ? [
            ...common,
            ...m.linked.map((p) => `${p.title} ${p.description}`),
            ...m.documents.map((x) => x.fullText),
          ]
        : [...common, ...cited];
    const problems = sectionProblems({
      kind,
      text,
      decision: d,
      allowedParties: allowed[kind],
      sources,
    });
    if (kind !== 'votes' && cited.length === 0) problems.push('cites no document of the decision');
    // "Oppositionen" with nothing from anyone to compare with is not a section.
    if (kind === 'opposition' && partiesIn(text).length === 0) problems.push('names no party');
    if (problems.length > 0) dropped.push(`${key} (code): ${problems.join('; ')}: "${text}"`);
    else items[key] = text;
  }
  return { items, dropped };
}

export function assemble(
  m: DecisionMaterial,
  draft: Draft,
  items: Partial<Record<ItemKey, string>>,
  model: string,
): DecisionAnalysis {
  const citable = citableIds(m.decision);
  const cites = (list: string[]) => [
    ...new Set(list.filter((c) => citable.has(c) && m.documents.some((d) => d.id === c))),
  ];
  const paragraphs = [items.meaning_1, items.meaning_2].filter((p) => p !== undefined);
  return {
    ...(paragraphs.length > 0
      ? { meaning: { paragraphs, cites: cites(draft.meaning_cites) } }
      : {}),
    ...(items.votes ? { votes: { text: items.votes } } : {}),
    ...(items.opposition
      ? { opposition: { text: items.opposition, cites: cites(draft.opposition_cites) } }
      : {}),
    basis: decisionAnalysisBasis(m.decision, m.linked),
    model,
  };
}

/** Undefined when a request failed: nothing is approved then. */
export async function writeAnalysisFor(
  m: DecisionMaterial,
  send: Send,
  models: { write: string; check: string },
): Promise<Attempt | undefined> {
  const draft = await send(writeRequest(m, models.write), parseDraft);
  if (!draft) return undefined;
  const { items, dropped } = checkDraft(m, draft);
  if (Object.keys(items).length > 0) {
    const refused = await send(screenRequest(m, items, models.check), (o) => parseScreen(o, items));
    if (!refused) return undefined;
    for (const key of ITEM_KEYS) {
      if (refused[key] === undefined) continue;
      dropped.push(`${key} (screen): ${refused[key]}: "${items[key]}"`);
      delete items[key];
    }
  }
  // The second paragraph carries on from the first ("ärendena"), so it does not stand alone. On a
  // chamber vote it gives the parties' own reasons, which do.
  if (!m.decision.chamber_vote && draft.meaning_1 && !items.meaning_1 && items.meaning_2) {
    dropped.push(`meaning_2: the first paragraph was left out: "${items.meaning_2}"`);
    delete items.meaning_2;
  }
  return { analysis: assemble(m, draft, items, models.write), dropped };
}
