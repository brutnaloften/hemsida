/**
 * View data for a promise's Analys page and the link card to it (bead hemsida-jpgr,
 * docs/design/analys-page.md). The analysis is an optional field (`analysis`,
 * src/schema/analysis.ts); `analysisState` says whether a promise has one and whether it still
 * matches the promise (its `basis`).
 */
import { isCurrent } from '@/schema/basis';
import { IDEOLOGIES, type Analysis, type Ideology } from '@/schema/analysis';
import type { PerspectivePair, PerspectiveSide } from '@/schema/perspectives';
import {
  isRiksdagEvidence,
  type PromiseRecord,
  type RiksdagEvidence,
  type Source,
} from '@/schema/promise';
import { sourceLinks } from '@/lib/source-link';

export type AnalysisState = 'none' | 'current' | 'stale';

export function analysisState(promise: PromiseRecord): AnalysisState {
  if (!promise.analysis) return 'none';
  return isCurrent(promise, promise.analysis) ? 'current' : 'stale';
}

/** Section headings, in page order. */
export const SECTION_TITLES = {
  meaning: 'Vad betyder det?',
  perspectives: 'Perspektiv',
  effects: 'Kostnad och effekter',
  ideology: 'Ideologiska perspektiv',
} as const;
export type SectionKey = keyof typeof SECTION_TITLES;
const SECTION_ORDER: readonly SectionKey[] = ['meaning', 'perspectives', 'effects', 'ideology'];

/** Phrases for the link card's second line, one per section. */
const SECTION_PHRASES: Record<SectionKey, string> = {
  meaning: 'vad det betyder',
  perspectives: 'perspektiv',
  effects: 'kostnad och effekter',
  ideology: 'ideologiska perspektiv',
};

export function analysisSections(a: Analysis): SectionKey[] {
  return SECTION_ORDER.filter((k) => a[k] !== undefined);
}

/**
 * "Vad det betyder, perspektiv och kostnad och effekter." Only the sections the page has, in page
 * order; "samt" before the last when it or the one before it already has an "och".
 */
export function linkCardSummary(a: Analysis): string {
  const parts = analysisSections(a).map((k) => SECTION_PHRASES[k]);
  const last = parts.at(-1);
  const head = parts.slice(0, -1);
  const glue = [head.at(-1), last].some((p) => p?.includes(' och ')) ? 'samt' : 'och';
  const joined = head.length === 0 ? (last ?? '') : `${head.join(', ')} ${glue} ${last}`;
  return `${joined.charAt(0).toUpperCase()}${joined.slice(1)}.`;
}

