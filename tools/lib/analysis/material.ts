/**
 * The input every analysis writer sees (bead hemsida-jpgr, docs/design/analys-page.md, "Sections:
 * content, inputs, grounding"): the promise's source page, its verdict and reasoning, its agreement
 * entries and passages from its Riksdag evidence documents. No search, no news. Pure helpers; the
 * file and network I/O is in tools/write-analysis.ts.
 *
 * Ported from draft PR #579's tools/lib/perspectives.ts (hemsida-feou).
 */
import type { Paragraph } from '../riksdag-text.ts';
import { isRiksdagEvidence, type PromiseRecord } from '../schema.ts';
import { renderUntrusted } from '../submission/untrusted.ts';

/**
 * The starting-point rule (hemsida-k75u, docs/data-model.md) as every writer's prompt states it:
 * a change is measured from where things stood when the promise was made.
 */
export const STARTING_POINT_RULE =
  'Utgångsläget: en förändring mäts från läget när löftet gavs. Beskriver en text vad ett förslag eller en lag ändrar, säg först hur mycket det ändras jämfört med det läget. Blir det ingen förändring jämfört med det läget har löftet inte genomförts i den delen, även om förslaget kallas en sänkning eller en höjning. Undantag: ett löfte att stoppa eller riva upp en höjning mäts mot vad som annars hade hänt, och ett löfte att återställa en nivå mäts mot den nivån.';

/**
 * Order in a text (owner feedback on val2026-c-sank-elskatten): what is proposed comes before
 * what it means, so a reader is never told "the tax does not change" without knowing the change.
 */
export const ORDER_RULE =
  'Börja aldrig en text med en slutsats som "propositionen ändrar inte skatten". Säg först vad som föreslås eller har beslutats (från vilken nivå, till vilken och från när), och sedan vad det betyder jämfört med läget när löftet gavs. Mäts en förändring mot vad som annars hade gällt, till exempel en uppräknad nivå, ska texten också säga att nivån är densamma som när löftet gavs.';

/**
 * How every writer declares the starting point (its `net_change` answer field). A call's "none"
 * carries into the later calls' prompts and checks (`AnalysisContext.netChange`).
 */
export const NET_CHANGE_RULE =
  'net_change gäller bara löften om en nivå eller en mängd, till exempel en skatt, en avgift, en ersättning, ett anslag eller ett straff: ange "none" när det som dokumenten visar inte ändrar nivån jämfört med läget när löftet gavs, och "some" när det ändrar den i löftets riktning. För alla andra löften, till exempel om en utredning, en ny regel, en myndighet eller en strategi, ange "not_applicable". Är net_change "none" ska varje mening som säger att något sänks, höjs, minskar, ökar, blir lägre eller högre också säga jämfört med vad (till exempel "jämfört med den uppräknade nivån" eller "samma nivå som när löftet gavs"), utom när meningen handlar om själva löftet eller om vad någon vill.';

/**
 * Nothing done before the promise was made counts as delivering it, even when a later document
 * describes it; continued funding of something that already existed is not delivery either.
 */
export const BEFORE_PROMISE_RULE =
  'Bara det som har gjorts efter att löftet gavs räknas som genomförande. Ett beslut, ett direktiv, en överenskommelse eller pengar från före löftets datum räknas aldrig som genomförande, inte heller när ett senare dokument beskriver dem. Fortsatta pengar till något som redan fanns är inget genomförande, och ett tilläggsdirektiv som bara ger en utredning längre tid är inget genomförande. Dokument märkta "före löftet" får användas som bakgrund, aldrig som något som är gjort.';

/**
 * A tilläggsdirektiv that only gives an inquiry more time ("Förlängd tid för uppdraget"). Moving a
 * reporting date delivers nothing toward what was promised, so it is never delivery. One that also
 * widens or changes the remit ("Utvidgning av och förlängd tid", "i uppdrag att") is not caught.
 */
