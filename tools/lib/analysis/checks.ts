/**
 * Output checks shared by every analysis writer (bead hemsida-jpgr, docs/design/analys-page.md,
 * "Sections: content, inputs, grounding"). Banned everywhere: verdict labels, document ids in prose,
 * words about the material ("underlaget", "utdrag"), the English em dash, editorialising words, time
 * criticism during a running term, figures that the cited documents do not contain, and claims that
 * something is missing without a cited document. Ported from draft PR #579 (hemsida-feou).
 */
import { quoteFoundInText } from '../quote-found.ts';
import { quoteMatchKind } from '../manifesto-extract.ts';
import { NUMBER_KINDS, type AnalysisContext } from './material.ts';

/** Whole-word alternation; `\b` is ASCII-only, so it misses "ännu" and "är". */
export const words = (alternatives: readonly string[], flags = 'iu') =>
  new RegExp(String.raw`(?<![\p{L}\d])(?:${alternatives.join('|')})(?![\p{L}\d])`, flags);

/** Faulting time: allowed in no text that argues against or lists a gap while the term runs. */
export const TIME_CRITICISM = words([
  String.raw`ännu|fortfarande|hittills inget|dröj\p{L}*|långsam\p{L}*|för sent|hunnit|hinner|hinna|tidsplan\p{L}*|återstår`,
  // Start dates: "börjar gälla den 1 februari, inte vid årsskiftet", "träder i kraft först 2028".
  String.raw`börjar gälla|träder i kraft|trätt i kraft|ikraftträd\p{L}*|årsskiftet|inte förrän|först (?:den|från|i|år|om|efter|\d)\p{L}*`,
]);
/** "Only a proposal": never a fault during a running term, whatever the text. */
export const ONLY_A_PROPOSAL = words([
  String.raw`(?:bara|endast|enbart|än så länge) (?:ett|en) (?:förslag|utredning|direktiv|uppdrag)`,
  String.raw`(?:är|var) (?:ett|en) (?:förslag|utredning|direktiv|uppdrag),? (?:och )?inte`,
]);
/** The site's verdict labels. "Bedömning" alone stays allowed: regeringen and utskott make them too. */
export const VERDICT_WORDS = words([
  'uppfyllt|uppfyllts|delvis uppfyllt|brutet|brutits|vår bedömning|sajtens bedömning',
]);
export const EDITORIAL = words([
  String.raw`sviker|svek|svikit|lyckas|lyckades|misslyck\p{L}*|tyvärr|äntligen`,
]);
/** "AI" (case matters: "ai" is no word, but "AI" is), allowed only where it is the subject. */
export const AI_WORD = /(?<![\p{L}\d])AI(?![\p{L}\d])/u;
/** The English em dash, and "AI". */
export const BANNED_MARKS = new RegExp(`—|${AI_WORD.source}`, 'u');
/**
 * Words about the material itself ("i de utdrag som finns", "Dokumenten visar ..."), which the
 * reader never sees. A text names the document it means ("Propositionen föreslår ...").
 */
export const META_WORDS = words([
  String.raw`utdrag\p{L}*|underlaget|anteckning\p{L}*`,
  'dokumenten',
]);
export const DOK_ID_IN_TEXT = /\b(?:H[A-Z0-9]{2}\d{1,4}[A-Za-zÅÄÖåäö]*\d*|sfs-\d{4}-\d+)\b/;

/**
 * Problems every visitor-facing text shares. `negative` marks a text that argues against or lists
 * a gap: during a running term it may not fault time.
 */
export function commonProblems(
  text: string,
  opts: { termRunning: boolean; negative?: boolean; aboutAi?: boolean },
): string[] {
  const out: string[] = [];
  const time =
    (opts.termRunning ? ONLY_A_PROPOSAL.exec(text) : null) ??
    (opts.termRunning && opts.negative ? TIME_CRITICISM.exec(text) : null);
  if (time) {
    out.push(`faults time or calls something only a proposal during a running term ("${time[0]}")`);
  }
  if (VERDICT_WORDS.test(text)) out.push(`names the verdict ("${VERDICT_WORDS.exec(text)![0]}")`);
  const marks = opts.aboutAi ? /—/u : BANNED_MARKS;
  const editorial = EDITORIAL.exec(text) ?? marks.exec(text);
  if (editorial) out.push(`editorialising or banned mark ("${editorial[0]}")`);
  if (DOK_ID_IN_TEXT.test(text)) out.push('names a document id');
  if (META_WORDS.test(text)) {
    out.push(
      `talks about the material ("${META_WORDS.exec(text)![0]}"): name the document and what it says instead ("Propositionen föreslår ...", "Utskottet skriver ...")`,
    );
  }
  return out;
}

