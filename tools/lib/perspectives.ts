/**
 * Angled readings of a promise (bead hemsida-feou, docs/design/perspectives.md): two pairs of
 * "Positivt perspektiv" / "Negativt perspektiv", one on the promise itself and one on how it has
 * been carried out. Pure helpers: the input passages, the prompt, the output checks and the record
 * written into the promise file. tools/write-perspectives.ts does the model calls and file I/O.
 *
 * The model sees only the promise's own material: its source page, the verdict and its reasoning,
 * and passages from the Riksdag documents in its evidence. Quotes are checked verbatim against the
 * full cached text of the document they cite.
 */
import { z } from 'zod';
import { quoteFoundInText } from './data-review/retry-judge.ts';
import { quoteMatchKind } from './manifesto-extract.ts';
import type { Paragraph } from './riksdag-text.ts';
import {
  isRiksdagEvidence,
  perspectivesBasis,
  perspectivesSchema,
  type Perspectives,
  type PerspectiveSide,
  type PromiseRecord,
} from './schema.ts';
import { createStructuredJudgeFactory } from './submission/structured-judge.ts';
import {
  NO_CREDENTIALS_RULE,
  renderUntrusted,
  UNTRUSTED_DATA_RULE,
} from './submission/untrusted.ts';
import { absenceSentences } from './write-reasoning.ts';

/** Bump when the instructions or the passage selection change in a way that changes the output. */
export const PERSPECTIVES_TEMPLATE_VERSION = 'v2';