const DEADLINE_ONLY_TEXT = /förlängd tid|förlängs/iu;
const REMIT_CHANGE =
  /utvidg\p{L}*|utök\p{L}*|ändring\p{L}* (?:i|av)|ändrat uppdrag|utöver|i uppdrag att|ytterligare uppdrag|tilläggsuppdrag|ska (?:också|även|dessutom)/iu;
/** Pure extensions are a few short paragraphs; a real change of remit runs far longer. */
const DEADLINE_ONLY_MAX_CHARS = 1500;

export function isDeadlineOnlyDirective(
  e: { kind: string; title?: string },
  fullText: string | undefined,
): boolean {
  return (
    e.kind === 'dir' &&
    /tilläggsdirektiv/iu.test(e.title ?? '') &&
    fullText !== undefined &&
    fullText.length <= DEADLINE_ONLY_MAX_CHARS &&
    DEADLINE_ONLY_TEXT.test(fullText) &&
    !REMIT_CHANGE.test(fullText)
  );
}

/** The `dok_id`s of the promise's evidence that only extend an inquiry's time. */
export function deadlineOnlyIds(ctx: Pick<AnalysisContext, 'promise' | 'documents'>): Set<string> {
  const out = new Set<string>();
  for (const e of ctx.promise.evidence) {
    if (!isRiksdagEvidence(e)) continue;
    const doc = ctx.documents.find((d) => d.id === e.dok_id);
    if (isDeadlineOnlyDirective(e, doc?.fullText)) out.add(e.dok_id);
  }
  return out;
}

/** Material kinds that are numbers from the site's own data, not a document with text to quote. */
export const NUMBER_KINDS = new Set(['budget', 'statistic']);

export interface DocumentMaterial {
  /** The id a quote or a cite names: a `dok_id`, or `progressCiteId` for budget and statistic
   * evidence (kind `budget` / `statistic`, whose text the tool writes from the data). */
  id: string;
  kind: string;
  label: string;
  /** A `bet` only: the day the Riksdag decided it (`betDecisionDate`); its evidence `date` is
   * normally the publication date. */
  decided?: string | undefined;
  /** Full plain text, for quote and figure verification. */
  fullText: string;
  /** The passages the model sees. */
  passages: string;
  /**
   * A shorter selection of the passages that match the promise, for the progress call
   * (`renderMaterial`'s `brief`); `passages` when absent.
   */
  brief?: string;
  /** Passages from the document's impact assessment (konsekvensanalys), when it has one. */
  impact?: string;
}

export interface SourceMaterial {
  id: string;
  title: string;
  /** All pages, 1-based page N at index N-1. */
  pages: string[];
  /** The page text the model sees (the promise's own page). */
  excerpt: string;
}

export interface AnalysisContext {
  promise: PromiseRecord;
  termRunning: boolean;
  source?: SourceMaterial;
  agreementNotes: string[];
  documents: DocumentMaterial[];
  /**
   * Set for a promise whose parties are all in opposition: the party's own acts in its evidence
   * (motions and reservations). Execution texts and progress lists are written only when there is
   * at least one; government acts are not the party's delivery.
   */
  opposition?: { acts: string[] };
  /** When the promise was made (its source's date, YYYY-MM-DD); earlier steps are not delivery. */
  promiseDate?: string;
  /** The starting point as an earlier call declared it (`NET_CHANGE_RULE`). */
  netChange?: 'none' | 'some' | 'not_applicable';
  /**
   * Whether a betänkande of the evidence decided one of the given linked propositions, with a
   * recorded, non-vilande chamber decision (`DecidedOptions.betDecides`, from the cached XML).
   * Unset: a betänkande counts when the promise has a linked `full`/`partial` proposition.
   */
  betDecides?: (betDokId: string, propDokIds: readonly string[]) => boolean;
}

/** Evidence documents dated before the promise was made: background, never delivery. */
export function beforePromise(ctx: Pick<AnalysisContext, 'promiseDate'>, date: string): boolean {
  return ctx.promiseDate !== undefined && date < ctx.promiseDate;
}

