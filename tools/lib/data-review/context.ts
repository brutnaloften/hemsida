/**
 * Layer (b)'s context builder (epic hemsida-bss6, design D-1b, D-12): pure, given its inputs, so it
 * needs no network or filesystem access and runs entirely from fixtures in tests. Builds the
 * per-promise-file context that the billed judge (`./judge.ts`) sees: the promise, base vs head
 * verdict/reasoning, the evidence diff, and for every NEW Riksdag evidence document a header with
 * live status plus its tier-1 extract (`extractTier1`) AND extra passages from the document's FULL
 * text chosen by stems taken from the head reasoning.
 *
 * The extra passages are the point, not a nice-to-have: the link judge (`tools/lib/link/judge.ts`)
 * that set the original evidence label only ever saw the tier-1 extract, so a reviewer limited to
 * the same extract shares its blind spots. PR #326's human-dispatched reviewer caught several
 * findings only by grepping the full text and checking live document status — this builder gives
 * the billed judge the same reach, deterministically, with no extra model call.
 */
import { REVERSED_ABSENCE, type DocMeta } from './checks.ts';
import { pickPassages, cleanStems, type Passage } from '../absence-audit.ts';
import { extractTier1 } from '../riksdag-tier1.ts';
import { renderEvidence } from '../link/inputs.ts';
import { parseRiksdagText } from '../riksdag-text.ts';
import { absenceSentences } from '../write-reasoning.ts';
import {
  isCurrent,
  isRiksdagEvidence,
  shownProgressLists,
  type Evidence,
  type Progress,
  type PromiseRecord,
  type RiksdagEvidence,
} from '../schema.ts';
import type { Finding } from './types.ts';

/** Per-document text budget (tier-1 extract), same scale as the link judge's `evidence.max_tokens`. */
export const DEFAULT_MAX_CHARS_PER_DOC = 12_000;
/** Full-text passages kept per document / across all documents (same defaults as `pickPassages`). */
export const DEFAULT_PASSAGES_PER_DOC = 5;
export const DEFAULT_TOTAL_PASSAGES = 12;
/** Full-text paragraphs shorter than this are noise (page numbers, running headers); same threshold
 * `tools/audit-absence-claims.ts` uses. */
const MIN_PARAGRAPH_LENGTH = 40;

/**
 * Broader than `./checks.ts`'s private `DECISION_CLAIM` (which only needs the narrow "fattade
 * beslut" / "sagt ja" wording for its own false-positive-averse hard check): this one also has to
 * catch the most common real decision wording so its SENTENCE still gets searched for full-text
 * passages, even when the decision claim itself is not false. "riksdagen biföll" alone is the most
 * common decision phrasing in real reasoning (code review round 1 on this bead: ~240 occurrences
 * across 2022-2026/2026-2030); "godkände", "antog" and "har beslutat" are common variants, and
 * "avslog" is the negative case (a rejected proposal, still a real decision to check). */
const DECISION_CLAIM =
  /riksdagen\s+(?:fattade|har\s+fattat)\s+(?:ett\s+)?beslut|riksdagen\s+(?:har\s+)?beslutade|riksdagen\s+har\s+sagt\s+ja|riksdagen\s+(?:har\s+)?(?:biföll|bifallit|godkände|godkänt|antog|antagit|avslog|avslagit|har\s+beslutat)\b/i;

/** A number or Swedish-notation amount, e.g. "250" or "1,445" (comma as decimal separator) — the
 * `unit_error` check's own false positives are exactly this shape (PR #326 C3). Unlike the word
 * stems below, numbers are searched for across the WHOLE reasoning (see `reasoningStems`), because
 * a real unit-error number (PR #326's "1,445 miljoner kronor samt en beställningsbemyndigande på
 * 2,180 miljoner", val2026-s-ta-fram-en-vattenstrategi...) typically sits in an ordinary
 * descriptive sentence, not one that itself makes an absence or decision claim — restricting
 * numbers to flagged sentences the way words are (code review round 2 on this bead) silently
 * dropped exactly the case this builder exists to catch. */