export const PERSPECTIVES_INSTRUCTIONS = `Du skriver vinklade läsningar av ett politiskt löfte för en svensk granskningssajt. Sajten har redan en neutral bedömning av löftet. Dina texter visas för sig, tydligt märkta som skrivna av en AI-modell och medvetet vinklade, så att läsaren ser de bästa argumenten åt båda hållen. Läsaren är en vanlig medborgare utan förkunskaper.

Du skriver två par:
1. "Om löftet": är löftet en bra idé? Positivt perspektiv ger de starkaste argumenten för det som lovas, negativt perspektiv de starkaste argumenten emot. Använd bara argument som någon faktiskt har fört fram i underlaget: partiets eget valmanifest eller överenskommelsen, en proposition, ett betänkande, en reservation, ett särskilt yttrande, en motion, ett kommittédirektiv, en utredning eller en sammanfattning av remissvar. Säg vem som för fram argumentet ("Regeringen skriver ...", "En reservation från S och V ...", "Partiet skriver i sitt valmanifest ...").
2. "Om genomförandet": hur har det gått hittills? Mät bara mot det som lovades. Positivt perspektiv lyfter det som har gjorts och det som stämmer med löftet. Negativt perspektiv lyfter där genomförandet är mindre än, smalare än eller annorlunda än det som lovades. Kritik av själva idén hör hemma i "Om löftet", inte här.

Svarsfälten: promise_* är paret "Om löftet" och execution_* paret "Om genomförandet"; *_positive och *_negative är de två sidorna. Varje sida har en text och, om den citerar, citatet (quote_text), källans id (quote_source) och vem som säger det (quote_by).

Regler:
- Använd bara fakta som finns i underlaget nedan. Lägg inte till egna fakta, siffror eller händelser. Gissa inte.
- Upprepa inte och ifrågasätt inte sajtens bedömning. Skriv inte orden "uppfyllt", "brutet" eller "AI", och hänvisa inte till sajtens bedömning.
- Mandatperioden pågår om underlaget säger det. Då får ingen text, och särskilt inte ett negativt perspektiv, kritisera tiden: skriv aldrig att något "bara är ett förslag", "bara en utredning", "ännu inte" har hänt, "fortfarande" saknas, att tiden är kort, att något dröjer eller går långsamt. Kritisera inte heller när en åtgärd börjar gälla eller träder i kraft, till exempel att den gäller från ett senare datum än årsskiftet eller "först" från ett visst år. Datum för ikraftträdande hör inte hemma i ett negativt perspektiv. Ett negativt perspektiv får däremot visa vad ett förslag, ett direktiv eller en lag gör mindre av än löftet, om underlaget visar det.
- Du ser bara utdrag ur dokumenten. Påstå därför aldrig att något saknas, inte nämns eller lämnas utanför, om inte dokumentet självt säger det. Säger dokumentet det, citera det.
- Ett citat är ordagrant: kopiera exakt, tecken för tecken, en sammanhängande bit på 40–400 tecken ur ett av de utdrag som har en källa (id) nedan, och ange källans id. Ändra inget ord, ingen böjning och inget skiljetecken, och klipp inte ihop bitar. Citatet visas under texten, så upprepa det inte i texten. Lämna citatfälten tomma ("") för en sida utan citat. Ange i fältet för vem som citeras (quote_by) kort vem som säger det, till exempel "Reservation (S, V) i betänkandet", "Regeringen i propositionen", "Partiets valmanifest", "Remissinstanser enligt propositionen".
- Ett citat ska handla om samma åtgärd som löftet. Handlar det om något bredare eller annat, skriv i texten vad det gällde eller välj ett annat citat.
- Inom ett par har antingen båda sidor ett citat eller ingen av dem.
- Hellre en tom sida än en tänjd. Lämna en sida tom ("") om underlaget inte ger något ärligt att säga för den. För ett löfte som har genomförts i sin helhet är det negativa perspektivet om genomförandet oftast tomt. Paret "Om löftet" visas bara när båda sidor finns; har bara den ena sidan något att stå på, lämna båda tomma.
- Skriv inte om underlaget, utdragen eller anteckningarna; läsaren ser dem inte. Skriv om det dokumenten säger.
- Ett negativt perspektiv om genomförandet får inte säga att något "är en utredning, inte en lag" eller liknande. Att en åtgärd ännu är på förslags- eller utredningsstadiet är ingen brist under en pågående mandatperiod.
- Är partiet i opposition handlar "Om genomförandet" bara om vad partiet självt har gjort i riksdagen (egna motioner och reservationer), mätt mot löftet. Regeringens åtgärder är inte partiets genomförande. Underlaget säger om partiet har agerat självt; har det inte det, lämna hela paret tomt.
- Använd inte partiets egna argument mot sitt eget löfte som negativt perspektiv om löftet. Ta argument från andra.
- Ha samma ton och ungefär samma längd på båda sidor i ett par: 250–600 tecken per sida, två till fyra meningar. Skriv sakligt och konkret, med siffror och datum ur underlaget där de finns.
- Svenska: hela meningar med verb, aktiv form med namngiven aktör, vanliga ord. Små bokstäver för riksdagen och regeringen mitt i en mening. Ingen tankstreck av engelsk typ (—), inga ord som "sviker", "lyckas", "misslyckas", "tyvärr". Inled inte en mening med en siffra. Inga rubriker eller punktlistor.
- Nämn inga dokument-id. Beskriv dokumenten med ord ("propositionen i december 2026", "en reservation i betänkandet").
- I "notes" skriver du på engelska, kort, vad som var svårt eller osäkert. Det visas inte på sajten.

${UNTRUSTED_DATA_RULE}
${NO_CREDENTIALS_RULE}`;

// ---------------------------------------------------------------------------
// Output shape (flat, so the strict JSON schema needs no nullable objects)
// ---------------------------------------------------------------------------

const SIDE_KEYS = [
  'promise_positive',
  'promise_negative',
  'execution_positive',
  'execution_negative',
] as const;
type SideKey = (typeof SIDE_KEYS)[number];

export interface RawSide {
  text: string;
  quote_text: string;
  quote_source: string;
  quote_by: string;
}
export type RawPerspectives = Record<SideKey, RawSide> & { notes: string };

const SIDE_FIELDS = ['text', 'quote_text', 'quote_source', 'quote_by'] as const;
const FLAT_KEYS = SIDE_KEYS.flatMap((k) => SIDE_FIELDS.map((f) => `${k}_${f}`));

/** The model answers with flat string fields (nested objects broke the SDK's structured output). */
export const PERSPECTIVES_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [...FLAT_KEYS, 'notes'],
  properties: Object.fromEntries([...FLAT_KEYS, 'notes'].map((k) => [k, { type: 'string' }])),
} as const;