/** First sentence of a text, for the meta description. */
export function firstSentence(text: string): string {
  const m = /^.*?[.!?](?=\s+[A-ZÅÄÖ0-9”"]|$)/su.exec(text.trim());
  return (m ? m[0] : text).trim();
}

export interface CiteLink {
  label: string;
  href?: string;
}

/** A cited id (a Riksdag `dok_id` of the promise's evidence, or its source id) as a link. */
export function citeResolver(
  promise: PromiseRecord,
  source: Source | undefined,
): (id: string) => CiteLink {
  const docs = new Map<string, RiksdagEvidence>();
  for (const e of promise.evidence) {
    if (isRiksdagEvidence(e) && !docs.has(e.dok_id)) docs.set(e.dok_id, e);
  }
  const links = source ? sourceLinks(source) : undefined;
  return (id) => {
    const doc = docs.get(id);
    if (doc) return { label: doc.designation, href: doc.url };
    if (source && id === source.id) {
      const page = promise.source.page !== undefined ? `, s. ${promise.source.page}` : '';
      return { label: `${source.title}${page}`, href: links?.original ?? links?.archive };
    }
    return { label: id };
  };
}

export type SideKey = 'positive' | 'negative';

export interface SideView {
  key: SideKey;
  label: string;
  mark: string;
  text: string;
  quote?: { text: string; by: string } & CiteLink;
}

export interface PairView {
  key: 'lofte' | 'genomforande';
  title: string;
  sides: SideView[];
  /** The line shown for a side the pair has no text for (only the execution pair lacks one). */
  missing: string[];
}

const SIDE_META: Record<SideKey, { label: string; mark: string; adjective: string }> = {
  positive: { label: 'Positivt perspektiv', mark: '+', adjective: 'positivt' },
  negative: { label: 'Negativt perspektiv', mark: '−', adjective: 'negativt' },
};

export function perspectivePairs(
  perspectives: NonNullable<Analysis['perspectives']>,
  cite: (id: string) => CiteLink,
): PairView[] {
  const side = (key: SideKey, s: PerspectiveSide): SideView => ({
    key,
    label: SIDE_META[key].label,
    mark: SIDE_META[key].mark,
    text: s.text,
    ...(s.quote ? { quote: { text: s.quote.text, by: s.quote.by, ...cite(s.quote.source) } } : {}),
  });
  const pair = (key: PairView['key'], title: string, p: PerspectivePair): PairView => {
    const keys: SideKey[] = ['positive', 'negative'];
    return {
      key,
      title,
      sides: keys.flatMap((k) => (p[k] ? [side(k, p[k]!)] : [])),
      missing: keys
        .filter((k) => !p[k])
        .map((k) => `Dokumenten ger inget underlag för ett ${SIDE_META[k].adjective} perspektiv.`),
    };
  };
  const { promise: about, execution } = perspectives;
  return [
    ...(about ? [pair('lofte', 'Om löftet', about)] : []),
    ...(execution ? [pair('genomforande', 'Om genomförandet', execution)] : []),
  ];
}

/** Who wrote the impact assessment, by document kind, for the Kostnad och effekter lead line. */
export function effectsLead(doc: RiksdagEvidence | undefined): string | undefined {
  if (!doc) return undefined;
  const who =
    doc.kind === 'prop' ? 'regeringens' : doc.kind === 'sou' ? 'utredningens' : 'promemorians';
  // "Prop." takes a lower-case p in running text; "SOU" and "Ds" stay as they are.
  const name = doc.kind === 'prop' ? doc.designation.replace(/^Prop\./, 'prop.') : doc.designation;
  return `Ur ${who} konsekvensanalys i ${name}.`;
}

export const IDEOLOGY_LABELS: Record<(typeof IDEOLOGIES)[number], string> = {
  liberalism: 'Liberalism',
  conservatism: 'Konservatism',
  socialism: 'Socialism',
  ecologism: 'Ekologism',
};

/**
 * What to show per tradition, in the fixed order: its reading, or the quieter note that it is
 * divided (`divided`). The traditions with neither are named by `unconnectedLine`.
 */
export function ideologyReadings(
  ideology: Ideology,
): { key: (typeof IDEOLOGIES)[number]; label: string; text: string; divided: boolean }[] {
  return IDEOLOGIES.flatMap((key) => {
    const reading = ideology[key];
    const text = reading ?? ideology.divided?.[key];
    return text === undefined
      ? []
      : [{ key, label: IDEOLOGY_LABELS[key], text, divided: reading === undefined }];
  });
}

/**
 * The one line that names every tradition with neither a reading nor a note, so that all four are
 * accounted for (hemsida-mu5g). Computed, never stored. Undefined when none is missing.
 */
export function unconnectedLine(ideology: Ideology): string | undefined {
  const shown = new Set(ideologyReadings(ideology).map((r) => r.key));
  const names = IDEOLOGIES.filter((k) => !shown.has(k)).map((k) =>
    IDEOLOGY_LABELS[k].toLowerCase(),
  );
  const last = names.pop();
  if (last === undefined) return undefined;
  const list = names.length === 0 ? last : `${names.join(', ')} och ${last}`;
  return `Ingen tydlig koppling till löftet: ${list}.`;
}

export { IDEOLOGIES };