const NUMBER_STEM = /\b\d{1,3}(?:\s\d{3})+\b|\d+,\d+|\d+/g;
// The FIRST group of a space-grouped number is bounded to 1-3 digits (`\b\d{1,3}`, word-boundary
// anchored) and every CONTINUATION group must be exactly 3 digits (standard Swedish thousands
// grouping, "445"/"000" in "1 445 000"): without the 1-3 bound on the first group, "2027 1 445"
// (a year immediately followed by an unrelated amount, which happens whenever a decision date and
// an amount sit in the same sentence) could still join into one token, and a stricter 3-digit-only
// first group would instead have missed a genuine short amount like "1 445" (round 4's own fix,
// `\d+(?:\s\d{3})+`, still merged "2027 445 000" into one "2027445000" stem — the 1-3 bound here
// closes that gap, round 5). A real Swedish thousands group is never 1, 2 or 4+ digits past the
// first, so this never rejects a genuine amount.

/** A number shaped exactly like a plausible year (1900-2099) with no separators -- "2026",
 * "2027" -- is dropped from the stem set entirely (code review round 3): nearly every paragraph
 * of a budget document mentions the current/coming fiscal years, so keeping them as stems swamps
 * the ranking with dozens of equally-scoring, irrelevant paragraphs and buries the one that
 * actually carries the real (and much rarer) amount the reasoning is about. */
function isYearLike(n: string): boolean {
  return /^(19|20)\d{2}$/.test(n);
}

/** Common Swedish connective/boilerplate words that carry no topic information on their own: the
 * absence/decision claim trigger words themselves ("nämns", "beslut", "riksdagen", ...; they
 * exist to FIND the sentence, not to describe what it is about) plus ordinary function words.
 * Excluding them (code review round 3's "dokumentet, visar, förslag, gäller, löftet, eftersom"
 * example) stops them diluting the ranking the same way a year number does: a stem that occurs on
 * nearly every page of a budget proposition is worse than useless for finding one relevant
 * paragraph. */
const STOPWORDS = new Set([
  'detta',
  'denna',
  'dessa',
  'dock',
  'bland',
  'annat',
  'genom',
  'under',
  'inom',
  'kring',
  'sedan',
  'sådan',
  'sådant',
  'sådana',
  'finns',
  'vilket',
  'vilken',
  'vilka',
  'blivit',
  'kommer',
  'skulle',
  'kunna',
  'samma',
  'redan',
  'även',
  'mycket',
  'flera',
  'någon',
  'något',
  'några',
  'mest',
  'delen',
  'delar',
  'eller',
  'också',
  'samt',
  'enligt',
  'eftersom',
  'därför',
  'löftet',
  'löfte',
  'löftets',
  'dokumentet',
  'dokument',
  'visar',
  'förslag',
  'förslaget',
  'förslagen',
  'gäller',
  'särskilt',
  'riksdagen',
  'riksdagens',
  'regeringen',
  'regeringens',
  'propositionen',
  'propositionens',
  'budgetpropositionen',
  // Common Swedish function words that are short enough, and frequent enough across any budget
  // document, to swamp the ranking as badly as a year number does (code review round 5 on this
  // bead: the reviewer checked every flagged sentence's word stems against the real fixtures and
  // found "till" alone matches 34% of all real paragraphs; "inga"/"ingen" each match ~550 because
  // they are substrings of common "-ningar"/"-ningen" word endings).
  'till',
  'inga',
  'ingen',
  'inget',
  'november',
  'december',
  'januari',
  'februari',
  'inte',
  'nämns',
  'nämner',
  'framgår',
  'ingår',
  'saknas',
  'berörs',
  'täcks',
  'anges',
  'omfattas',
  'regleras',
  'uttrycks',
  'visas',
  'genomförs',
  'föreslås',
  'behandlas',
  'diskuteras',
  'innehålls',
  'beslut',
  'beslutet',
  'besluten',
  'beslutade',
  'fattade',
  'biföll',
  'bifallit',
  'godkände',
  'godkänt',
  'antog',
  'antagit',
  'avslog',
  'avslagit',
  'beslutat',
  // Function words seen in real reasonings that are substrings of common words ("före" in
  // "företag"/"förebygga", "vara" in "varaktig"): each matches 7-12% of a real budget document's
  // paragraphs (hemsida-a41w, measured on HE031d22).
  'från',
  'före',
  'vara',
  'görs',
]);

