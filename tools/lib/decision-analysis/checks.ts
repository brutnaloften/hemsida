/**
 * The checks on a decision's Analys that need no model (bead hemsida-5l60.15): the promise
 * analyses' shared ones plus vote numbers, tense and parties. Used by the writer, the data test and
 * the data-PR review.
 */
import { AI_WORD, commonProblems, unsupportedNumbers, words } from '../analysis/checks.ts';
import { quoteFoundInText } from '../quote-found.ts';
import { CHAMBER_MAJORITY, type Decision, type DecisionAnalysis } from '../schema.ts';

/** Somewhat above what the writer is asked for, so a good paragraph is not lost on a few words. */
export const MAX_LENGTH = { meaning: 650, votes: 600, opposition: 800 } as const;
export type SectionKind = keyof typeof MAX_LENGTH;

const PARTY_NAMES: Record<string, string> = {
  S: 'Socialdemokrat\\p{L}*',
  M: 'Moderat\\p{L}*',
  SD: 'Sverigedemokrat\\p{L}*',
  C: 'Centerparti\\p{L}*',
  V: 'Vänsterparti\\p{L}*',
  KD: 'Kristdemokrat\\p{L}*',
  L: 'Liberal(?:erna|ernas)',
  MP: 'Miljöparti\\p{L}*',
};

/** The parties a text names, in full or by their letters. */
export function partiesIn(text: string): string[] {
  return Object.entries(PARTY_NAMES)
    .filter(
      ([code, name]) =>
        words([name], 'iu').test(text) ||
        // Case matters for the letters: "m" is no party.
        words([code], 'u').test(text),
    )
    .map(([code]) => code);
}

const ACTOR = String.raw`riksdagen|regeringen|utskottet|majoriteten|minoriteten|oppositionen|regeringssidan|regeringspartierna|oppositionspartierna|partierna|partiet|ledamöter\p{L}*|kammaren|Tidöpartierna|${Object.values(PARTY_NAMES).join('|')}|S|M|SD|C|V|KD|L|MP`;
const PAST_VERB = String.raw`röstade(?:s)?|sade|sa|beslutade(?:s)?|antog(?:s)?|avslog(?:s)?|biföll(?:s)?|godkände(?:s)?|ville|föreslog(?:s)?|lämnade|lade|stödde|ställde|reserverade|krävde|yrkade|avstod|drev|vann|förlorade|klubbade|backade|motsatte|föll|gick|sänkte|höjde|införde|avskaffade|skärpte|sade`;
const GAP = String.raw`(?:[^.!?,;]{0,30}?)`;
const PAST_CLAIM = new RegExp(
  String.raw`(?<![\p{L}\d])(?:(?:${ACTOR})(?![\p{L}\d])${GAP}(?<![\p{L}\d])(?:${PAST_VERB})|(?:${PAST_VERB})(?![\p{L}\d])${GAP}(?<![\p{L}\d])(?:${ACTOR}))(?![\p{L}\d])`,
  'iu',
);
const PASSIVE_PAST = words([
  'antogs|avslogs|beslutades|bifölls|godkändes|röstades|klubbades|gick igenom',
]);
const BACKGROUND = words([
  'tidigare|förra|förre|dåvarande|sedan dess|före beslutet|när löftet gavs|inför valet|i valet',
]);

/**
 * Sentences that tell in the past tense what the riksdag or a party does in this decision. Background
 * may be past: a sentence that dates itself before the decision's year, or says "tidigare".
 */
export function pastClaims(text: string, decisionDate: string): string[] {
  const year = Number(decisionDate.slice(0, 4));
  return text.split(/(?<=[.!?])\s+/).filter((sentence) => {
    if (BACKGROUND.test(sentence)) return false;
    const years = sentence.match(/(?<![\p{L}\d/:])(?:19|20)\d{2}(?![\d/:])/gu) ?? [];
    if (years.some((y) => Number(y) < year)) return false;
    return PAST_CLAIM.test(sentence) || PASSIVE_PAST.test(sentence);
  });
}