export const flatPerspectivesSchema = z.strictObject(
  Object.fromEntries([...FLAT_KEYS, 'notes'].map((k) => [k, z.string()])) as Record<
    string,
    z.ZodString
  >,
);
export type FlatPerspectives = Record<string, string>;

export function unflatten(flat: FlatPerspectives): RawPerspectives {
  const side = (k: SideKey): RawSide => ({
    text: flat[`${k}_text`] ?? '',
    quote_text: flat[`${k}_quote_text`] ?? '',
    quote_source: flat[`${k}_quote_source`] ?? '',
    quote_by: flat[`${k}_quote_by`] ?? '',
  });
  return {
    promise_positive: side('promise_positive'),
    promise_negative: side('promise_negative'),
    execution_positive: side('execution_positive'),
    execution_negative: side('execution_negative'),
    notes: flat.notes ?? '',
  };
}

export function flatten(raw: RawPerspectives): FlatPerspectives {
  const out: FlatPerspectives = { notes: raw.notes };
  for (const k of SIDE_KEYS) for (const f of SIDE_FIELDS) out[`${k}_${f}`] = raw[k][f];
  return out;
}

// ---------------------------------------------------------------------------
// Input material
// ---------------------------------------------------------------------------

export interface DocumentMaterial {
  /** `dok_id`, the id a quote cites. */
  id: string;
  label: string;
  /** Full plain text, for quote verification. */
  fullText: string;
  /** The passages the model sees. */
  passages: string;
}

export interface SourceMaterial {
  id: string;
  title: string;
  /** All pages, 1-based page N at index N-1. */
  pages: string[];
  /** The page text the model sees (the promise's page and its neighbours). */
  excerpt: string;
}

export interface PerspectivesContext {
  promise: PromiseRecord;
  termRunning: boolean;
  source?: SourceMaterial;
  agreementNotes: string[];
  documents: DocumentMaterial[];
  /**
   * Set for a promise whose parties are all in opposition: the party's own acts in its evidence
   * (motions and reservations). The execution pair is written only when there is
   * at least one; government acts are not the party's delivery.
   */
  opposition?: { acts: string[] };
}

/** Every party of the promise is in opposition. */
export function isOppositionOnly(p: Pick<PromiseRecord, 'parties' | 'roles'>): boolean {
  return p.parties.length > 0 && p.parties.every((x) => p.roles[x] === 'opposition');
}

/**
 * The party's own acts in the promise's Riksdag documents: a linked motion, or a reservation or
 * motion paragraph signed by one of the promise's parties that touches the
 * promise (matches one of its search terms). Labels are for the prompt.
 */
export function ownActs(
  p: Pick<PromiseRecord, 'parties' | 'title' | 'keywords' | 'description'>,
  docs: readonly {
    kind: string;
    designation: string;
    relevance: string;
    paragraphs: readonly Paragraph[];
  }[],
): string[] {
  const terms = searchTerms(p);
  const acts = new Set<string>();
  for (const d of docs) {
    if (d.relevance === 'contradicts') continue;
    if (d.kind === 'mot') {
      acts.add(`motion ${d.designation}`);
      continue;
    }
    for (const para of d.paragraphs) {
      const k = para.speaker.kind;
      // A special statement proposes nothing; only a reservation or a motion is the party's own act.
      if (k !== 'reservation' && k !== 'motion') continue;
      if (!para.speaker.parties.some((x) => (p.parties as readonly string[]).includes(x))) continue;
      const text = para.text.toLowerCase();
      if (!terms.some((t) => text.includes(t))) continue;
      acts.add(`${para.speaker.label} i ${d.designation}`);
    }
  }
  return [...acts];
}

/** Whether the execution pair may be written at all (see `PerspectivesContext.opposition`). */
export function executionAllowed(ctx: Pick<PerspectivesContext, 'opposition'>): boolean {
  return ctx.opposition === undefined || ctx.opposition.acts.length > 0;
}