/** Words that negate an absence claim; the claim's subject is the content word nearest before one. */
const NEGATION = /^(?:inte|ej|ingen|inget|inga|saknas|saknar)$/;

/** Content words (4+ letters, not stopwords, not pure digits) of one sentence, lowercased, in order. */
function contentWords(sentence: string): { word: string; index: number }[] {
  const out: { word: string; index: number }[] = [];
  const all = sentence.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  all.forEach((w, index) => {
    if (w.length >= 4 && !STOPWORDS.has(w) && !/^\d+$/.test(w)) out.push({ word: w, index });
  });
  return out;
}

/**
 * The subject of one absence-claim sentence: the content word nearest before its first negation
 * ("Skogsskyddet nämns inte", "eftersom urskogar inte nämns"), else the first content word after it
 * ("inga steg för ..."), else the first content word. Undefined when the sentence has none.
 */
export function absenceSubject(sentence: string): string | undefined {
  const all = sentence.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const neg = all.findIndex((w) => NEGATION.test(w));
  const words = contentWords(sentence);
  if (neg < 0) return words[0]?.word;
  const before = words.filter((w) => w.index < neg);
  return before.at(-1)?.word ?? words.find((w) => w.index > neg)?.word;
}

function sentencesOf(text: string): string[] {
  return text.split(/(?<=[.!?])\s+/).filter((s) => s.trim() !== '');
}

/**
 * Every sentence making an absence claim: `absenceSentences`'s strict rule plus the reversed word
 * order it misses (`REVERSED_ABSENCE`, exported from `./checks.ts` — PR #326's real
 * "urskogar inte nämns särskilt", val2026-c-skydda-urskogar, is exactly this shape and was the
 * concrete case code review round 2 found this builder still missed). Dedupe by containment, same
 * as `./checks.ts`'s `checkFalseAbsenceClaim`: `absenceSentences` strips a small "inget beslut"
 * fragment out of its own output, so it is not always an exact string match for the raw sentence.
 */
function absenceClaimSentences(reasoning: string): string[] {
  const sentences = absenceSentences(reasoning);
  for (const s of sentencesOf(reasoning)) {
    if (!REVERSED_ABSENCE.test(s)) continue;
    if (sentences.some((existing) => s.includes(existing) || existing.includes(s))) continue;
    sentences.push(s);
  }
  return sentences;
}

/**
 * Search stems for `pickPassages`, deterministic (no model call): the words (4+ letters) found in
 * the reasoning's absence-claim sentences (`absenceClaimSentences` above) and decision-claim
 * sentences (`DECISION_CLAIM` above) — the two claim categories the full text must confirm or
 * refute — plus every number/amount found anywhere in the reasoning (see `NUMBER_STEM`'s comment
 * on why those are not restricted to flagged sentences). Exported for the judge's tests.
 */
export function reasoningStems(reasoning: string): string[] {
  const { absence, other } = reasoningStemGroups(reasoning);
  return cleanStems([...new Set([...absence.flatMap((g) => g.stems), ...other])]);
}

/** One absence-claim sentence's word stems and the claim's subject (`absenceSubject`). */
export interface AbsenceStemGroup {
  subject: string;
  stems: string[];
}

/**
 * `reasoningStems` split by origin: each absence-claim sentence's word stems with its subject, and
 * the stems that are always searched (decision-claim sentences' words and every number).
 * `buildReviewContext` drops an absence group whose subject occurs in none of the new documents: a
 * TRUE absence claim's other words ("medel", "anvisas", "satsning") are generic and would otherwise
 * return unrelated passages (hemsida-a41w).
 */
