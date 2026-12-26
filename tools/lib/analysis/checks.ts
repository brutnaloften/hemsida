/**
 * Output checks shared by every analysis writer (bead hemsida-jpgr, docs/design/analys-page.md,
 * "Sections: content, inputs, grounding"). Banned everywhere: verdict labels, document ids in prose,
 * words about the material ("underlaget", "utdrag"), the English em dash, editorialising words, time
 * criticism during a running term, figures that the cited documents do not contain, and claims that
 * something is missing without a cited document. Ported from draft PR #579 (hemsida-feou).
 */
import { quoteFoundInText } from '../data-review/retry-judge.ts';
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
/** The English em dash, and "AI" (case matters: "ai" is no word, but "AI" is). */
export const BANNED_MARKS = /—|(?<![\p{L}\d])AI(?![\p{L}\d])/u;
/** Words about the material itself ("i de utdrag som finns"), which the reader never sees. */
export const META_WORDS = words([String.raw`utdrag\p{L}*|underlaget|anteckning\p{L}*`]);
export const DOK_ID_IN_TEXT = /\b(?:H[A-Z0-9]{2}\d{1,4}[A-Za-zÅÄÖåäö]*\d*|sfs-\d{4}-\d+)\b/;

/**
 * Problems every visitor-facing text shares. `negative` marks a text that argues against or lists
 * a gap: during a running term it may not fault time.
 */
export function commonProblems(
  text: string,
  opts: { termRunning: boolean; negative?: boolean },
): string[] {
  const out: string[] = [];
  const time =
    (opts.termRunning ? ONLY_A_PROPOSAL.exec(text) : null) ??
    (opts.termRunning && opts.negative ? TIME_CRITICISM.exec(text) : null);
  if (time) {
    out.push(`faults time or calls something only a proposal during a running term ("${time[0]}")`);
  }
  if (VERDICT_WORDS.test(text)) out.push(`names the verdict ("${VERDICT_WORDS.exec(text)![0]}")`);
  const editorial = EDITORIAL.exec(text) ?? BANNED_MARKS.exec(text);
  if (editorial) out.push(`editorialising or banned mark ("${editorial[0]}")`);
  if (DOK_ID_IN_TEXT.test(text)) out.push('names a document id');
  if (META_WORDS.test(text)) out.push(`talks about the material ("${META_WORDS.exec(text)![0]}")`);
  return out;
}

/** Digits with Swedish thousands spaces folded: "1 000 000" -> "1000000". */
function foldThousands(s: string): string {
  return s.replace(/(\d)[ \u00a0\u202f](?=\d{3}(?!\d))/g, '$1');
}

/** The numbers in a text, as written but with thousands spaces folded ("36,0", "1500", "2027"). */
export function numbersIn(text: string): string[] {
  // Digits glued to letters ("HE0334", "SkU5") are ids, not figures, and so are designations
  // ("SFS 2026:1895", "Prop. 2026/27:34").
  const plain = text.replace(/\d{4}(?:\/\d{2})?:\d+/g, ' ');
  return [...foldThousands(plain).matchAll(/(?<![\p{L}\d,])\d+(?:,\d+)?(?![\p{L}\d])/gu)].map(
    (m) => m[0],
  );
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** True when `n` occurs in `text` as a whole number ("36,0" is not found in "136,05"). */
export function containsNumber(text: string, n: string): boolean {
  return new RegExp(`(?<![\\d,])${escapeRe(n)}(?!\\d|,\\d)`).test(foldThousands(text));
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
