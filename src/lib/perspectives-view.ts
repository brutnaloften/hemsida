/**
 * View data for the perspectives block on a promise page (bead hemsida-feou,
 * docs/design/perspectives.md): the pairs to show, each side with its quote's link, and a short
 * lead for layouts that show the start of a text and keep the rest behind "Läs mer". Shared by
 * the design variants in src/components/perspectives/.
 */
import {
  perspectivesAreCurrent,
  type PerspectivePair,
  type PerspectiveSide,
} from '@/schema/perspectives';
import { isRiksdagEvidence, type PromiseRecord, type Source } from '@/schema/promise';
import { sourceLinks } from '@/lib/source-link';

export type SideKey = 'positive' | 'negative';

export interface SideView {
  key: SideKey;
  label: string;
  /** Short label for tight layouts (tabs, columns). */
  short: string;
  mark: string;
  text: string;
  /** The first sentence or two, for a teaser. */
  lead: string;
  /** The rest of the text after `lead` ('' when the lead is the whole text). */
  rest: string;
  quote?: { text: string; by: string; label: string; href?: string };
}

export interface PairView {
  key: 'lofte' | 'genomforande';
  title: string;
  sides: SideView[];
  /** A side the pair has no text for (only the execution pair can lack one). */
  missing: { key: SideKey; label: string }[];
}

const SIDE_META: Record<SideKey, { label: string; short: string; mark: string }> = {
  positive: { label: 'Positivt perspektiv', short: 'Positivt', mark: '+' },
  negative: { label: 'Negativt perspektiv', short: 'Negativt', mark: '−' },
};

/** Split after the first sentence, or after the second when the first is short. */
export function splitLead(text: string, min = 90): { lead: string; rest: string } {
  const sentences = text.split(/(?<=[.!?])\s+(?=[A-ZÅÄÖ0-9”"])/u);
  let lead = '';
  let i = 0;
  while (i < sentences.length && (lead.length < min || i === 0)) {
    lead = lead ? `${lead} ${sentences[i]}` : sentences[i]!;
    i++;
  }
  return { lead, rest: sentences.slice(i).join(' ') };
}

export function perspectivesView(
  promise: PromiseRecord,
  source: Source | undefined,
): PairView[] | undefined {
  if (!perspectivesAreCurrent(promise) || !promise.perspectives) return undefined;
  const docs = new Map(
    promise.evidence.filter(isRiksdagEvidence).map((e) => [e.dok_id, e] as const),
  );
  const links = source ? sourceLinks(source) : undefined;
  const cite = (id: string): { label: string; href?: string } => {
    const doc = docs.get(id);
    if (doc) return { label: doc.designation, href: doc.url };
    if (source && id === source.id) {
      const page = promise.source.page !== undefined ? `, s. ${promise.source.page}` : '';
      return { label: `${source.title}${page}`, href: links?.original ?? links?.archive };
    }
    return { label: id };
  };
  const side = (key: SideKey, s: PerspectiveSide): SideView => ({
    key,
    ...SIDE_META[key],
    text: s.text,
    ...splitLead(s.text),
    ...(s.quote ? { quote: { text: s.quote.text, by: s.quote.by, ...cite(s.quote.source) } } : {}),
  });
  const pair = (key: PairView['key'], title: string, p: PerspectivePair): PairView => {
    const keys: SideKey[] = ['positive', 'negative'];
    return {
      key,
      title,
      sides: keys.flatMap((k) => (p[k] ? [side(k, p[k]!)] : [])),
      missing: keys.filter((k) => !p[k]).map((k) => ({ key: k, label: SIDE_META[k].label })),
    };
  };
  const { promise: about, execution } = promise.perspectives;
  return [
    ...(about ? [pair('lofte', 'Om löftet', about)] : []),
    ...(execution ? [pair('genomforande', 'Om genomförandet', execution)] : []),
  ];
}