export function reasoningStemGroups(reasoning: string): {
  absence: AbsenceStemGroup[];
  other: string[];
} {
  // `\p{N}` in the word pattern lets a word stem keep internal digits (e.g. "covid19"), but a
  // PURE digit run must be excluded here: numbers are handled uniformly below via `NUMBER_STEM`
  // (including the year-drop and multi-group normalization), so letting this pattern also catch
  // a bare "2026" would re-introduce the year-noise problem through a second path.
  const wordsOf = (s: string) => contentWords(s).map((w) => w.word);
  const absence: AbsenceStemGroup[] = [];
  for (const s of absenceClaimSentences(reasoning)) {
    const subject = absenceSubject(s);
    if (subject !== undefined) absence.push({ subject, stems: cleanStems(wordsOf(s)) });
  }
  const decisionWords = sentencesOf(reasoning)
    .filter((s) => DECISION_CLAIM.test(s))
    .flatMap(wordsOf);
  const numbers = (reasoning.match(NUMBER_STEM) ?? [])
    .map((n) => n.trim())
    .filter((n) => !isYearLike(n));
  return { absence, other: cleanStems([...new Set([...decisionWords, ...numbers])]) };
}

/**
 * Strips thousands/decimal punctuation BETWEEN two digits (plain space, no-break space, comma,
 * period) so a number compares equal regardless of which notation it used: the reasoning's
 * "1,445" (Swedish decimal comma) and the source document's "1 445" (Swedish thousands space) both
 * normalize to "1445" — exactly the PR #326 C3 ambiguity this builder exists to let the judge
 * check. Used only to MATCH a stem against a paragraph (`buildReviewContext` below); the passage
 * shown to the judge is always the ORIGINAL, un-normalized paragraph text, substituted back in
 * after matching, so Swedish readers do not see a mangled number.
 */
export function normalizeDigits(s: string): string {
  return s.replace(/(?<=\d)[\s.,]+(?=\d)/g, '');
}

const DIGIT_STEM = /^[\d.,\s]+$/;
/** A word stem shorter than or equal to this is never trimmed (see `toSearchStem`): there is no
 * inflectional ending left to strip off a word this short without destroying it. */
const WORD_STEM_MIN_KEPT_LEN = 6;
/** At most this many trailing characters are trimmed off a word stem — a bounded SUFFIX trim,
 * not a fixed-length prefix cut (code review round 4): cutting every long word down to its first
 * 6 characters collapsed long Swedish compounds ("skogsskyddet" -> "skogss") into a generic
 * fragment that matched a completely unrelated word ("Skogsstyrelsen") in 17 real paragraphs —
 * for a TRUE absence claim (the topic really is absent) this fed the judge spurious "nearby"
 * passages instead of correctly finding none, the opposite failure mode this bead exists to
 * prevent. Trimming a bounded suffix instead keeps most of a long compound intact while still
 * dropping a plausible Swedish inflectional ending ("-ar", "-en", "-et", "-arna", "-ens"): both
 * ends of this file's tests are satisfied with the same constant — "urskogar" (8 chars) still
 * reduces to "urskog" (keep 6, trim 2 within the 3-char allowance), and "skogsskyddet" (12 chars)
 * keeps 9 of its 12 characters ("skogsskyd"), which no longer collides with "Skogsstyrelsen".
 */
const WORD_STEM_MAX_TRIM = 3;

/**
 * The actual string passed to `pickPassages`, derived from one `reasoningStems` entry: a number
 * stem is run through `normalizeDigits` (so it matches the source document's own notation); a
 * word stem has at most `WORD_STEM_MAX_TRIM` trailing characters removed, down to a floor of
 * `WORD_STEM_MIN_KEPT_LEN`, a crude but effective stand-in for Swedish inflection (code review
 * round 3: the real document said "urskog", the reasoning said "urskogar", and a literal
 * substring match between the two failed in both directions; round 4: a fixed-length prefix cut
 * was too aggressive on longer compounds, see `WORD_STEM_MAX_TRIM`'s comment). The caller filters
 * out a result shorter than 3 characters (e.g. "1,5" -> "15"), the same floor `cleanStems` already
 * applies to the un-normalized stems.
 */
export function toSearchStem(stem: string): string {
  if (DIGIT_STEM.test(stem)) return normalizeDigits(stem);
  const keep = Math.max(WORD_STEM_MIN_KEPT_LEN, stem.length - WORD_STEM_MAX_TRIM);
  return stem.slice(0, keep);
}