/** Words that say a level goes down or up. */
const CHANGE = new RegExp(
  String.raw`(?<![\p{L}\d])(?:sänk\p{L}*|lägre|minsk\p{L}*|höj\p{L}*|högre|ök\p{L}*|billigare|dyrare)(?![\p{L}\d])`,
  'giu',
);
/** Adjective forms, which describe the noun that follows them ("ökade administrativa kostnader"). */
const CHANGE_ADJECTIVE =
  /^(?:lägre|högre|billigare|dyrare|ökade?|minskade?|sänkta?|höjda?|sänkt|höjt|ökat|minskat)$/iu;
/** The levels a promise of this kind is about (a tax, a fee, a benefit, a penalty, a price). */
const LEVEL = new RegExp(
  String.raw`(?<![\p{L}\d])(?:(?:el|energi)?skatt(?!eintäkt)\p{L}*|skattekostnad\p{L}*|avgift\p{L}*|ersättning\p{L}*|straff\p{L}*|elkostnad\p{L}*|elpris\p{L}*)`,
  'iu',
);
const NEGATED = /(?:inte|ingen|inga|ej|aldrig)\s+(?:\p{L}+\s+)?$/iu;

/**
 * Whether a sentence says that the level the promise is about goes down or up: a change word next
 * to a tax, fee, benefit, penalty or price ("lägre skatt", "skatten på el ... minskar"). An
 * adjective describes the noun after it, so "ökade administrativa kostnader" is not about the tax;
 * a negated change ("minskar inte") is no change.
 */
function saysLevelChanges(sentence: string): boolean {
  for (const m of sentence.matchAll(CHANGE)) {
    const at = m.index!;
    const before = sentence.slice(0, at);
    const after = sentence.slice(at + m[0].length);
    if (NEGATED.test(before) || /^\s+(?:inte|ej)(?![\p{L}])/iu.test(after)) continue;
    const next = after.match(/^\s+((?:\p{L}+\s+)?\p{L}+)/u)?.[1] ?? '';
    if (CHANGE_ADJECTIVE.test(m[0]) && next) {
      if (LEVEL.test(next)) return true;
      if (!/^(?:än|med|till|för|på|av|i|och|eller|men|när|om)$/iu.test(next.split(/\s+/)[0]!)) {
        continue;
      }
    }
    if (LEVEL.test(before.slice(-60)) || LEVEL.test(after.slice(0, 25))) return true;
  }
  return false;
}
/** What a change is measured against: the sentence names its reference point. */
const CHANGE_REFERENCE = words([
  String.raw`jämfört med|jämfört mot|samma nivå|samma som|densamma|detsamma|oförändrad\p{L}*|uppräkn\p{L}*|annars hade|annars skulle|års nivå|i stället för|inte lägre|inte högre|ingen förändring|hindrar en höjning|stoppar en höjning`,
  String.raw`än (?:den |det )?(?:nivå\p{L}*|uppräkn\p{L}*|annars)|än (?:i dag|\d{4})`,
]);
/** The promise itself or what someone wants, not what a proposal does. */
const ABOUT_THE_PROMISE = words([
  String.raw`löfte\p{L}*|lova\p{L}*|lovar|lovade|vill|vilja|krav\p{L}*|kräver|efterfråga\p{L}*|önska\p{L}*`,
]);

export type NetChange = 'none' | 'some' | 'not_applicable';

/**
 * The starting-point rule (hemsida-k75u) for any text, once a call has found that the documents
 * leave the level where it stood when the promise was made (`net_change` "none"): a sentence that
 * says something goes down or up must say compared with what ("jämfört med den uppräknade nivån",
 * "samma nivå som 2026"), unless it is about the promise or what someone wants rather than about
 * what a proposal does.
 */
