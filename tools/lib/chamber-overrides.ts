/**
 * Screen committed `bet` evidence for betänkanden where the chamber did not follow the committee
 * (hemsida-x1oh): a reservation won under some point, another motion won, or part of a bill was sent
 * back to rest as vilande. The committee's proposal under such a point is not the Riksdag's decision,
 * so `full`/`partial` evidence that rests on it can be inverted. This is the deterministic screen; it
 * cannot tell which point a promise rests on, so its hits are re-judged (`pairsForRejudging`, then
 * `pnpm link-pairs`) with the judge now told what the chamber decided (`chamberLines`, link/inputs.ts).
 */
import type { EvalFile, EvalPair } from '../../src/schema/eval.ts';
import { chamberDecision, chamberDeparts, type ChamberDecision } from './riksdag-tier1.ts';
import type { PromiseRecord } from './schema.ts';

export interface ChamberOverrideHit {
  promise_id: string;
  verdict: string;
  dok_id: string;
  designation: string;
  title: string;
  relevance: string;
  /** The committee point fill-votes traced the evidence's votes to, when it did. */
  vote_point: string | null;
  chamber: ChamberDecision;
}

/**
 * Every `bet` evidence entry with relevance `full` or `partial` whose betänkande's chamber decision
 * departs from the committee's proposal. `readXml` returns the cached dokumentstatus text of a
 * document, or null when none is cached (such entries are reported in `missing`).
 */
export function screenChamberOverrides(
  promises: readonly PromiseRecord[],
  readXml: (dokId: string) => string | null,
): { hits: ChamberOverrideHit[]; missing: string[] } {
  const hits: ChamberOverrideHit[] = [];
  const missing = new Set<string>();
  const decisions = new Map<string, ChamberDecision | null>();
  for (const p of promises) {
    for (const e of p.evidence) {
      if (e.kind !== 'bet' || (e.relevance !== 'full' && e.relevance !== 'partial')) continue;
      if (!decisions.has(e.dok_id)) {
        const xml = readXml(e.dok_id);
        if (xml === null) missing.add(e.dok_id);
        decisions.set(e.dok_id, xml === null ? null : chamberDecision(xml));
      }
      const chamber = decisions.get(e.dok_id) ?? undefined;
      if (!chamberDeparts(chamber)) continue;
      hits.push({
        promise_id: p.id,
        verdict: p.verdict.value,
        dok_id: e.dok_id,
        designation: e.designation,
        title: e.title,
        relevance: e.relevance,
        vote_point: e.vote_point?.punkt ?? null,
        chamber,
      });
    }
  }
  return { hits, missing: [...missing].sort() };
}

/** The hits as an unlabelled eval-pairs file, for a `link-pairs` re-judgement run. */
export function pairsForRejudging(
  term: string,
  hits: readonly ChamberOverrideHit[],
  promises: ReadonlyMap<string, PromiseRecord>,
): EvalFile {
  const pairs: EvalPair[] = hits.map((h) => {
    const p = promises.get(h.promise_id);
    return {
      id: `${h.promise_id}::${h.dok_id}`,
      promise_id: h.promise_id,
      promise_title: p?.title ?? '',
      promise_text: p?.description ?? '',
      promise_quote: p?.source.quote ?? '',
      document_id: h.dok_id,
      document_title: h.title,
      document_type: 'bet',
      snippet: `${h.designation}; committed relevance ${h.relevance}; ${h.chamber.text}`,
      url: `https://data.riksdagen.se/dokument/${h.dok_id}.html`,
      search_score: 1,
      label: null,
    };
  });
  return { term, seed: 0, pairs };
}