/** Live-status summary of one document for the header line, or 'unknown' when no `docMeta` entry. */
export interface DocumentLiveStatus {
  decided: boolean;
  /** The latest `BES` activity that has happened, for a decided document. */
  decisionDate?: string;
}

/** Context for one NEW Riksdag evidence document: header, tier-1 extract, and full-text passages. */
export interface ReviewDocument {
  dok_id: string;
  doktyp: string;
  designation: string;
  title: string;
  date: string;
  /** `undefined` when `docMeta` had no entry for this document (unknown live status). */
  live: DocumentLiveStatus | undefined;
  /** Tier-1 extract (`extractTier1`, rendered like `renderEvidence`), cut to `maxCharsPerDoc`. */
  tier1Text: string;
  /** Best full-text passages for the reasoning's absence/decision claim stems; empty if no raw text
   * was given for this document or no stem matched. */
  passages: Passage[];
  /** Verbatim passages the caller chose (`BuildReviewContextInput.furtherPassages`). */
  furtherPassages?: readonly string[];
}

/** One evidence entry changed between base and head (same kind/key, different content). */
export interface ChangedEvidence {
  before: Evidence;
  after: Evidence;
}

/** New vs base evidence, split the way the prompt renders them (design D-1b: full JSON of new
 * entries, base entries as a one-line list). */
export interface EvidenceDiff {
  added: Evidence[];
  removed: Evidence[];
  changed: ChangedEvidence[];
  /** Entries present on both sides, unchanged, rendered as one line each. */
  unchanged: Evidence[];
}

export interface ReviewContext {
  path: string;
  promise: {
    title: string;
    description: string;
    type: string;
    parties: readonly string[];
    roles: Readonly<Record<string, string>>;
  };
  base: { verdict: string; reasoning: string } | undefined;
  head: { verdict: string; reasoning: string };
  evidenceDiff: EvidenceDiff;
  documents: ReviewDocument[];
  preflightFindings: readonly Finding[];
  /**
   * The head's Klart / Återstår / Motverkar lists (hemsida-jpgr), only when they are current (their
   * `basis` matches the head promise), not `omitted` and shown under the list rule
   * (`shownProgressLists`): a list the site does not show has nothing to judge. `changed` is false when base has the same, current lists.
   */
  progress?: {
    changed: boolean;
    done: ProgressLines;
    remaining: ProgressLines;
    against: ProgressLines;
  };
}

type ProgressLines = Progress['done'];

/** The head's progress lists as the promise page shows them, or undefined when it shows none. */
export function reviewProgress(
  base: PromiseRecord | undefined,
  head: PromiseRecord,
): ReviewContext['progress'] {
  // Only what the promise page shows (src/lib/progress-view.ts): a current, not `omitted` record,
  // filtered by the owner's list rule (`shownProgressLists`: a list verdict, a decided Klart line and
  // an Återstår line). Without the promise date here, a Klart line on a document from before the
  // promise is still shown to the reviewer, which only errs towards judging more.
  const shown = (x: PromiseRecord | undefined) =>
    x?.progress && !x.progress.omitted && isCurrent(x, x.progress)
      ? shownProgressLists({ ...x, progress: x.progress })
      : undefined;
  const p = shown(head);
  if (!p) return undefined;
  const lists = (x: Pick<Progress, 'done' | 'remaining' | 'against'>) =>
    JSON.stringify([x.done, x.remaining, x.against]);
  const before = shown(base);
  return {
    changed: before === undefined || lists(before) !== lists(p),
    done: p.done,
    remaining: p.remaining,
    against: p.against,
  };
}

/** A stable identity for one evidence entry, so the diff can tell "same entry, changed" from
 * "removed + added". Riksdag evidence keys on `dok_id` (unique by design); the other three kinds key
 * on their own stable reference (agreement source, anslag code+release, statistic series id). */
export function evidenceKey(e: Evidence): string {
  if (isRiksdagEvidence(e)) return `riksdag:${e.dok_id}`;
  if (e.kind === 'agreement') return `agreement:${e.source}`;
  if (e.kind === 'budget') return `budget:${e.anslag.kod}:${e.anslag.release}`;
  return `statistic:${e.series}`;
}