const STOP = new Set([
  'att',
  'och',
  'för',
  'som',
  'med',
  'den',
  'det',
  'ska',
  'till',
  'från',
  'inte',
  'eller',
  'fler',
  'mer',
  'mot',
  'alla',
  'över',
  'under',
  'efter',
  'genom',
  'sverige',
  'svenska',
]);

/** Lower-case word prefixes for scoring passages: the promise's keywords, then title words. */
export function searchTerms(
  p: Pick<PromiseRecord, 'title' | 'keywords' | 'description'>,
): string[] {
  const words = [...p.keywords, ...`${p.title} ${p.description}`.split(/[^\p{L}\d-]+/u)]
    .map((w) => w.toLowerCase().trim())
    .filter((w) => w.length >= 4 && !STOP.has(w));
  const stems = words.map((w) => (w.length > 7 ? w.slice(0, 7) : w));
  return [...new Set(stems)];
}

const ARGUMENT_SECTION =
  /remiss|skälen|skäl för|bakgrund|uppdraget|motiv|konsekvens|bedömning|ställningstagande|överväganden|reservation|yttrande|motion/i;

function paragraphScore(p: Paragraph, terms: readonly string[]): number {
  const text = p.text.toLowerCase();
  let hits = 0;
  for (const t of terms) if (text.includes(t)) hits++;
  if (hits === 0) return 0;
  const speaker =
    p.speaker.kind === 'reservation' ||
    p.speaker.kind === 'special_statement' ||
    p.speaker.kind === 'motion'
      ? 1.5
      : 0;
  const section = ARGUMENT_SECTION.test(p.section) ? 1 : 0;
  return hits + speaker + section;
}

/**
 * The paragraphs the model sees from one document: all of it when it is short, otherwise the
 * highest-scoring paragraphs up to `maxChars`, back in document order, each labelled with its
 * speaker and section so the model can say who argues what.
 */