export function startingPointProblems(
  text: string,
  netChange: NetChange | undefined,
  opts: { statement?: boolean } = {},
): string[] {
  if (netChange !== 'none') return [];
  const changing = text
    .split(/(?<=[.!?])\s+/)
    .filter((s) => saysLevelChanges(s) && !ABOUT_THE_PROMISE.test(s));
  const out = changing
    .filter((s) => !CHANGE_REFERENCE.test(s) && !STATES_PROPOSAL.test(s))
    .map(
      (s) =>
        `presents a change although the documents leave the level where it stood when the promise was made; say compared with what (e.g. "jämfört med den uppräknade nivån, samma nivå som när löftet gavs"): "${s.slice(0, 160)}"`,
    );
  // A change measured only against what would otherwise have applied ("0,2 öre lägre än den
  // uppräknade nivån") reads as a cut on its own: the text must also say that the level is where
  // it stood when the promise was made (hemsida-agri).
  if (
    (opts.statement ?? true) &&
    out.length === 0 &&
    changing.length > 0 &&
    !STARTING_POINT_STATEMENT.test(text)
  ) {
    out.push(
      `measures a change only against what would otherwise have applied ("${changing[0]!.slice(0, 120)}"); the text must also say that the level is the same as when the promise was made, before the comparison (e.g. "Skatten blir samma som 2026, när löftet gavs. Jämfört med den uppräknade nivån ...")`,
    );
  }
  return out;
}

/**
 * A sentence that states the proposal or decision itself, with its figures ("Regeringen föreslår
 * att skatten sänks från 36,2 till 36,0 öre"): the order rule asks for it first, and the text's
 * other sentences must then state the starting level (the statement check below).
 */
const STATES_PROPOSAL = new RegExp(
  String.raw`från \d[\d,]*(?:\s+\p{L}+)*?\s+till \d|(?:föresl\p{L}*|beslut\p{L}*|sätts till|sätta till)[^.!?]*\d`,
  'iu',
);

/** A text that says the level is where it stood when the promise was made. */
const STARTING_POINT_STATEMENT = words([
  String.raw`samma nivå|samma som|densamma|detsamma|oförändrad\p{L}*|ingen förändring|ändras inte|ändrar inte|inte lägre|inte högre|lika hög|lika låg|när löftet gavs|\d{4} års nivå`,
]);

/** A sentence that concludes that something does not change. */
const NO_CHANGE_CLAIM = words([
  String.raw`ändrar inte|ändras inte|ingen förändring|ingen ändring|oförändrad\p{L}*|samma nivå|inte lägre|inte högre|sänks inte|höjs inte|sänker inte|höjer inte`,
]);

/**
 * A text that opens with a conclusion ("Propositionen ändrar inte elskatten jämfört med ...")
 * before saying what is proposed or decided: the reader is left asking what the change is. The
 * first sentence that concludes there is no change must also give the proposal itself, a figure
 * or a date (owner feedback on val2026-c-sank-elskatten, hemsida-agri).
 */
export function conclusionFirstProblems(text: string): string[] {
  const first = text.split(/(?<=[.!?])\s+/)[0] ?? '';
  if (!NO_CHANGE_CLAIM.test(first) || STATES_PROPOSAL.test(first) || figureNotYear(first)) {
    return [];
  }
  return [
    `opens with a conclusion ("${first.slice(0, 120)}"): say first what is proposed or decided (from what level, to what, from when), then what that means against the level when the promise was made`,
  ];
}

/** A figure other than a bare year ("36,0 öre", "1 februari"); "2026" alone states no proposal. */
function figureNotYear(sentence: string): boolean {
  return (sentence.match(/\d[\d,]*/g) ?? []).some((n) => !/^(?:19|20)\d{2}$/.test(n));
}

/** Commentary or critics' wishes, which are no step still missing for the promise. */
const REMAINING_COMMENTARY = words([
  String.raw`remissinstans\p{L}*|efterfråga\p{L}*|kritiser\p{L}*|kritik\p{L}*|invänd\p{L}*|avstyrk\p{L}*|menar att|anser att|vill se|önskar`,
]);
/** Says what is needed: a remaining line names the step or result still missing. */
const NEED_CUE = words([
  String.raw`behöver|måste|krävs|kräver|ska|saknas|inget beslut|ingen lag|inte beslutat|inte fattat`,
]);