/** The evidence diff between `base` and `head` (design D-1b), keyed by `evidenceKey`. Pure. */
export function diffEvidence(
  base: readonly Evidence[] | undefined,
  head: readonly Evidence[],
): EvidenceDiff {
  const baseByKey = new Map((base ?? []).map((e) => [evidenceKey(e), e]));
  const headByKey = new Map(head.map((e) => [evidenceKey(e), e]));
  const added: Evidence[] = [];
  const changed: ChangedEvidence[] = [];
  const unchanged: Evidence[] = [];
  for (const [key, after] of headByKey) {
    const before = baseByKey.get(key);
    if (before === undefined) added.push(after);
    else if (JSON.stringify(before) !== JSON.stringify(after)) changed.push({ before, after });
    else unchanged.push(after);
  }
  const removed = [...baseByKey.entries()].filter(([key]) => !headByKey.has(key)).map(([, e]) => e);
  return { added, removed, changed, unchanged };
}

/** The riksdag evidence entries that are new on `head` (not present, by `dok_id`, on `base`). */
function newRiksdagEvidence(diff: EvidenceDiff): RiksdagEvidence[] {
  return diff.added.filter(isRiksdagEvidence);
}

function liveStatusOf(meta: DocMeta[string] | undefined): DocumentLiveStatus | undefined {
  if (meta === undefined) return undefined;
  const decision = meta.notes.find((n) => n.kod === 'rdbeslut' && n.text.trim() !== '');
  if (!decision) return { decided: false };
  const decisionDate = meta.activities
    .filter((a) => a.kod === 'BES' && a.status === 'inträffat')
    .map((a) => a.datum.slice(0, 10))
    .sort()
    .at(-1);
  return decisionDate ? { decided: true, decisionDate } : { decided: true };
}

export interface BuildReviewContextInput {
  /** Repo-relative path, e.g. `src/data/2026-2030/promises/<id>.json`; carried through for findings/report. */
  path: string;
  base: PromiseRecord | undefined;
  head: PromiseRecord;
  /** Live document status for every riksdag dok_id cited as NEW evidence on `head` (same shape `./checks.ts` uses). */
  docMeta: DocMeta;
  /** Raw cached text (`tools/out/riksdag-text/<dok_id>.xml`) of every NEW riksdag evidence document,
   * keyed by `dok_id`; a missing key means the text could not be fetched (noted, not thrown). */
  rawTextByDokId: Readonly<Record<string, string>>;
  /** Preflight findings already found for this file (`./checks.ts`'s `runPreflight`); listed as
   * items the judge must explicitly confirm or dismiss. */
  preflightFindings: readonly Finding[];
  maxCharsPerDoc?: number;
  passagesPerDoc?: number;
  totalPassages?: number;
  furtherPassages?: Readonly<Record<string, readonly string[]>>;
}

/**
 * Builds the per-promise review context (design D-1b). Pure: every input is given, nothing is
 * fetched here. `rawTextByDokId` entries missing for a NEW document simply get no passages (the
 * tier-1 extract alone is still useful, and a missing-text case is rare enough not to fail the
 * whole file over).
 */
