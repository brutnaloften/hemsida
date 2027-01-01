/**
 * View data of the Analys section on a decision page (bead hemsida-5l60.16). The stored text is
 * shown only while its basis matches the decision and the promises it was written from.
 */
import { documentUrl, type touchedPromises } from '@/lib/decision-page';
import { ANALYSIS_TITLES, PROPOSAL_KIND_LABELS } from '@/lib/decision-text';
import { decisionAnalysisBasis } from '@/schema/basis';
import type { Decision } from '@/schema/decision';
import type { DecisionText } from '@/schema/decision-text';

export interface AnalysisSection {
  key: keyof typeof ANALYSIS_TITLES;
  title: string;
  paragraphs: string[];
}

export interface AnalysisSource {
  label: string;
  href: string;
}

export interface AnalysisView {
  sections: AnalysisSection[];
  /** The documents the sections cite, in the order they are cited. */
  sources: AnalysisSource[];
}

function sourceLabel(d: Decision, dokId: string): string | undefined {
  if (dokId === d.dok_id) {
    return d.chamber_vote ? `Protokoll ${d.chamber_vote.protocol}` : `Bet. ${d.rm}:${d.beteckning}`;
  }
  const proposal = d.proposals.find((p) => p.dok_id === dokId);
  if (proposal) return `${PROPOSAL_KIND_LABELS[proposal.kind]} ${proposal.designation}`;
  const motion = d.motions.find((m) => m.dok_id === dokId);
  return motion && `Mot. ${motion.designation}`;
}

/** Undefined when there is no Analys to show: none stored, nothing in it, or it is stale. */
export function analysisView(
  d: Decision,
  record: Pick<DecisionText, 'analysis'> | undefined,
  touched: ReturnType<typeof touchedPromises>,
): AnalysisView | undefined {
  const analysis = record?.analysis;
  if (!analysis) return undefined;
  const linked = [
    ...touched.same.map((t) => ({ id: t.promise.id, relevance: t.relevance, against: false })),
    ...touched.against.map((t) => ({ id: t.promise.id, relevance: t.relevance, against: true })),
  ];
  if (analysis.basis !== decisionAnalysisBasis(d, linked)) return undefined;

  const section = (key: AnalysisSection['key'], paragraphs: string[] | undefined) =>
    paragraphs ? [{ key, title: ANALYSIS_TITLES[key], paragraphs }] : [];
  const sections = [
    ...section('meaning', analysis.meaning?.paragraphs),
    ...section('votes', analysis.votes && [analysis.votes.text]),
    ...section('opposition', analysis.opposition && [analysis.opposition.text]),
  ];
  if (sections.length === 0) return undefined;

  const cited = new Set([
    ...(analysis.meaning?.cites ?? []),
    ...(analysis.opposition?.cites ?? []),
  ]);
  // The votes section cites nothing of its own: it rests on the betänkande.
  if (cited.size === 0) cited.add(d.dok_id);
  const sources = [...cited].flatMap((id) => {
    const label = sourceLabel(d, id);
    return label ? [{ label, href: documentUrl(id) }] : [];
  });
  return { sections, sources };
}