const wordSet = (t: string) =>
  new Set(
    t
      .toLowerCase()
      .split(/[^\p{L}\d,]+/u)
      .filter((w) => w.length >= 4),
  );

/**
 * Problems with remaining lines that are not things that remain (owner feedback on
 * val2026-c-sank-elskatten): commentary on what a document does not do, critics' and consultation
 * bodies' wishes, and lines that repeat another. Each remaining line names a concrete step or
 * result still missing for the promise to be met.
 */
export function remainingLineProblems(
  lines: readonly string[],
): { index: number; problem: string }[] {
  const out: { index: number; problem: string }[] = [];
  const sets = lines.map(wordSet);
  lines.forEach((t, i) => {
    const commentary = REMAINING_COMMENTARY.exec(t);
    if (commentary) {
      out.push({
        index: i,
        problem: `commentary or someone's wish ("${commentary[0]}"), not a step still missing: name the action or result the promise still needs (e.g. "Elskatten behöver sänkas under 36,0 öre per kilowattimme, nivån när löftet gavs.")`,
      });
    } else if (NO_CHANGE_CLAIM.test(t) && !NEED_CUE.test(t)) {
      out.push({
        index: i,
        problem:
          'describes what a document does not change instead of what is still missing: name the action or result the promise still needs',
      });
    }
    for (let j = 0; j < i; j++) {
      const a = sets[i]!;
      const b = sets[j]!;
      const shared = [...a].filter((w) => b.has(w)).length;
      const union = new Set([...a, ...b]).size;
      if (union > 0 && shared / union >= 0.5) {
        out.push({
          index: i,
          problem: `repeats remaining line ${j + 1}: each line says something new`,
        });
        break;
      }
    }
  });
  return out;
}

/** A change from where things stood, as a call declares it; "none" wins over a later "some". */
export function mergeNetChange(
  a: NetChange | undefined,
  b: string | undefined,
): NetChange | undefined {
  if (a === 'none' || b === 'none') return 'none';
  if (b === 'some' || b === 'not_applicable') return a ?? b;
  return a;
}

/**
 * The years a text dates a step to: "i december 2025", "i 2025", "under 2025", "år 2025". A year
 * used as part of a name or a reference ("ramdirektivet från 2000", "Prop. 2025/26:313", "SFS
 * 2026:1895") is not a step's date.
 */
export function yearsIn(text: string): number[] {
  const plain = text.replace(/\d{4}\/\d{2}(?::\d+)?|\d{4}:\d+/g, ' ');
  const re = new RegExp(
    String.raw`(?<![\p{L}\d])(?:(?:januari|februari|mars|april|maj|juni|juli|augusti|september|oktober|november|december)|i|under|år)\s+((?:19|20)\d{2})(?!\d)`,
    'giu',
  );
  return [...plain.matchAll(re)].map((m) => Number(m[1]));
}

/** Digits with Swedish thousands spaces folded: "1 000 000" -> "1000000". */
function foldThousands(s: string): string {
  return s.replace(/(\d)[ \u00a0\u202f](?=\d{3}(?!\d))/g, '$1');
}

