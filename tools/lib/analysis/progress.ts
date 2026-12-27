/**
 * The Klart / Återstår / Motverkar writer (bead hemsida-jpgr, docs/design/analys-page.md, "Rules
 * for a line"). One short model call per promise; the answer is checked against the line rules and
 * the verdict-dependent list rules (`progressIssues` in src/schema/progress.ts) before it is stored
 * as `progress`.
 */
import { z } from 'zod';
import {
  decidedCiteIds,
  evidenceBasis,
  LIST_VERDICTS,
  motionIds,
  PROPOSAL_TEXT,
  progressCiteId,
  progressIssues,
  PROGRESS_JUDGEMENT_WORDS,
  PROGRESS_TIME_WORDS,
  progressSchema,
  type Progress,
  type PromiseRecord,
} from '../schema.ts';
import { createStructuredJudgeFactory } from '../submission/structured-judge.ts';
import { NO_CREDENTIALS_RULE, UNTRUSTED_DATA_RULE } from '../submission/untrusted.ts';
import { absenceSentences } from '../write-reasoning.ts';
import {
  citedTexts,
  commonProblems,
  mergeNetChange,
  remainingLineProblems,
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
  searchTerms,
  STARTING_POINT_RULE,
  type AnalysisContext,
} from './material.ts';

export const PROGRESS_TEMPLATE_VERSION = 'v6';

