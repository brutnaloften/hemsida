/**
 * The Perspektiv section of the Analys page (bead hemsida-jpgr, docs/design/analys-page.md; first
 * built in draft PR #579, hemsida-feou): two pairs of "Positivt perspektiv" / "Negativt perspektiv",
 * one on the promise itself and one on how it has been carried out. Pure helpers: the prompt, the
 * output checks and the section stored in `analysis.perspectives`. tools/write-analysis.ts does the
 * model calls and file I/O.
 *
 * The model sees only the promise's own material (material.ts). Quotes are checked verbatim against
 * the full cached text of the document they cite.
 */
import { z } from 'zod';
import {
  perspectivesSchema,
  progressCiteId,
  type Perspectives,
  type PerspectiveSide,
} from '../schema.ts';
import { createStructuredJudgeFactory } from '../submission/structured-judge.ts';
import { NO_CREDENTIALS_RULE, UNTRUSTED_DATA_RULE } from '../submission/untrusted.ts';
import { absenceSentences } from '../write-reasoning.ts';
import {
  commonProblems,
  conclusionFirstProblems,
  mergeNetChange,
  quoteProblem,
  startingPointProblems,
  unsupportedNumbers,
  yearsIn,
} from './checks.ts';
import {
  BEFORE_PROMISE_RULE,
  beforePromise,
  deadlineOnlyIds,
  deliveringLaws,
  executionAllowed,
  NET_CHANGE_RULE,
  ORDER_RULE,
  renderMaterial,
  STARTING_POINT_RULE,
  type AnalysisContext,
} from './material.ts';

/** Bump when the instructions or the passage selection change in a way that changes the output. */
export const PERSPECTIVES_TEMPLATE_VERSION = 'v8';