export function buildReviewContext(input: BuildReviewContextInput): ReviewContext {
  const {
    path,
    base,
    head,
    docMeta,
    rawTextByDokId,
    preflightFindings,
    maxCharsPerDoc = DEFAULT_MAX_CHARS_PER_DOC,
    passagesPerDoc = DEFAULT_PASSAGES_PER_DOC,
    totalPassages = DEFAULT_TOTAL_PASSAGES,
  } = input;

  const evidenceDiff = diffEvidence(base?.evidence, head.evidence);
  const progress = reviewProgress(base, head);
  const newDocs = newRiksdagEvidence(evidenceDiff);
  // Every stem is run through `toSearchStem` (digit normalization for a number, a bounded suffix
  // trim for a word) before matching; a result shorter than 3 characters (e.g. "1,5" -> "15") is
  // dropped, the same floor `cleanStems` already applies to the un-normalized stems. Paragraphs
  // also go through `normalizeDigits`, so a number stem matches regardless of which thousands/
  // decimal notation either side used; a map back from the normalized paragraph to its ORIGINAL
  // text restores the real formatting for display (`pickPassages`'s `Passage.text` would
  // otherwise be the mangled, digit-stripped copy).
  const originalByNormalized = new Map<string, string>();

  // Passages are picked once across all new documents (pickPassages caps per-doc and overall), so a
  // stem that matches several documents does not starve the others.
  const paragraphsByDokId = new Map<string, string[]>();
  for (const doc of newDocs) {
    const raw = rawTextByDokId[doc.dok_id];
    const originals = raw
      ? parseRiksdagText(raw)
          .map((p) => p.text)
          .filter((t) => t.length > MIN_PARAGRAPH_LENGTH)
      : [];
    const normalized = originals.map((t) => {
      const n = normalizeDigits(t);
      originalByNormalized.set(n, t);
      return n;
    });
    paragraphsByDokId.set(doc.dok_id, normalized);
  }
  // A stem is checked against STOPWORDS again after trimming ("beslutats" -> "beslut"), and an
  // absence claim's words only count when its subject occurs in some new document (see
  // `reasoningStemGroups`).
  const keep = (s: string) => s.length >= 3 && !STOPWORDS.has(s);
  const lowered = [...paragraphsByDokId.values()].flat().map((p) => p.toLowerCase());
  const occurs = (s: string) => lowered.some((p) => p.includes(s));
  const groups = reasoningStemGroups(head.verdict.reasoning);
  const stems = [
    ...new Set(
      [
        ...groups.other,
        ...groups.absence.filter((g) => occurs(toSearchStem(g.subject))).flatMap((g) => g.stems),
      ]
        .map(toSearchStem)
        .filter(keep),
    ),
  ];
  const allPassages =
    stems.length > 0
      ? pickPassages(
          newDocs.map((d) => ({
            designation: d.designation,
            paragraphs: paragraphsByDokId.get(d.dok_id) ?? [],
          })),
          stems,
          passagesPerDoc,
          totalPassages,
        ).map((p) => ({ ...p, text: originalByNormalized.get(p.text) ?? p.text }))
      : [];

  const documents: ReviewDocument[] = newDocs.map((doc) => {
    const raw = rawTextByDokId[doc.dok_id];
    const tier1Text = raw
      ? renderEvidence(extractTier1(doc.dok_id, doc.kind, raw), doc.title, maxCharsPerDoc)
      : `Typ: ${doc.kind}\nTitel: ${doc.title}\nDokument-id: ${doc.dok_id}\n\n(ingen cachad text tillgänglig för dokumentet)`;
    return {
      dok_id: doc.dok_id,
      doktyp: doc.kind,
      designation: doc.designation,
      title: doc.title,
      date: doc.date,
      live: liveStatusOf(docMeta[doc.dok_id]),
      tier1Text,
      passages: allPassages.filter((p) => p.designation === doc.designation),
      ...(input.furtherPassages?.[doc.dok_id]?.length
        ? { furtherPassages: input.furtherPassages[doc.dok_id] }
        : {}),
    };
  });

  return {
    path,
    promise: {
      title: head.title,
      description: head.description,
      type: head.type,
      parties: head.parties,
      roles: head.roles as Readonly<Record<string, string>>,
    },
    base: base ? { verdict: base.verdict.value, reasoning: base.verdict.reasoning } : undefined,
    head: { verdict: head.verdict.value, reasoning: head.verdict.reasoning },
    evidenceDiff,
    documents,
    preflightFindings,
    ...(progress ? { progress } : {}),
  };
}

/** One-line summary of an evidence entry for the base-entries list and the changed/removed sections. */
function oneLine(e: Evidence): string {
  if (isRiksdagEvidence(e))
    return `${e.kind} ${e.designation} (${e.dok_id}), relevance ${e.relevance}`;
  if (e.kind === 'agreement') return `agreement ${e.source}, outcome ${e.outcome}`;
  if (e.kind === 'budget') return `budget ${e.anslag.namn} (${e.anslag.kod})`;
  return `statistic ${e.series}`;
}

