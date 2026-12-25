/**
 * Second-pass screen of committed `partial` Riksdag evidence for off-topic entries (hemsida-zox).
 * Stage 1 turns every committed `partial` entry of the chosen kinds into an unlabelled eval pair for a
 * cheap `pnpm link-pairs` screen; stage 2 keeps only the pairs that screen judged `no_match`, for a
 * stronger judge. What both judges call `no_match` is read by hand before anything is rejected
 * (`docs/riksdag-linking.md`, "Screening committed partial evidence").
 */
import type { EvalFile, EvalPair } from '../../src/schema/eval.ts';
import { isRiksdagEvidence, type PromiseRecord } from './schema.ts';

/** The pair for one committed `partial` entry of each chosen kind, one per (promise, document). */
export function partialEvidencePairs(
  term: string,
  promises: readonly PromiseRecord[],
  kinds: ReadonlySet<string>,
  hasText: (dokId: string) => boolean = () => true,
): { file: EvalFile; noText: string[] } {
  const pairs: EvalPair[] = [];
  const noText: string[] = [];
  const seen = new Set<string>();
  for (const p of promises) {
    for (const e of p.evidence) {
      if (!isRiksdagEvidence(e) || e.relevance !== 'partial' || !kinds.has(e.kind)) continue;
      const id = `${p.id}::${e.dok_id}`;
      if (seen.has(id)) continue;
      seen.add(id);
      if (!hasText(e.dok_id)) {
        noText.push(id);
        continue;
      }
      pairs.push({
        id,
        promise_id: p.id,
        promise_title: p.title,
        promise_text: p.description,
        promise_quote: p.source.quote ?? '',
        document_id: e.dok_id,
        document_title: e.title,
        document_type: e.kind,
        snippet: `${e.designation}; committed relevance partial; verdict ${p.verdict.value}`,
        url: e.url,
        search_score: 1,
        label: null,
      });
    }
  }
  return { file: { term, seed: 0, pairs }, noText };
}

/** The pairs of `file` that a screen run judged `no_match`, for the second judge. */
export function flaggedPairs(
  file: EvalFile,
  results: readonly { pair_id: string; judgement: { label: string } }[],
): EvalFile {
  const flagged = new Set(
    results.filter((r) => r.judgement.label === 'no_match').map((r) => r.pair_id),
  );
  return { ...file, pairs: file.pairs.filter((p) => flagged.has(p.id)) };
}