export const PERSPECTIVES_INSTRUCTIONS = `Du skriver vinklade läsningar av ett politiskt löfte för en svensk granskningssajt. Sajten har redan en neutral bedömning av löftet. Dina texter visas för sig, tydligt märkta som skrivna av en AI-modell och medvetet vinklade, så att läsaren ser de bästa argumenten åt båda hållen. Läsaren är en vanlig medborgare utan förkunskaper.

Du skriver två par:
1. "Om löftet": är löftet en bra idé? Positivt perspektiv ger de starkaste argumenten för det som lovas, negativt perspektiv de starkaste argumenten emot. Använd bara argument som någon faktiskt har fört fram i underlaget: partiets eget valmanifest eller överenskommelsen, en proposition, ett betänkande, en reservation, ett särskilt yttrande, en motion, ett kommittédirektiv, en utredning eller en sammanfattning av remissvar. Säg vem som för fram argumentet ("Regeringen skriver ...", "En reservation från S och V ...", "Partiet skriver i sitt valmanifest ...").
2. "Om genomförandet": hur har det gått hittills? Mät bara mot det som lovades. Positivt perspektiv lyfter det som har gjorts efter att löftet gavs och det som stämmer med löftet. Negativt perspektiv lyfter där genomförandet är mindre än, smalare än eller annorlunda än det som lovades. Kritik av själva idén hör hemma i "Om löftet", inte här.

Svarsfälten: promise_* är paret "Om löftet" och execution_* paret "Om genomförandet"; *_positive och *_negative är de två sidorna. Varje sida har en text och, om den citerar, citatet (quote_text), källans id (quote_source) och vem som säger det (quote_by). net_change är utgångsläget för genomförandet (se reglerna).

Regler:
- Använd bara fakta som finns i underlaget nedan. Lägg inte till egna fakta, siffror eller händelser. Gissa inte.
- Varje siffra i en text ska stå i något av dokumenten eller i källan.
- ${STARTING_POINT_RULE} ${NET_CHANGE_RULE} Det gäller paret "Om genomförandet".
- ${ORDER_RULE} Det gäller paret "Om genomförandet".
- Är net_change "none" har genomförandet inte flyttat nivån från utgångsläget. Lämna då den positiva sidan om genomförandet tom (""); den negativa sidan säger först vad som föreslås eller har beslutats och sedan att nivån inte ändras jämfört med läget när löftet gavs. Lämna den positiva sidan tom också när inget dokument efter löftet levererar något, till exempel när det enda nya dokumentet är ett tilläggsdirektiv som bara ger en utredning längre tid.
- ${BEFORE_PROMISE_RULE} Det gäller paret "Om genomförandet": dess positiva sida nämner inga år före löftet. I paret "Om löftet" får äldre dokument ge argument.
- Finns en utfärdad lag som levererar löftet, beskriv lagen som det slutliga beslutet, inte utskottets förslag.
- Upprepa inte och ifrågasätt inte sajtens bedömning. Skriv inte orden "uppfyllt", "brutet" eller "AI", och hänvisa inte till sajtens bedömning.
- Mandatperioden pågår om underlaget säger det. Då får ingen text, och särskilt inte ett negativt perspektiv, kritisera tiden: skriv aldrig att något "bara är ett förslag", "bara en utredning", "ännu inte" har hänt, "fortfarande" saknas, att tiden är kort, att något dröjer eller går långsamt. Kritisera inte heller när en åtgärd börjar gälla eller träder i kraft, till exempel att den gäller från ett senare datum än årsskiftet eller "först" från ett visst år. Datum för ikraftträdande hör inte hemma i ett negativt perspektiv. Ett negativt perspektiv får däremot visa vad ett förslag, ett direktiv eller en lag gör mindre av än löftet, om underlaget visar det.
- Du ser bara utdrag ur dokumenten. Påstå därför aldrig att något saknas, inte nämns eller lämnas utanför, om inte dokumentet självt säger det. Säger dokumentet det, citera det.
- Ett citat är ordagrant: kopiera exakt, tecken för tecken, en sammanhängande bit på 40–400 tecken ur ett av de utdrag som har en källa (id) nedan, och ange källans id. Ändra inget ord, ingen böjning och inget skiljetecken, och klipp inte ihop bitar. Citatet visas under texten, så upprepa det inte i texten. Lämna citatfälten tomma ("") för en sida utan citat. Ange i fältet för vem som citeras (quote_by) kort vem som säger det, till exempel "Reservation (S, V) i betänkandet", "Regeringen i propositionen", "Partiets valmanifest", "Remissinstanser enligt propositionen".
- Ett citat ska handla om samma åtgärd som löftet. Handlar det om något bredare eller annat, skriv i texten vad det gällde eller välj ett annat citat.
- Inom ett par har antingen båda sidor ett citat eller ingen av dem.
- Håll dig till just det som lovas: vilken åtgärd och för vem. En annan fråga, ett annat förslag i samma dokument eller budget, partiets motion om ett annat anslag eller ett näraliggande ämne räknas inte. Lägg inte till egna slutsatser om vad ett dokument innebär ("det kan göra reformen mindre angelägen", "det formella beslutet ligger kvar hos ...") och gör inte en neutral beskrivning till ett argument.
- Positivt om genomförandet: bara något som faktiskt utför löftet eller en del av det. Vanlig årlig uppräkning, fortsatta eller oförändrade pengar, godkännandet av en rutinplan, ett förtydligande av regler som redan beslutats och en strategi eller utredning om något näraliggande räknas inte. Säger motiveringen till bedömningen att något inte levererar löftet, ta inte upp det som genomförande.
- Negativt om genomförandet: bara en verklig brist mot löftet. Ett annat sätt att nå samma eller ett starkare resultat, hur åtgärden betalas eller något löftet aldrig gällde är ingen brist. Läs hela stycket: utelämna inte den del som svarar på din egen invändning.
- Om löftet: båda sidorna ska vara argument om huruvida det lovade är en bra idé. En nulägesbeskrivning, ett budgetbelopp, kritik av hur pengar styrs från någon som stöder målet eller en invändning mot en annan åtgärd är inget sådant argument.
- Hellre en tom sida än en tänjd. Lämna en sida tom ("") om underlaget inte ger något ärligt att säga för den. Bygg varje sida bara på det underlaget säger för just den sidan: låna inte argument från den andra sidan och lägg inte till allmänna reservationer som "samtidigt kan man se ..." för balansens skull. För ett löfte som har genomförts i sin helhet är det negativa perspektivet om genomförandet oftast tomt. Paret "Om löftet" visas bara när båda sidor finns; har bara den ena sidan något att stå på, lämna båda tomma.
- Skriv inte om underlaget, utdragen eller anteckningarna och inte "dokumenten visar"; läsaren ser dem inte. Säg vem eller vilket dokument som säger något ("Regeringen skriver i propositionen ...").
- Ett negativt perspektiv om genomförandet får inte säga att något "är en utredning, inte en lag" eller liknande. Att en åtgärd ännu är på förslags- eller utredningsstadiet är ingen brist under en pågående mandatperiod.
- Är partiet i opposition handlar "Om genomförandet" bara om vad partiet självt har gjort i riksdagen (egna motioner och reservationer), mätt mot löftet. Regeringens åtgärder är inte partiets genomförande. Underlaget säger om partiet har agerat självt; har det inte det, lämna hela paret tomt.
- Använd inte partiets egna argument mot sitt eget löfte som negativt perspektiv om löftet. Ta argument från andra.
- Fatta dig kort: två eller tre meningar per sida, 150–400 tecken, och högst ett citat, det i citatfälten. Lägg inga egna citat med citattecken i texten. Ha samma ton och ungefär samma längd på båda sidor i ett par. Skriv sakligt och konkret, med den viktigaste siffran eller det viktigaste datumet ur underlaget där det finns.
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
export type RawPerspectives = Record<SideKey, RawSide> & { net_change?: string; notes: string };

const SIDE_FIELDS = ['text', 'quote_text', 'quote_source', 'quote_by'] as const;
const FLAT_KEYS = SIDE_KEYS.flatMap((k) => SIDE_FIELDS.map((f) => `${k}_${f}`));

/** The model answers with flat string fields (nested objects broke the SDK's structured output). */
export const PERSPECTIVES_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [...FLAT_KEYS, 'net_change', 'notes'],
  properties: Object.fromEntries(
    [...FLAT_KEYS, 'net_change', 'notes'].map((k) => [k, { type: 'string' }]),
  ),
} as const;

export const flatPerspectivesSchema = z.strictObject(
  Object.fromEntries([...FLAT_KEYS, 'net_change', 'notes'].map((k) => [k, z.string()])) as Record<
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
    net_change: (flat.net_change ?? '').trim(),
    notes: flat.notes ?? '',
  };
}

export function flatten(raw: RawPerspectives): FlatPerspectives {
  const out: FlatPerspectives = { net_change: raw.net_change ?? '', notes: raw.notes };
  for (const k of SIDE_KEYS) for (const f of SIDE_FIELDS) out[`${k}_${f}`] = raw[k][f];
  return out;
}

export function renderPerspectivesPrompt(ctx: AnalysisContext): string {
  const extra: string[] = [];
  if (ctx.opposition) {
    extra.push(
      ctx.opposition.acts.length > 0
        ? `Partiet är i opposition. Partiets egna steg i dokumenten: ${ctx.opposition.acts.join('; ')}. Skriv "Om genomförandet" bara om dem.`
        : 'Partiet är i opposition och har inte agerat självt i dokumenten. Lämna paret "Om genomförandet" helt tomt.',
    );
  }
  const laws = deliveringLaws(ctx);
  if (laws.length > 0) {
    extra.push(
      `Utfärdad lag som levererar hela eller en del av löftet: ${laws.join(', ')}. Beskriv den som riksdagens slutliga beslut.`,
    );
  }
  if (ctx.netChange === 'none') {
    extra.push(
      'Nivån ändras inte jämfört med läget när löftet gavs: lämna execution_positive tom.',
    );
  } else if (executionAllowed(ctx) && !hasDelivery(ctx)) {
    extra.push(
      'Inget dokument efter löftet levererar något av det som lovades: lämna execution_positive tom.',
    );
  }
  return renderMaterial(ctx, { extra });
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

export interface SideProblem {
  side: SideKey;
  problem: string;
}

/**
 * Whether any evidence from after the promise covers part of it and does more than give an inquiry
 * more time: without one, there is no delivery for the positive execution side to stand on.
 */
export function hasDelivery(ctx: AnalysisContext): boolean {
  const deadlineOnly = deadlineOnlyIds(ctx);
  return ctx.promise.evidence.some((e) => {
    const id = progressCiteId(e);
    if (id === undefined || deadlineOnly.has(id)) return false;
    if (!('relevance' in e) || (e.relevance !== 'full' && e.relevance !== 'partial')) return false;
    return !('date' in e && typeof e.date === 'string' && beforePromise(ctx, e.date));
  });
}

/** Problems that make a written text unusable; the run retries once with them, then gives up. */
export function perspectiveProblems(raw: RawPerspectives, ctx: AnalysisContext): SideProblem[] {
  const problems: SideProblem[] = [];
  const allTexts = [...ctx.documents.map((d) => d.fullText), ...(ctx.source?.pages ?? [])];
  const netChange = mergeNetChange(ctx.netChange, raw.net_change);
  const promiseYear = ctx.promiseDate ? Number(ctx.promiseDate.slice(0, 4)) : undefined;
  const early = new Set(
    ctx.promise.evidence.flatMap((e) =>
      'dok_id' in e && 'date' in e && typeof e.date === 'string' && beforePromise(ctx, e.date)
        ? [String(e.dok_id)]
        : [],
    ),
  );
  for (const side of SIDE_KEYS) {
    const s = raw[side];
    const text = s.text.trim();
    const quoteGiven = s.quote_text.trim() !== '';
    if (text === '') {
      if (quoteGiven) problems.push({ side, problem: 'a quote without text' });
      continue;
    }
    if (text.length < 120 || text.length > 450) {
      problems.push({ side, problem: `text is ${text.length} characters, expected 150–400` });
    }
    const sentences = sentenceCount(text);
    if (sentences > 3) {
      problems.push({ side, problem: `${sentences} sentences, expected two or three` });
    }
    if (quoteGiven && /["”“»«]/.test(text)) {
      problems.push({
        side,
        problem: 'quotation marks in the text: the side has one quote, in the quote fields',
      });
    }
    if (side.startsWith('execution')) {
      for (const problem of startingPointProblems(text, netChange))
        problems.push({ side, problem });
      for (const problem of conclusionFirstProblems(text)) problems.push({ side, problem });
    }
    if (side === 'execution_positive') {
      if (quoteGiven && early.has(s.quote_source.trim())) {
        problems.push({
          side,
          problem:
            'quotes a document from before the promise as delivery: earlier steps do not count',
        });
      }
      for (const y of yearsIn(text)) {
        if (promiseYear !== undefined && y < promiseYear) {
          problems.push({
            side,
            problem: `credits a step from ${y}, before the promise was made: that is not delivery`,
          });
        }
      }
    }
    for (const problem of commonProblems(text, {
      termRunning: ctx.termRunning,
      negative: side.endsWith('negative'),
    })) {
      problems.push({ side, problem });
    }
    for (const n of unsupportedNumbers(text, allTexts)) {
      problems.push({ side, problem: `the figure ${n} is in none of the documents` });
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
      if (s.quote_by.trim() === '') problems.push({ side, problem: 'quote_by is empty' });
      const qp = quoteProblem(ctx, s.quote_text, s.quote_source);
      if (qp) problems.push({ side, problem: qp });
    }
  }
  // Zero net change, or nothing after the promise that delivers: no positive side to stand on. The
  // execution pair then shows the negative side alone (hemsida-jpgr).
  if (raw.execution_positive.text.trim() !== '') {
    if (netChange === 'none') {
      problems.push({
        side: 'execution_positive',
        problem:
          'net_change is none: the level does not move from the starting point, so leave execution_positive empty',
      });
    } else if (executionAllowed(ctx) && !hasDelivery(ctx)) {
      problems.push({
        side: 'execution_positive',
        problem:
          'no document after the promise delivers any of it (a deadline extension is not delivery): leave execution_positive empty',
      });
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
  if (problems.length === 0) {
    // The stored schema's own bounds (lengths, pair rules), for anything the checks let through.
    const section = toPerspectivesUnchecked(raw, { execution: executionAllowed(ctx) });
    const r = section ? perspectivesSchema.safeParse(section) : undefined;
    if (r && !r.success) {
      for (const i of r.error.issues) {
        problems.push({ side: 'promise_positive', problem: `${i.path.join('.')}: ${i.message}` });
      }
    }
  }
  return problems;
}

/** Sentences in a text; an abbreviation ("bl.a.", "dvs.") or a designation does not end one. */
export function sentenceCount(text: string): number {
  return text
    .trim()
    .split(/(?<=[.!?])\s+(?=[A-ZÅÄÖ])/u)
    .filter((x) => x.trim() !== '').length;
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

function toPerspectivesUnchecked(
  raw: RawPerspectives,
  meta: { execution?: boolean } = {},
): Perspectives | undefined {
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
  if (!promisePair && !executionPair) return undefined;
  return {
    by: 'ai',
    ...(promisePair ? { promise: promisePair } : {}),
    ...(executionPair ? { execution: executionPair } : {}),
  };
}

/** The section stored in `analysis.perspectives`, or undefined when nothing is left to store.
 * Throws if it does not satisfy the schema. */
export function toPerspectives(
  raw: RawPerspectives,
  meta: { execution?: boolean } = {},
): Perspectives | undefined {
  const section = toPerspectivesUnchecked(raw, meta);
  return section && perspectivesSchema.parse(section);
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
        net_change: 'not_applicable',
        notes: 'fake',
      });
    },
  },
);