/** Laws (SFS) that deliver all or part of the promise: the final decision, not a committee's proposal. */
export function deliveringLaws(ctx: Pick<AnalysisContext, 'promise'>): string[] {
  return ctx.promise.evidence.flatMap((e) =>
    isRiksdagEvidence(e) &&
    e.kind === 'sfs' &&
    (e.relevance === 'full' || e.relevance === 'partial')
      ? [e.dok_id]
      : [],
  );
}

/** Every party of the promise is in opposition. */
export function isOppositionOnly(p: Pick<PromiseRecord, 'parties' | 'roles'>): boolean {
  return p.parties.length > 0 && p.parties.every((x) => p.roles[x] === 'opposition');
}

/** Whether texts about delivery may be written at all (see `AnalysisContext.opposition`). */
export function executionAllowed(ctx: Pick<AnalysisContext, 'opposition'>): boolean {
  return ctx.opposition === undefined || ctx.opposition.acts.length > 0;
}

/** A reservation or motion that asks for something rather than only stating a view. */
const PROPOSAL =
  /föresl\p{L}*|ställer sig bakom|tillkännage\p{L}*|bifall\p{L}*|avslå\p{L}*|yrka\p{L}*|bör\b|kräver|vill att/iu;

/**
 * The stems an own act must match: the promise's curated keywords, or (without any) the words of
 * its title and description. Title words alone are too loose ("människor" matches "människohandel").
 */
export function actTerms(p: Pick<PromiseRecord, 'title' | 'keywords' | 'description'>): string[] {
  const keywords = p.keywords
    .map((w) => w.toLowerCase().trim())
    .filter((w) => w.length >= 4 && !STOP.has(w));
  return keywords.length > 0
    ? [...new Set(keywords.map((w) => (w.length > 7 ? w.slice(0, 7) : w)))]
    : searchTerms(p);
}

/**
 * The party's own acts in the promise's Riksdag documents: a linked motion, or a reservation or
 * motion signed by one of the promise's parties that proposes something on the promise's subject.
 * The reservation is read whole (heading, signatures and body together): it must match one of the
 * promise's keywords (`actTerms`) and ask for something (`PROPOSAL`). A reservation that only
 * shares a word with the promise's title, or a special statement, is not the party's act on the
 * promise. Labels are for the prompt.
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
  const terms = actTerms(p);
  const acts = new Set<string>();
  for (const d of docs) {
    if (d.relevance === 'contradicts') continue;
    if (d.kind === 'mot') {
      acts.add(`motion ${d.designation}`);
      continue;
    }
    const groups = new Map<string, { label: string; text: string }>();
    for (const para of d.paragraphs) {
      const k = para.speaker.kind;
      // A special statement proposes nothing; only a reservation or a motion is the party's own act.
      if (k !== 'reservation' && k !== 'motion') continue;
      if (!para.speaker.parties.some((x) => (p.parties as readonly string[]).includes(x))) continue;
      const key = `${para.speaker.label}|${para.section}`;
      const g = groups.get(key) ?? { label: para.speaker.label, text: '' };
      g.text += `\n${para.text}`;
      groups.set(key, g);
    }
    for (const g of groups.values()) {
      const text = g.text.toLowerCase();
      if (!terms.some((t) => text.includes(t)) || !PROPOSAL.test(text)) continue;
      acts.add(`${g.label} i ${d.designation}`);
    }
  }
  return [...acts];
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

const label = (p: Paragraph) =>
  `[${p.speaker.label}${p.section ? ` · ${p.section.slice(0, 90)}` : ''}] ${p.text}`;

/** A document's own summary of what it proposes (SOU, Ds, proposition, betänkande). */
const SUMMARY_SECTION =
  /^(?:\d+\s+)?(?:sammanfattning(?!\s*[–-]\s*enkel)|propositionens huvudsakliga innehåll|huvudsakligt innehåll|utskottets förslag i korthet)/iu;