/** Every pair of sides and every row figure of the votes in the decision file. */
function voteFacts(d: Pick<Decision, 'points'>) {
  const pairs = new Set<string>();
  const counts = { ja: new Set<number>(), nej: new Set<number>(), avstår: new Set<number>() };
  const margins = new Set<number>();
  const all = new Set<number>();
  for (const { vote } of d.points) {
    if (!vote) continue;
    const rows = [vote.totals, ...Object.values(vote.parties), vote.other].filter(
      (r) => r !== undefined,
    );
    for (const [ja, nej, avstar, borta] of rows) {
      pairs.add(`${ja}-${nej}`).add(`${nej}-${ja}`);
      counts.ja.add(ja);
      counts.nej.add(nej);
      counts.avstår.add(avstar);
      for (const n of [ja, nej, avstar, borta, ja + nej + avstar]) all.add(n);
    }
    const margin = Math.abs(vote.totals[0] - vote.totals[1]);
    margins.add(margin);
    all.add(margin);
  }
  return { pairs, counts, margins, all };
}

/** The figures of the vote tables, for the figure check. */
export const voteNumbers = (d: Pick<Decision, 'points'>): string =>
  [...voteFacts(d).all].join(', ');

const WORDS_TO_NINE: Record<string, number> = {
  en: 1,
  ett: 1,
  enda: 1,
  två: 2,
  tre: 3,
  fyra: 4,
  fem: 5,
  sex: 6,
  sju: 7,
  åtta: 8,
  nio: 9,
};
const numberOf = (s: string) => WORDS_TO_NINE[s.toLowerCase()] ?? Number(s);
const COUNT = String.raw`(\d+|${Object.keys(WORDS_TO_NINE).join('|')})`;

/** Vote figures that are not in the decision file: "148 mot 147", "183 ja", "en rösts marginal". */
export function voteNumberProblems(
  input: string,
  d: Pick<Decision, 'points' | 'chamber_vote'>,
): string[] {
  const { pairs, counts, margins } = voteFacts(d);
  // "om 175 röstar nej" in a chamber vote states the rule, not a result.
  const text = d.chamber_vote
    ? input.replace(new RegExp(`(minst|om) ${CHAMBER_MAJORITY}(?!\\d)`, 'g'), '$1 hälften')
    : input;
  const out: string[] = [];
  const pair =
    /(?<![\p{L}\d,])(\d{1,3})(?:\s+röster)?\s+mot\s+(\d{1,3})(?![\d,])|röst\p{L}*\s+(\d{1,3})\s*[–-]\s*(\d{1,3})|(?<![\d,])(\d{1,3})\s*[–-]\s*(\d{1,3})\s+i\s+(?:om)?röst/giu;
  for (const m of text.matchAll(pair)) {
    const [a, b] = m.slice(1).filter((x) => x !== undefined);
    if (!pairs.has(`${a}-${b}`)) out.push(`no vote has ${a} against ${b} (${m[0]})`);
  }
  for (const [side, re] of [
    ['ja', /(?<![\p{L}\d,])(\d+)\s+(?:röstar\s+)?ja(?![\p{L}])/giu],
    ['nej', /(?<![\p{L}\d,])(\d+)\s+(?:röstar\s+)?nej(?![\p{L}])/giu],
    ['avstår', /(?<![\p{L}\d,])(\d+)\s+(?:ledamöter\s+)?avst\p{L}+/giu],
  ] as const) {
    for (const m of text.matchAll(re)) {
      if (!counts[side].has(Number(m[1]))) out.push(`no vote row has ${m[1]} ${side}`);
    }
  }
  const margin = new RegExp(
    String.raw`(?<![\p{L}\d,])${COUNT}\s+(?:enda\s+)?röst(?:er)?s?\s+(?:marginal|övervikt)|marginal\p{L}*\s+(?:på|är)\s+(?:bara\s+|endast\s+)?${COUNT}\s+röst`,
    'giu',
  );
  for (const m of text.matchAll(margin)) {
    const n = numberOf(m[1] ?? m[2]!);
    if (!margins.has(n)) out.push(`no vote has a margin of ${n} (${m[0]})`);
  }
  return out;
}

const HEDGE = words([
  'möjligen|möjligtvis|kanske|troligen|troligtvis|sannolikt|förmodligen|det är oklart|det går inte att säga|betyder inte att|säger inget om|det är värt att|mandatperioden är slut',
]);

const noMainVote = (d: Pick<Decision, 'points' | 'main_point'>) =>
  d.main_point !== null && d.points.find((p) => p.punkt === d.main_point)?.method === 'acclamation';