export function selectPassages(
  paras: readonly Paragraph[],
  terms: readonly string[],
  maxChars = 9000,
): string {
  const body = paras.filter((p) => !p.heading && p.text.length >= 40);
  const label = (p: Paragraph) =>
    `[${p.speaker.label}${p.section ? ` · ${p.section.slice(0, 90)}` : ''}] ${p.text}`;
  const total = body.reduce((s, p) => s + p.text.length, 0);
  if (total <= maxChars) return body.map(label).join('\n');
  const ranked = body
    .map((p) => ({ p, s: paragraphScore(p, terms) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.p.index - b.p.index);
  const chosen: Paragraph[] = [];
  let used = 0;
  for (const { p } of ranked) {
    const len = Math.min(p.text.length, 1500);
    if (used + len > maxChars) continue;
    chosen.push(p);
    used += len;
  }
  return chosen
    .sort((a, b) => a.index - b.index)
    .map((p) => label(p.text.length > 1500 ? { ...p, text: `${p.text.slice(0, 1500)} …` } : p))
    .join('\n');
}

/** The promise's own page of its source (neighbouring pages carry other promises). */
export function sourceExcerpt(pages: readonly string[], page: number | undefined): string {
  if (page === undefined || page < 1 || page > pages.length) return '';
  return `(s. ${page}) ${pages[page - 1]!.slice(0, 6000)}`.trim();
}

const VERDICT_SV: Record<string, string> = {
  unassessed: 'inte bedömt',
  no_evidence: 'inga belägg',
  in_progress: 'pågår',
  fulfilled: 'uppfyllt',
  partially_fulfilled: 'delvis uppfyllt',
  broken: 'brutet',
  expired: 'löpt ut',
  not_assessable: 'går inte att bedöma',
};

export function renderPerspectivesPrompt(ctx: PerspectivesContext): string {
  const p = ctx.promise;
  const lines = [
    `Löfte: ${p.title}`,
    `Beskrivning: ${p.description}`,
    `Parti: ${p.parties.map((x) => `${x} (${p.roles[x] ?? 'okänd roll'})`).join(', ')}`,
    `Typ av löfte: ${p.type}`,
    `Mandatperiod: ${p.term} (${ctx.termRunning ? 'pågår' : 'är slut'})`,
    `Bedömning (visas redan på sajten, upprepa den inte): ${VERDICT_SV[p.verdict.value] ?? p.verdict.value}`,
    p.verdict.reasoning ? `Motivering till bedömningen: ${p.verdict.reasoning}` : '',
    ctx.opposition
      ? ctx.opposition.acts.length > 0
        ? `Partiet är i opposition. Partiets egna steg i dokumenten: ${ctx.opposition.acts.join('; ')}. Skriv "Om genomförandet" bara om dem.`
        : 'Partiet är i opposition och har inte agerat självt i dokumenten. Lämna paret "Om genomförandet" helt tomt.'
      : '',
    '',
    'Underlag:',
  ];
  if (ctx.source) {
    lines.push(
      `Källa, id ${ctx.source.id}: ${ctx.source.title}`,
      p.source.quote ? `Löftets ord i källan: "${p.source.quote}"` : '',
      ctx.source.excerpt
        ? renderUntrusted(`${ctx.source.title}, id ${ctx.source.id}`, ctx.source.excerpt)
        : '',
    );
  }
  for (const note of ctx.agreementNotes) lines.push(`Överenskommelse: ${note}`);
  for (const e of p.evidence) {
    if (!isRiksdagEvidence(e)) continue;
    const doc = ctx.documents.find((d) => d.id === e.dok_id);
    lines.push(
      '',
      `Dokument, id ${e.dok_id}: ${e.designation} ${e.title} (${e.date}). Täcker ${e.relevance === 'full' ? 'hela löftet' : e.relevance === 'contradicts' ? 'inget, motverkar löftet' : 'en del av löftet'}.${e.note ? ` Anteckning: ${e.note}` : ''}`,
      doc && doc.passages
        ? renderUntrusted(`${e.designation}, id ${e.dok_id}`, doc.passages)
        : '(ingen text)',
    );
  }
  return lines.filter((l) => l !== '').join('\n');
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

/** Whole-word alternation; `\b` is ASCII-only, so it misses "ännu" and "är". */
const words = (alternatives: readonly string[], flags = 'iu') =>
  new RegExp(String.raw`(?<![\p{L}\d])(?:${alternatives.join('|')})(?![\p{L}\d])`, flags);

const TIME_CRITICISM = words([
  String.raw`ännu|fortfarande|hittills inget|dröj\p{L}*|långsam\p{L}*|för sent|hunnit|hinner|hinna|tidsplan\p{L}*|återstår`,
  // Start dates: "börjar gälla den 1 februari, inte vid årsskiftet", "träder i kraft först 2028".
  String.raw`börjar gälla|träder i kraft|trätt i kraft|ikraftträd\p{L}*|årsskiftet|inte förrän|först (?:den|från|i|år|om|efter|\d)\p{L}*`,
  String.raw`(?:bara|endast|enbart|än så länge) (?:ett|en) (?:förslag|utredning|direktiv|uppdrag)`,
  String.raw`(?:är|var) (?:ett|en) (?:förslag|utredning|direktiv|uppdrag),? (?:och )?inte`,
]);
/** The site's verdict labels. "Bedömning" alone stays allowed: regeringen and utskott make them too. */
const VERDICT_WORDS = words([
  'uppfyllt|uppfyllts|delvis uppfyllt|brutet|brutits|vår bedömning|sajtens bedömning',
]);
const EDITORIAL = words([String.raw`sviker|svek|svikit|lyckas|lyckades|misslyck\p{L}*|tyvärr`]);
/** The English em dash, and "AI" (case matters: "ai" is no word, but "AI" is). */
const BANNED_MARKS = /—|(?<![\p{L}\d])AI(?![\p{L}\d])/u;
/** Words about the material itself ("i de utdrag som finns"), which the reader never sees. */
const META_WORDS = words([String.raw`utdrag\p{L}*|underlaget|anteckning\p{L}*`]);
const DOK_ID_IN_TEXT = /\b(?:H[A-Z0-9]{2}\d{1,4}[A-Za-zÅÄÖåäö]*\d*|sfs-\d{4}-\d+)\b/;

export interface SideProblem {
  side: SideKey;
  problem: string;
}

/** Problems that make a written text unusable; the run retries once with them, then gives up. */
export function perspectiveProblems(raw: RawPerspectives, ctx: PerspectivesContext): SideProblem[] {
  const problems: SideProblem[] = [];
  const docs = new Map(ctx.documents.map((d) => [d.id, d]));
  for (const side of SIDE_KEYS) {
    const s = raw[side];
    const text = s.text.trim();
    const quoteGiven = s.quote_text.trim() !== '';
    if (text === '') {
      if (quoteGiven) problems.push({ side, problem: 'a quote without text' });
      continue;
    }
    if (text.length < 150 || text.length > 800) {
      problems.push({ side, problem: `text is ${text.length} characters, expected 250–600` });
    }
    if (ctx.termRunning && side.endsWith('negative') && TIME_CRITICISM.test(text)) {
      problems.push({
        side,
        problem: `faults time or calls something only a proposal during a running term ("${TIME_CRITICISM.exec(text)![0]}")`,
      });
    }
    if (VERDICT_WORDS.test(text)) {
      problems.push({ side, problem: `names the verdict ("${VERDICT_WORDS.exec(text)![0]}")` });
    }
    const editorial = EDITORIAL.exec(text) ?? BANNED_MARKS.exec(text);
    if (editorial) {
      problems.push({ side, problem: `editorialising or banned mark ("${editorial[0]}")` });
    }
    if (DOK_ID_IN_TEXT.test(text)) problems.push({ side, problem: 'names a document id' });
    if (META_WORDS.test(text)) {
      problems.push({ side, problem: `talks about the material ("${META_WORDS.exec(text)![0]}")` });
    }
    // An execution text that says a measure leaves something out must rest on the document's own
    // words; the model sees only passages, and such claims were often false (hemsida-6vh).
    if (side.startsWith('execution') && !quoteGiven) {
      for (const sentence of absenceSentences(text)) {
        problems.push({
          side,
          problem: `says something is missing without a quote: "${sentence}"`,
        });
      }
    }
    if (quoteGiven) {
      const q = s.quote_text.trim();
      if (s.quote_by.trim() === '') problems.push({ side, problem: 'quote_by is empty' });
      if (q.length > 400) problems.push({ side, problem: 'quote longer than 400 characters' });
      const doc = docs.get(s.quote_source);
      const isSource = ctx.source && s.quote_source === ctx.source.id;
      if (!doc && !isSource) {
        problems.push({ side, problem: `quote source "${s.quote_source}" is not in the material` });
      } else if (doc && !quoteFoundInText(q, doc.fullText)) {
        problems.push({ side, problem: 'quote is not verbatim in the cited document' });
      } else if (
        isSource &&
        (q.length < 40 || !ctx.source!.pages.some((pg) => quoteMatchKind(pg, q) === 'exact'))
      ) {
        problems.push({ side, problem: 'quote is not verbatim in the source' });
      }
    }
  }
  if (!executionAllowed(ctx)) {
    for (const side of ['execution_positive', 'execution_negative'] as const) {
      if (raw[side].text.trim() !== '') {
        problems.push({
          side,
          problem:
            'the party is in opposition and has not acted itself: leave the "execution" pair empty',
        });
      }
    }
  }
  for (const pair of ['promise', 'execution'] as const) {
    const pos = raw[`${pair}_positive`];
    const neg = raw[`${pair}_negative`];
    const present = [pos, neg].filter((s) => s.text.trim() !== '');
    const quoted = present.filter((s) => s.quote_text.trim() !== '');
    if (quoted.length !== 0 && quoted.length !== present.length) {
      problems.push({
        side: `${pair}_positive`,
        problem: `the "${pair}" pair has a quote on one side only: quote both sides or neither`,
      });
    } else if (present.length === 1 && quoted.length === 1) {
      problems.push({
        side: `${pair}_positive`,
        problem: `a lone side in the "${pair}" pair carries a quote`,
      });
    }
  }
  return problems;
}

/** The model found nothing honest to write on any side: a valid answer, but nothing to store. */
export function isEmptyAnswer(raw: RawPerspectives): boolean {
  return SIDE_KEYS.every((k) => raw[k].text.trim() === '');
}

/**
 * Whether an answer leaves anything to store: a promise pair with both sides, or (when allowed) an
 * execution pair with at least one side. Mirrors what `toPerspectives` keeps.
 */
export function hasStorablePair(raw: RawPerspectives, execution = true): boolean {
  const has = (k: SideKey) => raw[k].text.trim() !== '';
  return (
    (has('promise_positive') && has('promise_negative')) ||
    (execution && (has('execution_positive') || has('execution_negative')))
  );
}

/** Unquoted "something is missing" sentences in the "Om löftet" pair, for the run report. They are
 * not rejected there (an argument often contrasts: "lärare, inte skärmar"); in the execution pair
 * `perspectiveProblems` rejects them. */
export function absenceWarnings(raw: RawPerspectives): SideProblem[] {
  return SIDE_KEYS.flatMap((side) =>
    side.startsWith('promise') && raw[side].quote_text.trim() === ''
      ? absenceSentences(raw[side].text).map((s) => ({
          side,
          problem: `unquoted omission claim: ${s}`,
        }))
      : [],
  );
}

function toSide(s: RawSide): PerspectiveSide | undefined {
  const text = s.text.trim();
  if (text === '') return undefined;
  const q = s.quote_text.trim();
  return q === ''
    ? { text }
    : { text, quote: { text: q, source: s.quote_source.trim(), by: s.quote_by.trim() } };
}

/** The record stored in the promise file. Throws if it does not satisfy the schema. */
export function toPerspectives(
  raw: RawPerspectives,
  promise: PromiseRecord,
  meta: { model: string; date: string; execution?: boolean },
): Perspectives {
  const pair = (k: 'promise' | 'execution') => {
    const positive = toSide(raw[`${k}_positive`]);
    const negative = toSide(raw[`${k}_negative`]);
    if (!positive && !negative) return undefined;
    return { ...(positive ? { positive } : {}), ...(negative ? { negative } : {}) };
  };
  // A lone side about the promise itself is one side's pitch, not a pair of readings: leave it out.
  const both = pair('promise');
  const promisePair = both?.positive && both.negative ? both : undefined;
  const executionPair = meta.execution === false ? undefined : pair('execution');
  return perspectivesSchema.parse({
    basis: perspectivesBasis(promise),
    date: meta.date,
    model: meta.model,
    ...(promisePair ? { promise: promisePair } : {}),
    ...(executionPair ? { execution: executionPair } : {}),
  });
}

/** A retry prompt: the first answer's problems, so the model can fix them. */
export function retryPrompt(base: string, problems: readonly SideProblem[]): string {
  return `${base}\n\nDitt förra svar hade de här problemen. Skriv om hela svaret och åtgärda dem (lämna hellre en sida tom än att bryta mot reglerna):\n${problems
    .map((p) => `- ${p.side}: ${p.problem}`)
    .join('\n')}`;
}

const FAKE_TEXT =
  'Partiet skriver i sitt valmanifest att förslaget behövs, och regeringen beskriver i sitt förslag hur det ska gå till. Texten här är en platshållare från den falska modellen och används bara i tester, så den säger ingenting om löftet.';

export const perspectivesJudge = createStructuredJudgeFactory<{ prompt: string }, FlatPerspectives>(
  {
    toolName: 'write_perspectives',
    toolDescription: 'Write the two pairs of angled readings of the promise.',
    schema: flatPerspectivesSchema,
    jsonSchema: PERSPECTIVES_JSON_SCHEMA as unknown as Record<string, unknown>,
    renderUserMessage: (c) => c.prompt,
    maxOutputTokens: 4000,
    fakeOutput: () => {
      const side = { text: FAKE_TEXT, quote_text: '', quote_source: '', quote_by: '' };
      const empty = { text: '', quote_text: '', quote_source: '', quote_by: '' };
      return flatten({
        promise_positive: side,
        promise_negative: side,
        execution_positive: side,
        execution_negative: empty,
        notes: 'fake',
      });
    },
  },
);