/** A summary paragraph that states a proposal or a position. */
const PROPOSAL_CUE = /föresl\p{L}*|bedöm\p{L}*|träda i kraft/iu;
/** Share of the budget the summary's proposals may take, before the ranked paragraphs. */
const SUMMARY_SHARE = 0.3;
/** Each further paragraph from the same section counts this much less, so one chapter cannot take it all. */
const SECTION_DECAY = 0.85;
const MAX_PARAGRAPH = 1500;

/** The first sentences of a text, up to `max` characters (whole sentences when they fit). */
function leadSentences(text: string, max: number): string {
  if (text.length <= max) return text;
  let out = '';
  for (const s of text.split(/(?<=[.!?])\s+/)) {
    if (out && out.length + s.length + 1 > max) break;
    out = out ? `${out} ${s}` : s;
  }
  return out.length > max ? `${out.slice(0, max)} …` : `${out} …`;
}

/**
 * Picks paragraphs greedily by score until `budget`, each further one from a section already
 * picked counting less (`SECTION_DECAY`), so that one chapter cannot take the whole budget.
 */
export function pickRanked(
  pool: readonly { p: Paragraph; s: number }[],
  budget: number,
  used: number,
): Paragraph[] {
  const left = [...pool];
  const perSection = new Map<string, number>();
  const chosen: Paragraph[] = [];
  while (left.length > 0) {
    let best = 0;
    let bestScore = -Infinity;
    left.forEach((x, i) => {
      const eff = x.s * SECTION_DECAY ** (perSection.get(x.p.section) ?? 0);
      if (eff > bestScore || (eff === bestScore && x.p.index < left[best]!.p.index)) {
        best = i;
        bestScore = eff;
      }
    });
    const { p } = left.splice(best, 1)[0]!;
    const len = Math.min(p.text.length, MAX_PARAGRAPH);
    if (used + len > budget) continue;
    chosen.push(p);
    used += len;
    perSection.set(p.section, (perSection.get(p.section) ?? 0) + 1);
  }
  return chosen;
}

const truncated = (p: Paragraph): Paragraph =>
  p.text.length > MAX_PARAGRAPH ? { ...p, text: `${p.text.slice(0, MAX_PARAGRAPH)} …` } : p;

/**
 * The paragraphs the model sees from one document: all of it when it is short. Otherwise, first
 * the lead sentences of the summary paragraphs that state a proposal and share a word with the
 * promise (up to `SUMMARY_SHARE` of `maxChars`), so that no proposal of a long SOU goes missing
 * (hemsida-e5jq: the parental-consent proposal of SOU 2026:35 did); then the highest-scoring
 * paragraphs, spread over the document's sections, up to `maxChars`. Back in document order, each
 * labelled with its speaker and section so the model can say who argues what.
 */
export function selectPassages(
  paras: readonly Paragraph[],
  terms: readonly string[],
  maxChars = 9000,
): string {
  const body = paras.filter((p) => !p.heading && p.text.length >= 40);
  const total = body.reduce((s, p) => s + p.text.length, 0);
  if (total <= maxChars) return body.map(label).join('\n');
  const chosen = new Map<number, Paragraph>();
  let used = 0;
  const summary = body.filter(
    (p) =>
      SUMMARY_SECTION.test(p.section) && PROPOSAL_CUE.test(p.text) && paragraphScore(p, terms) > 0,
  );
  // Proposals before assessments.
  const proposes = (p: Paragraph) => /föresl/iu.test(p.text);
  for (const p of [...summary.filter(proposes), ...summary.filter((p) => !proposes(p))]) {
    const text = leadSentences(p.text, 300);
    if (used + text.length > maxChars * SUMMARY_SHARE) continue;
    chosen.set(p.index, { ...p, text });
    used += text.length;
  }
  const pool = body
    .filter((p) => !chosen.has(p.index))
    .map((p) => ({ p, s: paragraphScore(p, terms) }))
    .filter((x) => x.s > 0);
  for (const p of pickRanked(pool, maxChars, used)) chosen.set(p.index, truncated(p));
  return [...chosen.values()]
    .sort((a, b) => a.index - b.index)
    .map(label)
    .join('\n');
}