const MAIN_STANCE = /(?<![\p{L}\d])röstar\s+(?:\p{L}+\s+){0,2}?ja(?![\p{L}])/iu;

const TIME_RELATIVE = words(['i dag|idag|i år|nyligen|just nu|innevarande år|dagens']);

export interface SectionInput {
  kind: SectionKind;
  text: string;
  decision: Decision;
  /** The parties the section may name; undefined: not checked. */
  allowedParties?: ReadonlySet<string> | undefined;
  /** The texts its figures and quotes must be in; undefined: not checked (no documents at hand). */
  sources?: readonly string[] | undefined;
}

/** Why a section's paragraph is refused; empty when it passes. */
export function sectionProblems(input: SectionInput): string[] {
  const { kind, text, decision, allowedParties, sources } = input;
  // Always as for a running term: the text stays on the site, and "only a proposal" is never a fault.
  // A decision about AI is written about with the word; elsewhere it is talk about the writer.
  const aboutAi = AI_WORD.test([decision.title, ...decision.summary].join(' '));
  const out = commonProblems(text, { termRunning: true, aboutAi });
  if (text.length > MAX_LENGTH[kind]) {
    out.push(`${text.length} characters, at most ${MAX_LENGTH[kind]}`);
  }
  if (/\n|^\s*[-•*]/.test(text)) out.push('is a list; write running text');
  // Not after "kap." and other abbreviations.
  if (/^\d/.test(text) || /(?<!\b(?:kap|ca|nr|st|bl\.a))[.!?]\s+\d/i.test(text)) {
    out.push('a sentence starts with a digit');
  }
  // A sentence about a motion, a reservation or another point speaks of another vote.
  const mainStance = text
    .split(/(?<=[.!?])\s+/)
    .some((s) => MAIN_STANCE.test(s) && !/motion|reservation|punkt|frågan/iu.test(s));
  if (noMainVote(decision) && mainStance) {
    out.push('says how a party votes, but the main point is decided without a vote');
  }
  const hedge = HEDGE.exec(text);
  if (hedge) out.push(`hedges or states the obvious ("${hedge[0]}")`);
  const dated = TIME_RELATIVE.exec(text);
  if (dated) out.push(`dates itself to the day it was written ("${dated[0]}")`);
  for (const s of pastClaims(text, decision.date)) {
    out.push(`past tense about this decision: "${s.slice(0, 120)}"`);
  }
  out.push(...voteNumberProblems(text, decision));
  if (allowedParties) {
    const extra = partiesIn(text).filter((p) => !allowedParties.has(p));
    if (extra.length > 0) out.push(`names a party with no part here: ${extra.join(', ')}`);
  }
  if (sources) {
    const unknown = unsupportedNumbers(text, sources);
    if (unknown.length > 0) out.push(`figure ${unknown.join(', ')} is not in the cited documents`);
    for (const m of text.matchAll(/["“”]([^"“”]+)["“”]/g)) {
      if (!sources.some((s) => quoteFoundInText(m[1]!, s))) {
        out.push(`quote "${m[1]}" is not in the cited documents`);
      }
    }
  }
  return out;
}

/** The ids a section may cite. */
export const citableIds = (d: Decision): Set<string> =>
  new Set([d.dok_id, ...d.proposals.map((p) => p.dok_id), ...d.motions.map((m) => m.dok_id)]);

/** What is wrong with a stored Analys, from the decision file alone. */
export function analysisProblems(analysis: DecisionAnalysis, decision: Decision): string[] {
  const known = citableIds(decision);
  const sections = [
    ...(analysis.meaning?.paragraphs.map((text) => ['meaning', text] as const) ?? []),
    ...(analysis.votes ? [['votes', analysis.votes.text] as const] : []),
    ...(analysis.opposition ? [['opposition', analysis.opposition.text] as const] : []),
  ];
  return [
    ...sections.flatMap(([kind, text]) =>
      sectionProblems({ kind, text, decision }).map((p) => `${kind}: ${p}`),
    ),
    ...[...(analysis.meaning?.cites ?? []), ...(analysis.opposition?.cites ?? [])]
      .filter((c) => !known.has(c))
      .map((c) => `cites ${c}, which is not a document of the decision`),
  ];
}