export const PROGRESS_INSTRUCTIONS = `Du skriver korta listor om ett politiskt löfte för en svensk granskningssajt: vad dokumenten visar är gjort (done), vilka delar av löftet dokumenten inte levererar (remaining) och vad som motverkar löftet (against). Listorna visas under sajtens bedömning, så att läsaren snabbt ser vad som är gjort och vad som inte är det. Läsaren är en vanlig medborgare utan förkunskaper.

Regler:
- Använd bara fakta som finns i dokumenten nedan. Varje siffra i en rad ska stå i ett dokument som raden citerar. Gissa inte.
- ${STARTING_POINT_RULE} Ett förslag eller en lag som inte ändrar något jämfört med läget när löftet gavs hör hemma under remaining, aldrig under done. ${NET_CHANGE_RULE}
- ${ORDER_RULE}
- ${BEFORE_PROMISE_RULE}
- done: bara det som är beslutat efter att löftet gavs, mätt mot löftet: en utfärdad lag (sfs), ett riksdagsbeslut (bet) som antar en proposition eller ett beslutat anslag (budget). Skriv vad som är beslutat ("Riksdagen har beslutat ...", "Lagen är beslutad ..."), aldrig vad någon föreslår: en done-rad med "föreslår" eller "föreslog" avvisas. Ett vilande beslut om en grundlagsändring är inte beslutat. Ett direktiv, en utredning, en promemoria, ett förslag (prop), en skrivelse eller en motion är aldrig done, hur långt det än går: det är ett steg på vägen och hör hemma under remaining som det som saknas ("Riksdagen behöver besluta om förslaget."). Varje done-rad citerar minst ett sådant beslutat dokument som täcker hela eller en del av löftet, aldrig ett dokument som motverkar det och aldrig bara dokument från före löftet. Är inget beslutat, lämna done tom. Finns en utfärdad lag (sfs) som täcker hela eller en del av löftet, säger första raden att lagen är beslutad och citerar lagen: ett utskotts förslag är inte det slutliga beslutet. Nämn inga år före löftet i done.
- remaining: det som fortfarande saknas för att löftet ska vara genomfört, varje rad en konkret åtgärd eller ett konkret resultat, till exempel "Elskatten behöver sänkas under 36,0 öre per kilowattimme, nivån när löftet gavs." eller "Riksdagen behöver besluta om lagen.". Första raden är den största luckan. Skriv inga kommentarer om vad ett dokument gör eller inte gör ("Propositionen ändrar inte ..."), inga remissinstansers, kritikers eller andras önskemål och ingen rad som upprepar en annan. Färre rader är bättre än tänjda. Ta inte med steg som inte skulle leverera löftet ändå: om ett förslag inte ändrar något är det ingen lucka att riksdagen inte har röstat om det. Säger en rad att något saknas i ett dokument eller inte finns med där, ska raden citera det dokumentet, och dokumentet självt ska visa det.
- against: dokument som motverkar löftet. Varje rad citerar ett dokument som motverkar löftet.
- När något börjar gälla hör inte hemma i remaining eller against: ett datum för ikraftträdande är ingen lucka.
- Högst fyra rader per lista. Lämna en lista tom hellre än att tänja den.
- Varje rad är ett sakligt påstående på 20–220 tecken, en eller två meningar. Inga tidsord: skriv aldrig "ännu", "än så länge", "hittills", "fortfarande", "inte hunnit" eller "återstår". Rubriken på sajten säger vilken tid som gäller, så raden ska vara sann också när mandatperioden är slut. Inga värderande ord som "bara", "endast", "enbart", "äntligen" eller "tyvärr". Skriv aldrig att något "bara är ett förslag", och kritisera inte tiden.
- Skriv inte orden "uppfyllt", "brutet" eller "AI", och hänvisa inte till sajtens bedömning. Nämn inga dokument-id i texten; dokumenten anges i cites. Skriv inte om underlaget, utdragen eller anteckningarna, och inled aldrig med "Dokumenten visar" eller "Dokumenten innehåller": säg vilket dokument det gäller och vad det säger ("Propositionen föreslår ...", "Regeringen har inte ...").
- Svenska: hela meningar med verb, aktiv form med namngiven aktör, vanliga ord. Små bokstäver för riksdagen och regeringen mitt i en mening. Inget tankstreck av engelsk typ (—). Inled inte en mening med en siffra.
- cites är en kommaseparerad lista med dokumentens id, som de står efter "Dokument, id" eller "Belägg, id" nedan. Källan (valmanifestet eller överenskommelsen) citeras aldrig i listorna.
- Är partiet i opposition: done tar bara upp riksdagsbeslut och lagar i frågan, aldrig partiets egna motioner eller reservationer: de är förslag, inte beslut. remaining tar bara upp luckor i partiets egna steg mätt mot löftet. Skriv aldrig att regeringen inte har gjort något: partiet bedöms inte efter regeringens steg.
- omit: svara "yes" när listorna bara skulle upprepa motiveringen till bedömningen eller säga om löftet, till exempel ett löfte med en enda del där inget är beslutat ("Skatten behöver sänkas", "Riksdagen behöver besluta"). Listorna visas bara när en del av löftet är beslutad och en del inte är det, så done och remaining har minst en rad var. Svarar du "yes", lämna alla rader tomma; annars "no".
- I "notes" skriver du på engelska, kort, vad som var svårt eller osäkert. Det visas inte på sajten.

Svarsfälten: done_1_text till done_4_text med done_1_cites till done_4_cites, likadant för remaining och against, samt omit, net_change och notes. Lämna oanvända fält tomma ("").

${UNTRUSTED_DATA_RULE}
${NO_CREDENTIALS_RULE}`;

export const LIST_KEYS = ['done', 'remaining', 'against'] as const;
type ListKey = (typeof LIST_KEYS)[number];
const SLOTS = [1, 2, 3, 4] as const;
const FLAT_KEYS = [
  ...LIST_KEYS.flatMap((k) => SLOTS.flatMap((i) => [`${k}_${i}_text`, `${k}_${i}_cites`])),
  'net_change',
  'omit',
  'notes',
];

export const PROGRESS_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: FLAT_KEYS,
  properties: Object.fromEntries(FLAT_KEYS.map((k) => [k, { type: 'string' }])),
} as const;

export const flatProgressSchema = z.strictObject(
  Object.fromEntries(FLAT_KEYS.map((k) => [k, z.string()])) as Record<string, z.ZodString>,
);
export type FlatProgress = Record<string, string>;