/** Section headings of an impact assessment ("Konsekvenser", "Konsekvensanalys", "Ekonomiska konsekvenser"). */
const IMPACT_SECTION = /konsekvens|offentligfinansiella effekter|effekter av förslag/i;
/** An amount of money or staff ("3,4 miljoner kronor", "0,15 mdkr", "två årsarbetskrafter"). */
const MONEY =
  /\d(?:,\d+)?\s*(?:kr\b|kronor|tkr|mnkr|mkr|mdkr|miljon\p{L}*|miljard\p{L}*)|årsarbetskraft\p{L}*/iu;
/** A total, which a cost estimate states once and which must not be cut. */
const TOTAL = /totalt|sammanlagt|sammantaget|sammantagen|sammanlagd|totala|sammanfattningsvis/iu;
/** Who pays: the state, its agencies, municipalities, regions. */
const PUBLIC_COST =
  /stat(?:en|ens|lig\p{L}*)|myndighet\p{L}*|anslag\p{L}*|finansier\p{L}*|kommun\p{L}*|region\p{L}*/iu;

/** Cost figures first, totals and public costs above all, then the promise's terms. */
export function impactScore(p: Paragraph, terms: readonly string[]): number {
  const text = p.text.toLowerCase();
  let s = 0;
  for (const t of terms) if (text.includes(t)) s++;
  if (MONEY.test(p.text)) {
    s += 3;
    if (TOTAL.test(p.text)) s += 2;
    if (PUBLIC_COST.test(p.text)) s += 1;
  }
  return s;
}

/**
 * The paragraphs of a document's impact assessment, in document order, up to `maxChars`. When
 * there is more than fits, paragraphs with cost figures come first (totals and costs for the state
 * and its agencies above all), then those that match the promise's terms, spread over the
 * assessment's sections (hemsida-e5jq: ranking by the promise's terms alone cut the agencies' cost
 * totals of SOU 2026:35). Empty when the document has no such section.
 */
export function impactPassages(
  paras: readonly Paragraph[],
  terms: readonly string[],
  maxChars = 8000,
): string {
  const body = paras.filter(
    (p) => !p.heading && p.text.length >= 30 && IMPACT_SECTION.test(p.section),
  );
  if (body.length === 0) return '';
  const total = body.reduce((s, p) => s + p.text.length, 0);
  if (total <= maxChars) return body.map(label).join('\n');
  const pool = body.map((p) => ({ p, s: impactScore(p, terms) }));
  return pickRanked(pool, maxChars, 0)
    .sort((a, b) => a.index - b.index)
    .map((p) => label(truncated(p)))
    .join('\n');
}

/** The promise's own page of its source (neighbouring pages carry other promises). */
export function sourceExcerpt(pages: readonly string[], page: number | undefined): string {
  if (page === undefined || page < 1 || page > pages.length) return '';
  return `(s. ${page}) ${pages[page - 1]!.slice(0, 6000)}`.trim();
}

const VERDICT_SV: Record<string, string> = {
  unassessed: 'inte bedömt',
  no_evidence: 'inga framsteg',
  in_progress: 'pågår',
  fulfilled: 'uppfyllt',
  partially_fulfilled: 'delvis uppfyllt',
  unfulfilled: 'ej uppfyllt',
  abandoned: 'övergivet',
  broken: 'brutet',
  expired: 'löpt ut',
  not_assessable: 'går inte att bedöma',
};

/** A betänkande's publication date is not when the Riksdag decided it (hemsida-ycuf). */
function dateLabel(e: { kind: string; date: string }, doc: DocumentMaterial | undefined): string {
  if (e.kind !== 'bet') return e.date;
  return doc?.decided
    ? `publicerat ${e.date}, riksdagen beslutade ${doc.decided}`
    : `publicerat ${e.date}, beslutsdatum okänt: nämn inte när riksdagen beslutade`;
}