/**
 * Deterministic rendering of a `ReviewContext` into the text the judge reads (everything except the
 * verdict rules and checklist, which `./prompt.ts` adds). New evidence gets its full JSON (the judge
 * needs the exact fields to check, e.g. `relevance`, `figures`); base/unchanged/removed entries are a
 * one-line list, per design D-1b.
 */
export function renderReviewContext(ctx: ReviewContext): string {
  const parts: string[] = [];
  parts.push(
    `Promise\nPath: ${ctx.path}\nTitle: ${ctx.promise.title}\nType: ${ctx.promise.type}\nParties: ${ctx.promise.parties.join(', ')}\n${ctx.promise.description}`,
  );
  parts.push(
    `Verdict\nBase: ${ctx.base ? ctx.base.verdict : '(new promise file)'}\nHead: ${ctx.head.verdict}`,
  );
  if (ctx.base) parts.push(`Base reasoning:\n${ctx.base.reasoning}`);
  parts.push(`Head reasoning:\n${ctx.head.reasoning}`);

  const { added, removed, changed, unchanged } = ctx.evidenceDiff;
  parts.push(
    [
      'Evidence diff',
      `New entries (full):\n${added.length ? JSON.stringify(added, null, 2) : '(none)'}`,
      `Changed entries (before -> after):\n${
        changed.length
          ? changed.map((c) => `- ${oneLine(c.before)} -> ${oneLine(c.after)}`).join('\n')
          : '(none)'
      }`,
      `Removed entries:\n${
        removed.length
          ? removed
              .map(oneLine)
              .map((s) => `- ${s}`)
              .join('\n')
          : '(none)'
      }`,
      `Unchanged base entries:\n${
        unchanged.length
          ? unchanged
              .map(oneLine)
              .map((s) => `- ${s}`)
              .join('\n')
          : '(none)'
      }`,
    ].join('\n\n'),
  );

  if (ctx.documents.length) {
    for (const doc of ctx.documents) {
      const liveLine =
        doc.live === undefined
          ? 'Live status: unknown (no dokumentstatus given)'
          : `Live status: ${doc.live.decided ? `decided (rdbeslut note present)${doc.live.decisionDate ? `, decided ${doc.live.decisionDate}; the document date is its publication` : ''}` : 'NOT decided yet (planerat)'}`;
      const passagesText = doc.passages.length
        ? doc.passages.map((p) => `- ${p.text}`).join('\n')
        : '(no full-text passage matched the reasoning’s claim stems)';
      parts.push(
        [
          `New document: ${doc.doktyp} ${doc.designation} (${doc.dok_id}), dated ${doc.date}`,
          liveLine,
          `Tier-1 extract:\n${doc.tier1Text}`,
          `Full-text passages near the reasoning's claims:\n${passagesText}`,
          ...(doc.furtherPassages
            ? [
                `Further passages from the document:\n${doc.furtherPassages.map((p) => `- ${p}`).join('\n')}`,
              ]
            : []),
        ].join('\n\n'),
      );
    }
  }

  if (ctx.progress) {
    const list = (name: string, lines: ProgressLines) =>
      `${name}:\n${
        lines.length
          ? lines
              .map((l) => `- ${l.text}${l.cites.length ? ` [cites: ${l.cites.join(', ')}]` : ''}`)
              .join('\n')
          : '(empty)'
      }`;
    parts.push(
      [
        `Progress lists shown on the promise page (Klart / Återstår / Motverkar), ${
          ctx.progress.changed ? 'new or changed in this PR' : 'unchanged from base'
        }:`,
        list('done (Klart)', ctx.progress.done),
        list('remaining (Återstår)', ctx.progress.remaining),
        list('against (Motverkar)', ctx.progress.against),
      ].join('\n\n'),
    );
  }

  if (ctx.preflightFindings.length) {
    parts.push(
      [
        'Preflight findings (confirm or dismiss each one explicitly):',
        ...ctx.preflightFindings.map(
          (f) =>
            `- [${f.severity}] ${f.category}${f.designation ? ` (${f.designation})` : ''}: ${f.detail}`,
        ),
      ].join('\n'),
    );
  }

  return parts.join('\n\n---\n\n');
}