export interface RawLine {
  text: string;
  cites: string[];
}
export type RawProgress = Record<ListKey, RawLine[]> & {
  net_change: string;
  notes: string;
  /** No lists on purpose (`progress.omitted`): they would only repeat the reasoning or the promise. */
  omit?: boolean;
};

const splitCites = (s: string) =>
  s
    .split(/[,;\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);

export function unflattenProgress(flat: FlatProgress): RawProgress {
  const list = (k: ListKey) =>
    SLOTS.map((i) => ({
      text: (flat[`${k}_${i}_text`] ?? '').trim(),
      cites: splitCites(flat[`${k}_${i}_cites`] ?? ''),
    })).filter((l) => l.text !== '');
  return {
    done: list('done'),
    remaining: list('remaining'),
    against: list('against'),
    net_change: (flat.net_change ?? '').trim(),
    notes: flat.notes ?? '',
    omit: /^(?:yes|ja|true)$/i.test((flat.omit ?? '').trim()),
  };
}

export function flattenProgress(raw: RawProgress): FlatProgress {
  const out: FlatProgress = {
    net_change: raw.net_change,
    notes: raw.notes,
    omit: raw.omit ? 'yes' : 'no',
  };
  for (const k of LIST_KEYS) {
    for (const i of SLOTS) {
      const line = raw[k][i - 1];
      out[`${k}_${i}_text`] = line?.text ?? '';
      out[`${k}_${i}_cites`] = line?.cites.join(', ') ?? '';
    }
  }
  return out;
}

/**
 * Drops cites of the promise's own source: the lists cite evidence only, and a model that cites the
 * manifesto beside a document still has the document to stand on. Run before the checks.
 */
export function withoutSourceCites(raw: RawProgress, ctx: AnalysisContext): RawProgress {
  const source = ctx.promise.source.id;
  const clean = (lines: RawLine[]) =>
    lines.map((l) => ({ ...l, cites: l.cites.filter((c) => c !== source) }));
  return {
    ...raw,
    done: clean(raw.done),
    remaining: clean(raw.remaining),
    against: clean(raw.against),
  };
}

/** Share of a line's words that are the promise's own words, above which the line restates it. */
const RESTATE_SHARE = 0.5;

/** A line that only says the promise again in other order ("Elskatten sänks."). */
export function restatesPromise(text: string, ctx: Pick<AnalysisContext, 'promise'>): boolean {
  const own = searchTerms(ctx.promise);
  const ws = text
    .toLowerCase()
    .split(/[^\p{L}\d-]+/u)
    .filter((w) => w.length >= 4);
  if (ws.length === 0) return false;
  const hits = ws.filter((w) => own.some((t) => w.startsWith(t) || t.startsWith(w.slice(0, 7))));
  return hits.length / ws.length >= RESTATE_SHARE;
}

/**
 * Why the lists are left out, or undefined when they are worth showing (owner rule, hemsida-agri):
 * the model said so (`omit`), or nothing is done or against and what remains is at most one line,
 * or only lines that restate the promise. Such lists repeat the verdict reasoning or the promise.
 */
export function omissionReason(raw: RawProgress, ctx: AnalysisContext): string | undefined {
  if (raw.omit) return 'the model left the lists out';
  // In progress with nothing decided: the page shows no lists (hemsida-144y), so none are stored.
  // A partially fulfilled promise has a law, so an empty done there is a broken answer to retry.
  if (ctx.promise.verdict.value === 'in_progress' && raw.done.length === 0) {
    return 'nothing decided is done';
  }
  if (raw.done.length > 0 || raw.against.length > 0) return undefined;
  // Forced only on lists that are valid for the verdict as returned: an empty answer on a fulfilled,
  // partially fulfilled or broken promise, or one with no remaining line, is a broken answer to
  // retry, not a short one to leave out (review of hemsida-agri).
  if (!listsFitVerdict(raw, ctx)) return undefined;
  if (raw.remaining.length <= 1) return 'nothing done and at most one remaining line';
  if (raw.remaining.every((l) => restatesPromise(l.text, ctx))) {
    return 'nothing done and every remaining line restates the promise';
  }
  return undefined;
}

/** Whether the returned lists, kept as they are, pass the verdict-dependent list rules. */
function listsFitVerdict(raw: RawProgress, ctx: AnalysisContext): boolean {
  const draft = toProgressRecord(
    { ...raw, omit: false },
    ctx.promise,
    { model: 'draft', date: '2000-01-01' },
    false,
  );
  return progressIssues({ ...ctx.promise, progress: draft }).length === 0;
}

/** The answer with the lists emptied and `omit` set when `omissionReason` says so. Run after `withoutSourceCites`. */
export function withOmission(raw: RawProgress, ctx: AnalysisContext): RawProgress {
  const reason = omissionReason(raw, ctx);
  if (!reason) return { ...raw, omit: false };
  return {
    ...raw,
    omit: true,
    done: [],
    remaining: [],
    against: [],
    notes: `${raw.notes}${raw.notes ? ' ' : ''}[lists omitted: ${reason}]`,
  };
}

/**
 * Whether the promise page could show lists for this promise at all, from the verdict and the
 * evidence alone (hemsida-144y, `shownProgressLists`): `partially_fulfilled` or `in_progress`, with
 * a decided part among its evidence (`decidedCiteIds`: a law, a tiered appropriation, or a
 * betänkande that decided a linked proposition, not vilande, dated on or after the promise). No
 * model call is worth making otherwise, and a stored record is removed.
 */
export function progressListsPossible(
  p: Pick<PromiseRecord, 'verdict' | 'evidence'>,
  options: Pick<AnalysisContext, 'promiseDate' | 'betDecides'> = {},
): boolean {
  return LIST_VERDICTS.has(p.verdict.value) && decidedCiteIds(p.evidence, options).size > 0;
}

/**
 * Whether a promise gets lists at all: part decided and part not (`progressListsPossible`, with
 * evidence from before the promise not counting), and for an opposition promise a step the party
 * took itself (docs/design/analys-page.md, "Opposition promises").
 */
export function progressAllowed(ctx: AnalysisContext): boolean {
  return progressListsPossible(ctx.promise, ctx) && executionAllowed(ctx);
}

export function renderProgressPrompt(ctx: AnalysisContext): string {
  const extra: string[] = [];
  if (ctx.opposition) {
    extra.push(
      `Partiet är i opposition. Partiets egna steg i dokumenten: ${ctx.opposition.acts.join('; ') || 'inga'}.`,
    );
  }
  const v = ctx.promise.verdict.value;
  if (v === 'partially_fulfilled') {
    extra.push('Löftet är delvis genomfört: done och remaining har minst en rad var.');
  }
  if (v === 'in_progress') {
    extra.push(
      'Löftet är på väg: done tar bara upp det som är beslutat (lag, riksdagsbeslut, anslag), remaining har minst en rad.',
    );
  }
  // The list rules bar any other cite under against, and a law that delivers part of the promise
  // may also hold what the promise opposes, which invites such a line (hemsida-pglt).
  if (!ctx.promise.evidence.some((e) => 'relevance' in e && e.relevance === 'contradicts')) {
    extra.push(
      'Inget dokument nedan motverkar löftet: lämna against tom. En begränsning eller ett undantag i ett dokument som täcker en del av löftet är inget against.',
    );
  }
  const laws = deliveringLaws(ctx);
  if (laws.length > 0 && (v === 'fulfilled' || v === 'partially_fulfilled')) {
    extra.push(
      `Utfärdad lag som levererar löftet: ${laws.join(', ')}. Första raden i done säger att lagen är beslutad och citerar den.`,
    );
  }
  return renderMaterial(ctx, { extra, brief: true });
}

/** "Samma nivå" and "oförändrad" describe zero net change, which is never done. */
const ZERO_CHANGE = /samma nivå|oförändrad|ingen förändring|lika hög som|lika låg som/i;
/** Steps only a government takes; an opposition party is not judged by them. */
const GOVERNMENT_GAP =
  /regeringen\s+(?:har\s+)?(?:inte|ej|aldrig)\b|regeringen\s+har\s+inte\s+lagt/i;
export interface LineProblem {
  where: string;
  problem: string;
}

/** Problems that make an answer unusable; the run retries once with them, then gives up. */
export function progressProblems(raw: RawProgress, ctx: AnalysisContext): LineProblem[] {
  const out: LineProblem[] = [];
  if (!['none', 'some', 'not_applicable'].includes(raw.net_change)) {
    out.push({ where: 'net_change', problem: 'net_change is none, some or not_applicable' });
  }
  // Deliberately without lists: nothing to check.
  if (raw.omit) return out;
  const kinds = new Map<string, string>();
  const early = new Set<string>();
  const decided = decidedCiteIds(ctx.promise.evidence, ctx);
  const motions = motionIds(ctx.promise.evidence);
  for (const e of ctx.promise.evidence) {
    const id = progressCiteId(e);
    if (id === undefined) continue;
    kinds.set(id, e.kind);
    if ('date' in e && typeof e.date === 'string' && beforePromise(ctx, e.date)) early.add(id);
  }
  const deadlineOnly = deadlineOnlyIds(ctx);
  const netChange = mergeNetChange(ctx.netChange, raw.net_change);
  const promiseYear = ctx.promiseDate ? Number(ctx.promiseDate.slice(0, 4)) : undefined;
  const laws = deliveringLaws(ctx);
  const v = ctx.promise.verdict.value;
  if (
    laws.length > 0 &&
    (v === 'fulfilled' || v === 'partially_fulfilled') &&
    !raw.done.some((l) => l.cites.some((c) => laws.includes(c)))
  ) {
    out.push({
      where: 'done',
      problem: `a law delivers the promise (${laws.join(', ')}): a done line states that it is decided and cites it`,
    });
  }
  if (raw.net_change === 'none' && raw.done.length > 0) {
    out.push({
      where: 'done',
      problem:
        'net_change is none: a proposal or law that changes nothing from the starting point goes under remaining, not done',
    });
  }
  for (const k of LIST_KEYS) {
    raw[k].forEach((line, i) => {
      const where = `${k}_${i + 1}`;
      const t = line.text;
      if (t.length < 20 || t.length > 220) {
        out.push({ where, problem: `text is ${t.length} characters, expected 20–220` });
      }
      const time = PROGRESS_TIME_WORDS.exec(t);
      if (time) out.push({ where, problem: `time word ("${time[0]}")` });
      const judge = PROGRESS_JUDGEMENT_WORDS.exec(t);
      if (judge) out.push({ where, problem: `judging word ("${judge[0]}")` });
      for (const problem of commonProblems(t, {
        termRunning: ctx.termRunning,
        negative: k !== 'done',
      })) {
        out.push({ where, problem });
      }
      for (const c of line.cites) {
        if (!kinds.has(c)) out.push({ where, problem: `cites ${c}, which is not in the material` });
      }
      for (const n of unsupportedNumbers(t, citedTexts(ctx, line.cites))) {
        out.push({ where, problem: `the figure ${n} is in none of the documents the line cites` });
      }
      if (line.cites.length === 0) {
        for (const s of absenceSentences(t)) {
          out.push({
            where,
            problem: `says something is missing without citing the document: "${s}"`,
          });
        }
      }
      // A remaining line names the missing change ("En sänkning av elskatten."); done is barred above.
      if (k === 'against') {
        for (const problem of startingPointProblems(t, netChange)) out.push({ where, problem });
      }
      if (
        k === 'done' &&
        line.cites.some((c) => deadlineOnly.has(c)) &&
        line.cites.every((c) => deadlineOnly.has(c) || early.has(c))
      ) {
        out.push({
          where,
          problem:
            'rests only on a directive that gives the inquiry more time: a deadline extension delivers nothing, so it is not done',
        });
      } else if (k === 'done' && line.cites.length > 0 && line.cites.every((c) => early.has(c))) {
        out.push({
          where,
          problem: 'cites only documents from before the promise: earlier steps are not delivery',
        });
      }
      if (k === 'done' && promiseYear !== undefined) {
        for (const y of yearsIn(t)) {
          if (y < promiseYear) {
            out.push({
              where,
              problem: `describes a step from ${y}, before the promise was made: that is not delivery`,
            });
          }
        }
      }
      if (k === 'done' && line.cites.length > 0 && !line.cites.some((c) => decided.has(c))) {
        out.push({
          where,
          problem:
            'cites no decided document (a law, a tiered appropriation, or a betänkande that decided a linked proposition and is not vilande): a directive, inquiry, proposal or motion is never done, it goes under remaining',
        });
      }
      if (k === 'done' && line.cites.some((c) => motions.has(c))) {
        out.push({
          where,
          problem: 'cites a motion: a motion is a proposal, never done',
        });
      }
      if (k === 'done' && PROPOSAL_TEXT.test(t)) {
        out.push({
          where,
          problem:
            'describes a proposal ("föreslår"): done states what is decided, a proposal goes under remaining',
        });
      }
      if (k === 'done' && ZERO_CHANGE.test(t)) {
        out.push({
          where,
          problem: 'describes no change from the starting point: that is remaining, not done',
        });
      }
      if (ctx.opposition) {
        if (k === 'remaining' && GOVERNMENT_GAP.test(t)) {
          out.push({
            where,
            problem: 'lists a step only the government can take for an opposition promise',
          });
        }
      }
    });
  }
  for (const { index, problem } of remainingLineProblems(raw.remaining.map((l) => l.text))) {
    out.push({ where: `remaining_${index + 1}`, problem });
  }
  // The verdict rules and cite targets, as the schema will check them.
  const draft = toProgressRecord(raw, ctx.promise, { model: 'draft', date: '2000-01-01' }, false);
  for (const issue of progressIssues({ ...ctx.promise, progress: draft })) {
    out.push({ where: issue.path.slice(1).join('.') || 'progress', problem: issue.message });
  }
  const parsed = progressSchema.safeParse(draft);
  if (!parsed.success) {
    for (const i of parsed.error.issues) {
      out.push({ where: i.path.join('.') || 'progress', problem: i.message });
    }
  }
  return out;
}

function toProgressRecord(
  raw: RawProgress,
  promise: PromiseRecord,
  meta: { model: string; date: string },
  validate: boolean,
): Progress {
  const record = {
    basis: evidenceBasis(promise),
    date: meta.date,
    by: 'ai' as const,
    model: meta.model,
    done: raw.omit ? [] : raw.done,
    remaining: raw.omit ? [] : raw.remaining,
    against: raw.omit ? [] : raw.against,
    ...(raw.omit ? { omitted: true as const } : {}),
  };
  return validate ? progressSchema.parse(record) : record;
}

/** The record stored as `progress`. Throws if it does not satisfy the field schema. */
export function toProgress(
  raw: RawProgress,
  promise: PromiseRecord,
  meta: { model: string; date: string },
): Progress {
  return toProgressRecord(raw, promise, meta, true);
}

export const progressJudge = createStructuredJudgeFactory<{ prompt: string }, FlatProgress>({
  toolName: 'write_progress',
  toolDescription: 'Write the done / remaining / against lists for the promise.',
  schema: flatProgressSchema,
  jsonSchema: PROGRESS_JSON_SCHEMA as unknown as Record<string, unknown>,
  renderUserMessage: (c) => c.prompt,
  maxOutputTokens: 2000,
  fakeOutput: () =>
    flattenProgress({
      done: [],
      remaining: [{ text: 'Den falska modellen skriver den här raden i tester.', cites: [] }],
      against: [],
      net_change: 'not_applicable',
      notes: 'fake',
      omit: false,
    }),
});