/** Swedish number words from ten up, by value; the figure check treats them like digits. */
const UNITS = ['', 'en', 'ett', 'två', 'tre', 'fyra', 'fem', 'sex', 'sju', 'åtta', 'nio'];
const UNIT_VALUES = [0, 1, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const TEENS: Record<string, number> = {
  tio: 10,
  elva: 11,
  tolv: 12,
  tretton: 13,
  fjorton: 14,
  femton: 15,
  sexton: 16,
  sjutton: 17,
  arton: 18,
  nitton: 19,
};
const TENS: Record<string, number> = {
  tjugo: 20,
  trettio: 30,
  fyrtio: 40,
  femtio: 50,
  sextio: 60,
  sjuttio: 70,
  åttio: 80,
  nittio: 90,
};
const BIG: Record<string, number> = { hundra: 100, etthundra: 100, tusen: 1000, ettusen: 1000 };
export const NUMBER_WORDS: ReadonlyMap<string, number> = new Map([
  ...Object.entries(TEENS),
  ...Object.entries(BIG),
  ...Object.entries(TENS).flatMap(([w, v]) =>
    UNITS.map((u, i) => [w + u, v + UNIT_VALUES[i]!] as const),
  ),
]);
const NUMBER_WORD_RE = new RegExp(
  String.raw`(?<![\p{L}\d])(${[...NUMBER_WORDS.keys()].sort((a, b) => b.length - a.length).join('|')})(?![\p{L}\d])`,
  'giu',
);

/**
 * The numbers in a text, as written but with thousands spaces folded ("36,0", "1500", "2027"), and
 * Swedish number words from ten up as digits ("tolv" -> "12"): a figure written as a word is still
 * a figure the documents must contain.
 */
export function numbersIn(text: string): string[] {
  // Digits glued to letters ("HE0334", "SkU5") are ids, not figures, and so are designations
  // ("SFS 2026:1895", "Prop. 2026/27:34").
  const plain = text.replace(/\d{4}(?:\/\d{2})?:\d+/g, ' ');
  const digits = [
    ...foldThousands(plain).matchAll(/(?<![\p{L}\d,])\d+(?:,\d+)?(?![\p{L}\d])/gu),
  ].map((m) => m[0]);
  const named = [...plain.matchAll(NUMBER_WORD_RE)].map((m) =>
    String(NUMBER_WORDS.get(m[1]!.toLowerCase())),
  );
  return [...digits, ...named];
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * True when `n` occurs in `text` as a whole number ("36,0" is not found in "136,05"), in digits or
 * as a Swedish number word ("12" is found in "tolv år").
 */
export function containsNumber(text: string, n: string): boolean {
  if (new RegExp(`(?<![\\d,])${escapeRe(n)}(?!\\d|,\\d)`).test(foldThousands(text))) return true;
  const value = /^\d+$/.test(n) ? Number(n) : NaN;
  const names = [...NUMBER_WORDS].filter(([, v]) => v === value).map(([w]) => w);
  return (
    names.length > 0 &&
    new RegExp(String.raw`(?<![\p{L}\d])(?:${names.join('|')})(?![\p{L}\d])`, 'iu').test(text)
  );
}

/** Numbers in `text` that none of `sources` contains. Single digits are left alone ("1 april"). */
export function unsupportedNumbers(text: string, sources: readonly string[]): string[] {
  return [...new Set(numbersIn(text))].filter(
    (n) => n.replace(',', '').length > 1 && !sources.some((s) => containsNumber(s, n)),
  );
}

/** The full texts a list of cite ids points to (Riksdag documents and the source's pages). */
export function citedTexts(ctx: AnalysisContext, cites: readonly string[]): string[] {
  return cites.flatMap((c) => {
    if (ctx.source && c === ctx.source.id) return ctx.source.pages;
    const d = ctx.documents.find((x) => x.id === c);
    return d ? [d.fullText] : [];
  });
}

/** Why a quote cannot be used, or undefined when it is verbatim in the document or source it names. */
export function quoteProblem(
  ctx: AnalysisContext,
  quote: string,
  sourceId: string,
): string | undefined {
  const q = quote.trim();
  if (q.length > 400) return 'quote longer than 400 characters';
  const doc = ctx.documents.find((d) => d.id === sourceId && !NUMBER_KINDS.has(d.kind));
  const isSource = ctx.source !== undefined && sourceId === ctx.source.id;
  if (!doc && !isSource) return `quote source "${sourceId}" is not in the material`;
  if (doc && !quoteFoundInText(q, doc.fullText))
    return 'quote is not verbatim in the cited document';
  if (
    isSource &&
    (q.length < 40 || !ctx.source!.pages.some((pg) => quoteMatchKind(pg, q) === 'exact'))
  ) {
    return 'quote is not verbatim in the source';
  }
  return undefined;
}

/** A retry prompt: the first answer's problems, so the model can fix them. */
export function retryPrompt(base: string, problems: readonly string[]): string {
  return `${base}\n\nDitt förra svar hade de här problemen. Skriv om hela svaret och åtgärda dem (lämna hellre ett fält tomt än att bryta mot reglerna):\n${problems
    .map((p) => `- ${p}`)
    .join('\n')}`;
}