/**
 * The promise header and its material, shared by every writer's prompt. `brief` (the progress
 * call, hemsida-agri) gives each document's `brief` passages and leaves out the source page: the
 * lists never cite the source, and the promise's own words in it are given as the quote.
 */
export function renderMaterial(
  ctx: AnalysisContext,
  opts: { impact?: boolean; extra?: readonly string[]; brief?: boolean } = {},
): string {
  const p = ctx.promise;
  const lines = [
    `Löfte: ${p.title}`,
    `Beskrivning: ${p.description}`,
    `Parti: ${p.parties.map((x) => `${x} (${p.roles[x] ?? 'okänd roll'})`).join(', ')}`,
    `Typ av löfte: ${p.type}${p.negative ? ' (ett löfte att INTE göra något)' : ''}`,
    `Mandatperiod: ${p.term} (${ctx.termRunning ? 'pågår' : 'är slut'})`,
    ctx.promiseDate ? `Löftet gavs: ${ctx.promiseDate}` : '',
    ctx.netChange === 'none'
      ? 'Utgångsläget: det som dokumenten visar ändrar inte nivån jämfört med läget när löftet gavs (net_change "none"). Säg i varje mening om en sänkning eller höjning jämfört med vad.'
      : '',
    `Bedömning (visas redan på sajten, upprepa den inte): ${VERDICT_SV[p.verdict.value] ?? p.verdict.value}`,
    p.verdict.reasoning ? `Motivering till bedömningen: ${p.verdict.reasoning}` : '',
    ...(opts.extra ?? []),
    '',
    'Underlag:',
  ];
  if (ctx.source) {
    lines.push(
      `Källa, id ${ctx.source.id}: ${ctx.source.title}`,
      p.source.quote ? `Löftets ord i källan: "${p.source.quote}"` : '',
      ctx.source.excerpt && !opts.brief
        ? renderUntrusted(`${ctx.source.title}, id ${ctx.source.id}`, ctx.source.excerpt)
        : '',
    );
  }
  for (const note of ctx.agreementNotes) lines.push(`Överenskommelse: ${note}`);
  for (const e of p.evidence) {
    if (!isRiksdagEvidence(e)) continue;
    const doc = ctx.documents.find((d) => d.id === e.dok_id);
    const deadlineOnly = isDeadlineOnlyDirective(e, doc?.fullText)
      ? ', ger bara utredningen längre tid: inget genomförande'
      : '';
    lines.push(
      '',
      `Dokument, id ${e.dok_id} (${e.kind}): ${e.designation} ${e.title} (${dateLabel(e, doc)}${beforePromise(ctx, e.date) ? ', före löftet: bakgrund, inget genomförande' : ''}${deadlineOnly}). Täcker ${e.relevance === 'full' ? 'hela löftet' : e.relevance === 'contradicts' ? 'inget, motverkar löftet' : 'en del av löftet'}.${e.note ? ` Anteckning: ${e.note}` : ''}`,
      doc && doc.passages
        ? renderUntrusted(
            `${e.designation}, id ${e.dok_id}`,
            opts.brief ? (doc.brief ?? doc.passages) : doc.passages,
          )
        : '(ingen text)',
    );
    if (opts.impact && doc?.impact) {
      lines.push(
        `Konsekvensanalys i ${e.designation}, id ${e.dok_id}:`,
        renderUntrusted(`${e.designation}, konsekvensanalys, id ${e.dok_id}`, doc.impact),
      );
    }
  }
  // Budget and statistic evidence, described by the tool from the data (no document text).
  for (const d of ctx.documents) {
    if (!NUMBER_KINDS.has(d.kind)) continue;
    lines.push('', `Belägg, id ${d.id}: ${d.passages}`);
  }
  return lines.filter((l) => l !== '').join('\n');
}
