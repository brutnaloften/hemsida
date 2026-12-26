/**
 * Coverage judge for enacted laws (hemsida-d8i.3). Linking a proposition to its laws is deterministic
 * (sfs-register.ts); this only answers how much of a commitment a law delivers: all of it (full), a
 * part (partial), a clearly weaker form (weaker) or none of it (none, e.g. another part of an omnibus
 * bill). The judge sets no verdict; its labels feed apply-links (docs/data-model.md, "Rules for setting
 * a verdict from evidence"). Pure helpers and the judge implementations; tools/judge-sfs.ts does the I/O.
 */
import { isolatedQuery } from './isolated-query.ts';
import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { assertCiApiBilling, costUsdFromUsage, priceForModel } from './api-billing.ts';
import { createClient } from './claude.ts';
import { isRiksdagEvidence, type PromiseRecord } from './schema.ts';
import { excerptLawText, lawCandidates, predatesTerm, promiseTermStems } from './sfs-law-text.ts';
import type { SfsLaw, SfsStore } from './sfs-register.ts';
import { sha256, stableJson } from './score/plan.ts';
import { SWEDISH_COPY_RULES } from './swedish-copy-rules.ts';

/**
 * v6 (hemsida-k75u, hemsida-o5t0): the level-change rule (a change is measured from the level when
 * the promise was made; zero net change is none), the promise's date in the prompt and the
 * swedish-copy hard rules for covered_sv/missing_sv. v4 and v5 were the instructions before them.
 */
export const SFS_JUDGE_TEMPLATE_VERSION = 'v6';
/** Version of results re-judged with the complete law section (`judge-sfs.ts --recheck`); same instructions as v6 (v5 was the recheck of v4). */
export const SFS_RECHECK_TEMPLATE_VERSION = 'v7';
/** Per-run cap on the law section in recheck mode (the normal cap is 2500): about 20k tokens; 14 of the 21 v4 fulls fit, the rest are omnibus sections of 60k+ chars, and judge-sfs warns for each that is still cut. */
export const RECHECK_LAW_SECTION_CHARS = 60000;

export const coverageLabelSchema = z.enum(['full', 'partial', 'weaker', 'none']);
export type CoverageLabel = z.infer<typeof coverageLabelSchema>;
export const confidenceSchema = z.enum(['high', 'medium', 'low']);

export const coverageSchema = z.strictObject({
  coverage: coverageLabelSchema,
  confidence: confidenceSchema,
  /** Swedish: what the law delivers of the commitment (empty for none). */
  covered_sv: z.string(),
  /** Swedish: what of the commitment the law does not deliver (empty for full). */
  missing_sv: z.string(),
  /** English justification referring to the shown text. */
  reason: z.string().min(1),
});
export type Coverage = z.infer<typeof coverageSchema>;

export const COVERAGE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    coverage: { type: 'string', enum: coverageLabelSchema.options },
    confidence: { type: 'string', enum: confidenceSchema.options },
    covered_sv: { type: 'string' },
    missing_sv: { type: 'string' },
    reason: { type: 'string' },
  },
  required: ['coverage', 'confidence', 'covered_sv', 'missing_sv', 'reason'],
  additionalProperties: false,
} as const;

export const SFS_JUDGE_INSTRUCTIONS = `Du bedömer hur stor del av ett politiskt löfte som en antagen lag genomför. Texten du får är på svenska.

Du får: (1) ett löfte (titel, beskrivning och citat ur överenskommelsen), (2) lagen från Regeringskansliets författningsregister (rubrik, omfattning, datum för ikraftträdande), (3) utdrag ur propositionen som ledde till lagen (sammanfattning och förslag till riksdagsbeslut) och, när den går att hitta, (3b) lagens egen lagtext och författningskommentar ur propositionen (avsnitten "Förslag till lag om ..."), och ibland (4) utskottets förslag till riksdagsbeslut när riksdagen ändrade regeringens förslag. Lagen är regeringens lagförslag så som riksdagen antog det, med de ändringar som utskottet föreslog.

Välj en etikett:
- full: lagen genomför hela åtagandet så som det är formulerat, inklusive alla delar och den skärpning, det belopp eller den målgrupp som nämns. Använd inte full om en del av löftet saknas i texten du ser.
- partial: lagen genomför bara en del av åtagandet (till exempel en av flera delar, en delmängd av målgruppen eller ett första steg).
- weaker: lagen går åt samma håll men är tydligt svagare eller snävare än löftet (lägre nivå, fler undantag, möjlighet i stället för skyldighet).
- none: lagen ligger i samma proposition men rör inte det här åtagandet (typiskt för en proposition med många lagändringar), eller lagen lämnar nivån där den var när löftet gavs (se regeln om nivåer nedan).

Regler:
- Bedöm ENDAST vad just den här lagen gör, med dess rubrik och omfattning i registerposten som utgångspunkt. Propositionstexten är sammanhang, inte poäng: att propositionen som helhet genomför löftet gör inte varje lag i den till en genomförare av löftet.
- Svara none när åtgärden ligger i en annan lag i samma proposition, eller när lagen bara är en följdändring eller konsekvensändring (till exempel en hänvisning, ett sekretessstöd, en sunset-bestämmelse eller en upphävd paragraf) som inte själv genomför något av löftet.
- Svara none också när lagen ändrar många paragrafer i en lag av andra skäl än löftet (till exempel ny struktur, nya begrepp eller omnumrering) och texten inte visar att just löftets åtgärd finns i den lagen; lagens omfattning är då ett tecken på omfattande omarbetning, inte på att löftet genomförs.
- Om lagen bara gäller en del av den målgrupp, de verksamheter eller de fall som löftet omfattar (till exempel bara vissa byggnadstyper) är det partial, aldrig full.
- Svara full bara när lagen själv, enligt sin rubrik och omfattning och propositionens beskrivning av den, genomför hela åtagandet. Om undantag gör att bara en del av målgruppen eller åtgärden täcks är det partial.
- Påstå ingenting som inte står i texten du fått. Om texten inte visar att en del av löftet genomförs räknas den delen som saknad. Gissa inte.
- Lagens omfattning (vilka paragrafer som ändras) är bara ett stöd; avgörande är vad propositionen och utskottets förslag säger att lagen innebär.
- När lagens egen lagtext eller författningskommentar visas är den huvudunderlaget: bedöm utifrån vad just de paragraferna säger, inte utifrån paragrafnummer eller propositionens sammanfattning. Visas ingen sådan text för en proposition med flera lagar, var försiktig med full.
- Bedöm bara om lagen genomför åtagandet, inte om den är bra eller om den har börjat gälla.
- När lagen ändrar en nivå, en skattesats, en avgift, ett belopp eller en gräns: mät ändringen från den nivå som gällde när löftet gavs (datumet står under LÖFTE när det är känt), inte från vad nivån annars skulle ha blivit. En lag som bara häver en planerad eller redan genomförd ändring så att nivån blir densamma som när löftet gavs (till exempel tar bort en årlig indexuppräkning) har ingen nettoförändring och är none för ett löfte att sänka eller höja nivån. Ändrar lagen nivån förbi den nivå som gällde när löftet gavs bedöms den som vanligt utifrån den skillnaden. Undantag, som bedöms mot vad som annars skulle ha hänt: ett löfte om att stoppa, slopa eller inte genomföra en höjning eller sänkning, och ett löfte om att återställa en tidigare nivå ("återställ", "återinför", "till 2022 års nivå"). Skriv i reason vilken nivå lagen ändrar från och till, med lagens tal och enheter, och om nivån blir densamma som när löftet gavs.
- confidence: high när texten tydligt visar svaret, medium när det kräver en rimlig tolkning, low när texten är tunn eller oklar.
- covered_sv: en kort svensk mening om vad lagen genomför av åtagandet (tom sträng vid none).
- missing_sv: en kort svensk mening om vad av åtagandet lagen inte genomför (tom sträng vid full).
- reason: en till tre meningar på engelska som motiverar etiketten och hänvisar till texten du ser.

covered_sv och missing_sv visas för besökare och följer dessutom de här reglerna:

${SWEDISH_COPY_RULES}`;

// ---- pair planning ----

/** The fields of a promise the planner reads (a structural subset of the schema). */
export interface PlannablePromise {
  id: string;
  type: string;
  title: string;
  description: string;
  source?: { quote?: string | undefined } | undefined;
  evidence: readonly { kind: string; dok_id?: string; relevance?: string }[];
}
/** A store document the planner can resolve a betänkande reference against. */
export interface PlannableDoc {
  dok_id: string;
  doktyp: string;
  rm: string;
  beteckning: string;
  titel?: string | undefined;
  /** YYYY-MM-DD; used by `--since` to drop propositions older than the cutoff. */
  datum?: string | undefined;
}

export interface SfsPair {
  /** `<promise_id>::<sfs-key>`, e.g. `tido-x::sfs-2025-625`. */
  id: string;
  promise_id: string;
  /** Key in the SFS store, `sfs-2025-625`. */
  sfs_key: string;
  /** Propositions linked on the promise that the law cites (store dok_ids). */
  prop_ids: string[];
  /** Deciding betänkanden of the law that exist in the Riksdag store (dok_ids). */
  bet_ids: string[];
  /**
   * A law outside the promise's linked propositions (a budget-bill law, or one of a proposition no
   * promise links), proposed by keyword from the law's own text (`planOutsidePairs`); `prop_ids`
   * then lists the law's own propositions, not linked ones. `apply-links` adds such a proposition as
   * evidence when the law is judged to deliver.
   */
  outside?: true;
}

/**
 * One pair per (promise, law): only legislative promises, only laws reached through a proposition that
 * is already linked as evidence (relevance full or partial, not `contradicts`). With `since`, a law
 * reached only through propositions dated before it is dropped; a law also reached through a newer
 * proposition is kept with its full `prop_ids`, so the judge sees the same context (and the pair has
 * the same cache key) as in a run without `since` (hemsida-q9f6). Under `since`, a linked proposition
 * that reaches a law but has no date in `docs` throws instead of being silently dropped.
 * `ids` keeps only those promises. `laws` (hemsida-8acj) adds, for every promise (ignoring `ids` and
 * `since`, still honouring `idPrefix` and `only`), the pairs whose law is one of these keys: a law
 * issued after its proposition was already linked, which `since` alone would never plan again.
 * Sorted by id.
 */
export function planSfsPairs(
  promises: readonly PlannablePromise[],
  sfs: Pick<SfsStore, 'laws' | 'byProp'>,
  docs: readonly PlannableDoc[],
  opts: {
    idPrefix?: string;
    only?: string;
    limit?: number;
    since?: string;
    ids?: ReadonlySet<string>;
    laws?: ReadonlySet<string>;
  } = {},
): SfsPair[] {
  const betByRef = new Map(
    docs.filter((d) => d.doktyp === 'bet').map((d) => [`${d.rm}:${d.beteckning}`, d.dok_id]),
  );
  // A budget bill is several store documents with one reference; the law text is in the main one
  // (shortest dok_id), so prompts and pairs name that document whichever of them is linked.
  const canonical = new Map<string, string>();
  const mainOf = new Map<string, string>();
  for (const d of docs) {
    if (d.doktyp !== 'prop') continue;
    const ref = `${d.rm}:${d.beteckning}`;
    const have = mainOf.get(ref);
    if (!have || d.dok_id.length < have.length) mainOf.set(ref, d.dok_id);
  }
  for (const d of docs) {
    if (d.doktyp === 'prop') canonical.set(d.dok_id, mainOf.get(`${d.rm}:${d.beteckning}`)!);
  }
  const propDateById = new Map(
    docs
      .filter((d) => d.doktyp === 'prop' && d.datum !== undefined)
      .map((d) => [d.dok_id, d.datum!]),
  );
  const pairs: SfsPair[] = [];
  for (const p of promises) {
    if (p.type !== 'legislative') continue;
    if (opts.idPrefix && !p.id.startsWith(opts.idPrefix)) continue;
    if (opts.only && p.id !== opts.only) continue;
    const linked = new Set(
      p.evidence
        .filter((e) => e.kind === 'prop' && (e.relevance === 'full' || e.relevance === 'partial'))
        .map((e) => e.dok_id!)
        .map((id) => canonical.get(id) ?? id),
    );
    const byLaw = new Map<string, Set<string>>();
    for (const propId of [...linked].sort()) {
      for (const key of sfs.byProp[propId] ?? []) {
        if (!sfs.laws[key]) continue;
        let set = byLaw.get(key);
        if (!set) byLaw.set(key, (set = new Set()));
        set.add(propId);
      }
    }
    const isNew = (propId: string): boolean => {
      const datum = propDateById.get(propId);
      if (datum === undefined)
        throw new Error(
          `--since: proposition ${propId} (linked on ${p.id}) has no date in the Riksdag store, so it cannot be compared with ${opts.since}`,
        );
      return datum >= opts.since!;
    };
    const selected = !opts.ids || opts.ids.has(p.id);
    for (const [key, propIds] of byLaw) {
      if (!opts.laws?.has(key)) {
        if (!selected) continue;
        if (opts.since && ![...propIds].some(isNew)) continue;
      }
      const law = sfs.laws[key]!;
      pairs.push({
        id: `${p.id}::${key}`,
        promise_id: p.id,
        sfs_key: key,
        prop_ids: [...propIds],
        bet_ids: law.bets.map((b) => betByRef.get(b)).filter((x): x is string => !!x),
      });
    }
  }
  pairs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return opts.limit !== undefined ? pairs.slice(0, opts.limit) : pairs;
}

/**
 * Pairs for laws outside the promises' linked propositions (`--outside-laws`, hemsida-nha5): one
 * per keyword candidate, legislative promises only, with the law's own propositions (each budget
 * bill document mapped to the bill's main document) as `prop_ids`. Sorted by id.
 */
export function planOutsidePairs(
  candidates: readonly { promise_id: string; law: string }[],
  promises: readonly Pick<PlannablePromise, 'id' | 'type'>[],
  sfs: Pick<SfsStore, 'laws'>,
  docs: readonly PlannableDoc[],
): SfsPair[] {
  const legislative = new Set(promises.filter((p) => p.type === 'legislative').map((p) => p.id));
  const betByRef = new Map(
    docs.filter((d) => d.doktyp === 'bet').map((d) => [`${d.rm}:${d.beteckning}`, d.dok_id]),
  );
  const mainOf = new Map<string, string>();
  for (const d of docs) {
    if (d.doktyp !== 'prop') continue;
    const ref = `${d.rm}:${d.beteckning}`;
    const have = mainOf.get(ref);
    if (!have || d.dok_id.length < have.length) mainOf.set(ref, d.dok_id);
  }
  const refOf = new Map(
    docs.filter((d) => d.doktyp === 'prop').map((d) => [d.dok_id, `${d.rm}:${d.beteckning}`]),
  );
  const pairs: SfsPair[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    const law = sfs.laws[c.law];
    const id = `${c.promise_id}::${c.law}`;
    if (!law || !legislative.has(c.promise_id) || seen.has(id)) continue;
    seen.add(id);
    const propIds = [...new Set(law.props.map((p) => mainOf.get(refOf.get(p) ?? '') ?? p))].sort();
    pairs.push({
      id,
      promise_id: c.promise_id,
      sfs_key: c.law,
      prop_ids: propIds,
      bet_ids: law.bets.map((b) => betByRef.get(b)).filter((x): x is string => !!x),
      outside: true,
    });
  }
  return pairs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Every document that is Riksdag evidence on any of the promises (what counts as "linked"). */
export function linkedDokIds(promises: readonly Pick<PromiseRecord, 'evidence'>[]): Set<string> {
  return new Set(
    promises.flatMap((p) => p.evidence.filter(isRiksdagEvidence).map((e) => e.dok_id)),
  );
}

/**
 * The keyword candidates of `--outside-laws` for these promises: legislative, not already
 * `fulfilled`, against every law in `laws` (the in-scope laws that have their own text), minus the
 * pairs the ordinary planner reaches through a linked proposition. Shared by `judge-sfs` and the
 * term-end sweep's check (hemsida-vju3), so the two cannot drift apart.
 */
export function planOutsideLawPairs(
  promises: readonly PromiseRecord[],
  sfs: Pick<SfsStore, 'laws' | 'byProp'>,
  docs: readonly PlannableDoc[],
  laws: ReadonlyMap<string, { law: SfsLaw; text: string }>,
  minHits = 1,
): SfsPair[] {
  const selected = promises.filter(
    (p) => p.type === 'legislative' && p.verdict.value !== 'fulfilled',
  );
  // A law already reached through a linked proposition is the ordinary planner's pair.
  const reached = new Set(planSfsPairs(selected, sfs, docs).map((p) => p.id));
  const candidates = lawCandidates(
    selected.map((p) => ({ id: p.id, keywords: p.keywords ?? [] })),
    laws,
    reached,
    minHits,
  );
  return planOutsidePairs(candidates, selected, sfs, docs);
}

/** Words of a promise title that say nothing about its topic (`titleSimilarity`). */
const TITLE_STOP = new Set([
  'inom',
  'samt',
  'eller',
  'från',
  'till',
  'över',
  'under',
  'genom',
  'alla',
  'fler',
  'mera',
  'inte',
  'vissa',
  'både',
  'andra',
  'sina',
  'sitt',
  'större',
  'bättre',
  'mindre',
  'högre',
  'lägre',
  'kraftigt',
  'rejält',
  // the action of the promise, not its topic
  'inför',
  'införa',
  'införs',
  'skärp',
  'skärpt',
  'skärpta',
  'skärpa',
  'höjt',
  'höjd',
  'höjda',
  'sänk',
  'sänkt',
  'sänkta',
  'sänka',
  'slopa',
  'slopad',
  'slopat',
  'avskaffa',
  'stärk',
  'stärka',
  'stärkt',
  'ökad',
  'ökat',
  'ökade',
  'utöka',
  'utökad',
  // "X tas bort" is "avskaffa X"
  'bort',
  'tags',
]);
function titleWords(title: string): string[] {
  return [
    ...new Set(
      (title.toLowerCase().match(/[a-zåäöéü]+/g) ?? []).filter(
        (w) => w.length >= 4 && !TITLE_STOP.has(w),
      ),
    ),
  ];
}
/** Two words are the same when they share a prefix of 6 letters (or the whole shorter word, 4+). */
function sameWord(a: string, b: string): boolean {
  let k = 0;
  while (k < a.length && k < b.length && a[k] === b[k]) k++;
  return k >= 4 && k >= Math.min(6, a.length, b.length);
}

/**
 * How alike two promise titles are: the smaller of the shares of each title's content words found in
 * the other (crude prefix matching, so "särskild" matches "särskilda"). 1 = the same words.
 */
export function titleSimilarity(a: string, b: string): number {
  const wa = titleWords(a);
  const wb = titleWords(b);
  if (wa.length === 0 || wb.length === 0) return 0;
  const share = (x: string[], y: string[]) =>
    x.filter((w) => y.some((v) => sameWord(w, v))).length / x.length;
  return Math.min(share(wa, wb), share(wb, wa));
}

/** Titles at least this alike make two promises siblings (`planRelatedLawPairs`). */
export const SIBLING_TITLE_SIMILARITY = 2 / 3;
/** This many shared keywords make two promises siblings (`planRelatedLawPairs`). */
export const SIBLING_SHARED_KEYWORDS = 2;

/** Two keyword phrases are the same when they have as many words and each pair is `sameWord`. */
function sameKeyword(a: string, b: string): boolean {
  const wa = a.toLowerCase().match(/[a-zåäöéü0-9]+/g) ?? [];
  const wb = b.toLowerCase().match(/[a-zåäöéü0-9]+/g) ?? [];
  if (wa.length === 0 || wa.length !== wb.length) return false;
  return wa.every((w, i) => w === wb[i] || sameWord(w, wb[i]!));
}

/** How many of `a`'s keywords have a match among `b`'s (`sameKeyword`). */
export function sharedKeywords(a: readonly string[], b: readonly string[]): number {
  return a.filter((k) => b.some((l) => sameKeyword(k, l))).length;
}

/**
 * Laws a promise is related to without being reached through one of its own linked propositions
 * (the gap found in the 2018-2022 term-end sweep review, hemsida-sxt4.29), for legislative promises
 * not already `fulfilled`:
 * - **evidence**: a law whose deciding betänkande, or whose proposition, is Riksdag evidence on the
 *   promise itself (relevance full or partial). A promise often carries the betänkande but not the
 *   proposition, and the ordinary planner reaches laws only through propositions.
 * - **sibling**: a law that is `sfs` evidence (full or partial) on a sibling promise of the term. A
 *   sibling (any promise of the term, other sources included) has a title at least
 *   `minTitleSimilarity` alike (another party's version of the same promise), shares at least
 *   `minSharedKeywords` keywords, or shares a full or partial dir/sou/ds/bet/prop with the promise.
 * Acts from before `startYear` are left out, and so are pairs the ordinary planner already reaches.
 * Pairs come out as outside pairs (`planOutsidePairs`: the law's own propositions as `prop_ids`), so
 * `apply-links` links the proposition when the law is judged to deliver. Shared by `judge-sfs
 * --related-laws` and the term-end sweep's law check. Sorted by id.
 */
export function planRelatedLawPairs(
  targets: readonly PromiseRecord[],
  allPromises: readonly PromiseRecord[],
  sfs: Pick<SfsStore, 'laws' | 'byProp'>,
  docs: readonly PlannableDoc[],
  opts: { startYear: number; minTitleSimilarity?: number; minSharedKeywords?: number },
): SfsPair[] {
  const minSim = opts.minTitleSimilarity ?? SIBLING_TITLE_SIMILARITY;
  const minKeywords = opts.minSharedKeywords ?? SIBLING_SHARED_KEYWORDS;
  const refOf = new Map(docs.map((d) => [d.dok_id, `${d.rm}:${d.beteckning}`]));
  const lawsByBet = new Map<string, string[]>();
  const lawsByProp = new Map<string, string[]>();
  for (const [key, law] of Object.entries(sfs.laws)) {
    if (predatesTerm(law, opts.startYear)) continue;
    for (const b of law.bets) lawsByBet.set(b, [...(lawsByBet.get(b) ?? []), key]);
    for (const p of law.props) {
      const ref = refOf.get(p) ?? p;
      lawsByProp.set(ref, [...(lawsByProp.get(ref) ?? []), key]);
    }
  }
  const counts = (e: { relevance?: string }) => e.relevance === 'full' || e.relevance === 'partial';
  const ownDocs = (p: PromiseRecord) =>
    p.evidence
      .filter(isRiksdagEvidence)
      .filter((e) => (e.kind === 'bet' || e.kind === 'prop') && counts(e));
  /** Documents that make two promises siblings when both carry them. */
  const sharedKinds = new Set(['dir', 'sou', 'ds', 'bet', 'prop']);
  const siblingDocs = (p: PromiseRecord) =>
    p.evidence
      .filter(isRiksdagEvidence)
      .filter((e) => sharedKinds.has(e.kind) && counts(e))
      .map((e) => e.dok_id);
  const sfsLaws = (p: PromiseRecord) =>
    p.evidence
      .filter(isRiksdagEvidence)
      .filter((e) => e.kind === 'sfs' && counts(e) && sfs.laws[e.dok_id])
      .map((e) => e.dok_id);
  const withLaws = allPromises.filter((p) => sfsLaws(p).length > 0);

  const selected = targets.filter(
    (p) => p.type === 'legislative' && p.verdict.value !== 'fulfilled',
  );
  const reached = new Set(planSfsPairs(selected, sfs, docs).map((p) => p.id));
  const candidates: { promise_id: string; law: string }[] = [];
  for (const p of selected) {
    const laws = new Set<string>();
    const own = ownDocs(p);
    for (const e of own) {
      const ref = refOf.get(e.dok_id) ?? e.designation.replace(/^(Bet|Prop)\.\s*/, '');
      for (const k of (e.kind === 'bet' ? lawsByBet : lawsByProp).get(ref) ?? []) laws.add(k);
    }
    const ownIds = new Set(siblingDocs(p));
    for (const s of withLaws) {
      if (s.id === p.id) continue;
      const sibling =
        titleSimilarity(p.title, s.title) >= minSim ||
        sharedKeywords(p.keywords ?? [], s.keywords ?? []) >= minKeywords ||
        siblingDocs(s).some((id) => ownIds.has(id));
      if (sibling) for (const k of sfsLaws(s)) laws.add(k);
    }
    for (const k of laws) {
      if (predatesTerm(sfs.laws[k]!, opts.startYear)) continue;
      if (!reached.has(`${p.id}::${k}`)) candidates.push({ promise_id: p.id, law: k });
    }
  }
  return planOutsidePairs(candidates, selected, sfs, docs);
}

// ---- prompt ----

export interface JudgeInput {
  /** `madeOn`: the date the promise was made (its source's date, `source-dates.ts`), when known. */
  promise: {
    title: string;
    description: string;
    quote?: string | undefined;
    madeOn?: string | undefined;
  };
  law: Pick<SfsLaw, 'sfs' | 'title' | 'omfattning' | 'ikraft'>;
  /** Tier-1 text of each linked proposition the law cites, already trimmed. */
  propTexts: { designation: string; text: string }[];
  /** The deciding betänkande's proposal, only when it differs from the proposition. */
  betProposal?: { designation: string; text: string } | undefined;
  /** The law's own sections (lagtext and författningskommentar) from each cited proposition. */
  lawSections?: { designation: string; text: string }[] | undefined;
  /** The law's own text as printed in Svensk författningssamling (outside pairs). */
  sfsText?: string | undefined;
}

const MAX_OMFATTNING_CHARS = 1200;

export function buildPrompt(i: JudgeInput): string {
  const om = i.law.omfattning ?? '(saknas)';
  const parts = [
    `LÖFTE\nTitel: ${i.promise.title}\nBeskrivning: ${i.promise.description}` +
      (i.promise.quote ? `\nCitat ur överenskommelsen: ${i.promise.quote}` : '') +
      (i.promise.madeOn ? `\nLöftet gavs: ${i.promise.madeOn}` : ''),
    `LAG (författningsregistret)\nRubrik: ${i.law.title}\nSFS: ${i.law.sfs}\nOmfattning: ${
      om.length > MAX_OMFATTNING_CHARS ? om.slice(0, MAX_OMFATTNING_CHARS) + ' [...]' : om
    }\nIkraft: ${i.law.ikraft ?? '(saknas)'}`,
    ...i.propTexts.map((t) => `PROPOSITION ${t.designation}\n${t.text}`),
    ...(i.sfsText
      ? [`LAGENS EGEN TEXT I SVENSK FÖRFATTNINGSSAMLING (SFS ${i.law.sfs})\n${i.sfsText}`]
      : []),
    ...(i.lawSections ?? []).map(
      (t) => `LAGENS EGEN TEXT I PROPOSITION ${t.designation}\n${t.text}`,
    ),
    ...(i.betProposal
      ? [
          `UTSKOTTETS FÖRSLAG TILL RIKSDAGSBESLUT (betänkande ${i.betProposal.designation}, ändrar regeringens förslag)\n${i.betProposal.text}`,
        ]
      : []),
  ];
  return parts.join('\n\n');
}

/** Content-addressed key: judge kind (a fake run never fills real keys), model, template version, instructions and the exact prompt text. */
export function judgeKey(
  kind: string,
  model: string,
  prompt: string,
  instructions: string,
): string {
  return sha256(
    stableJson({
      judge_kind: kind,
      model,
      template_version: SFS_JUDGE_TEMPLATE_VERSION,
      instructions_sha256: sha256(instructions),
      prompt_sha256: sha256(prompt),
    }),
  );
}

const stripLeaders = (s: string) => s.replace(/\s*\.{4,}.*$/, '').trim();

const base = (s: string): string =>
  stripLeaders(s)
    .replace(/^\d+(\.\d+)*\s*/, '')
    .replace(/\s*Prop\.\s*\d{4}\/\d{2}:\d+/gi, '')
    .replace(/^förslag(et)? till\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/**
 * Comparable form of a law title or a bill heading. Strict: the register's own `(YYYY:N)` after
 * `Lag`/`Förordning` is dropped (the bill heading has none), any amended act's number stays. Loose: every
 * `(YYYY:N)` is dropped, for headings that omit the amended act's number or name a new law without its.
 */
export const normalizeLawTitle = (title: string, loose = false): string => {
  const t = base(title).replace(/^(lag|förordning|kungörelse)\s+\(\d{4}:\d+\)\s+/, '$1 ');
  return loose ? t.replace(/\s*\(\d{4}:\d+\)/g, '').trim() : t;
};

/** A bill's lagtext or författningskommentar heading: `2.1Förslag till ...`, `10.2Förslaget till ...`, `Förslag till ...`. */
const LAW_HEADING = /^(\d+(\.\d+)*\s*)?Förslag(et)? till (lag|förordning|[a-zåäö]+lag\b)/i;
const DOT_LEADER = /\.{4,}/;
/**
 * A lagtext footnote (`1 Senaste lydelse 2024:1220.`, `1Lagen omtryckt 1991:677. Senaste lydelse av`), which
 * starts like a numbered chapter heading but sits in the middle of the law's text.
 */
const FOOTNOTE =
  /^\d{1,2}\s*(Senaste lydelse|Lagen omtryckt|Balken omtryckt|Förordningen omtryckt|Jfr |Se )/;
/** A bill chapter or annex heading (short, no sentence punctuation, no `§`), which ends a law's run. */
const isSectionEnd = (t: string): boolean =>
  /^Bilaga \d/.test(t) ||
  (/^\d{1,2}\s*[A-ZÅÄÖ][a-zåäö]/.test(t) &&
    t.length < 90 &&
    !/[.:;§]$|§/.test(t) &&
    !FOOTNOTE.test(t));
/** A standalone heading before an annex that reprints an inquiry's or the Council on Legislation's draft. */
const DRAFT_MARKER = /^(Betänkandets|Promemorians|Lagrådsremissens|Utkastet till) lagförslag\s*$/i;
const MIN_RUN_CHARS = 150;

/**
 * Paragraphs that belong to the table of contents: a dot-leader row, or the one or two short paragraphs
 * before it (a wrapped entry puts the leaders on its last line).
 */
function tocParagraphs(paragraphs: readonly { text: string }[]): boolean[] {
  const dot = paragraphs.map((p) => DOT_LEADER.test(p.text));
  return paragraphs.map((p, i) => {
    if (dot[i] || dot[i + 1]) return true;
    return dot[i + 2] === true && paragraphs[i + 1]!.text.length < 100 && p.text.length < 100;
  });
}

/**
 * The law's own sections of a proposition: runs that start at a `Förslag till lag om ...` heading naming
 * this law (the lagtext, and the heading again in the författningskommentar), up to the next such heading
 * or chapter. Headings may be numbered, contain a `Prop. YYYY/YY:N` page header, or wrap over several
 * paragraphs. The table of contents (also wrapped entries) never starts or belongs to a run, a run
 * containing dot leaders is dropped, and the scan ends at a standalone `Betänkandets/Promemorians/
 * Lagrådsremissens lagförslag` heading or at the first annex after the författningskommentar, because annexes
 * reprint drafts that are not the bill's text. Each run is cut at `maxCharsEach`; null when the
 * proposition has no section for the law.
 */
export function extractLawSections(
  paragraphs: readonly { text: string }[],
  lawTitle: string,
  maxCharsEach: number,
  maxRuns = 2,
): string | null {
  const toc = tocParagraphs(paragraphs);
  let end = paragraphs.length;
  let afterKommentar = false;
  for (let i = 0; i < paragraphs.length; i++) {
    if (toc[i]) continue;
    const t = paragraphs[i]!.text;
    if (/^\d+\s*Författningskommentar/i.test(t)) afterKommentar = true;
    if (DRAFT_MARKER.test(t) || (afterKommentar && /^Bilaga \d/.test(t))) {
      end = i;
      break;
    }
  }
  for (const loose of [false, true]) {
    const want = normalizeLawTitle(lawTitle, loose);
    const runs: string[] = [];
    for (let i = 0; i < end && runs.length < maxRuns; i++) {
      const t = paragraphs[i]!.text;
      if (toc[i] || !LAW_HEADING.test(t)) continue;
      // A heading may wrap over the next few short paragraphs.
      let head = t;
      let next = i + 1;
      let matched = normalizeLawTitle(head, loose) === want;
      for (let k = 0; k < 4 && !matched && next < end; k++) {
        const u = paragraphs[next]!.text;
        if (
          toc[next] ||
          u.length > 100 ||
          LAW_HEADING.test(u) ||
          isSectionEnd(u) ||
          /^Härigenom/.test(u)
        )
          break;
        head += ' ' + u;
        next++;
        matched = normalizeLawTitle(head, loose) === want;
      }
      if (!matched) continue;
      const body: string[] = [t];
      let leaders = false;
      for (let j = i + 1; j < end; j++) {
        const u = paragraphs[j]!.text;
        if (LAW_HEADING.test(u) || isSectionEnd(u)) break;
        if (DOT_LEADER.test(u)) leaders = true;
        body.push(u);
      }
      const text = body.join('\n');
      if (leaders || text.length < MIN_RUN_CHARS) continue;
      runs.push(
        text.length <= maxCharsEach ? text : text.slice(0, maxCharsEach) + '\n[... avkortat ...]',
      );
    }
    if (runs.length) return runs.join('\n\n');
  }
  return null;
}

/** Tier-1 sections to a text, the proposal sections first, cut at `maxChars`. */
export function renderTier1(
  sections: readonly { heading: string; text: string }[],
  maxChars: number,
): string {
  const proposal = (h: string) => /förslag till riksdagsbeslut|lagförslag/i.test(h);
  const ordered = [
    ...sections.filter((s) => proposal(s.heading)),
    ...sections.filter((s) => !proposal(s.heading)),
  ];
  const text = ordered.map((s) => (s.heading ? `## ${s.heading}\n${s.text}` : s.text)).join('\n\n');
  return text.length <= maxChars ? text : text.slice(0, maxChars) + '\n[... avkortat ...]';
}

/**
 * The part of a betänkande that states the committee's proposal, but only when it changes the
 * government's bill ("med de ändringar som följer av ..."); null otherwise.
 */
export function changedProposal(
  sections: readonly { heading: string; text: string }[],
  maxChars: number,
): string | null {
  const full = sections.map((s) => s.text).join('\n\n');
  const at = full.search(/Utskottets förslag till riksdagsbeslut/i);
  if (at < 0) return null;
  const passage = full.slice(at);
  const hasChange = /med (de |den )?ändring(ar)? som (följer av|framgår av)|med följande ändring/i;
  if (!hasChange.test(passage)) return null;
  return passage.slice(0, maxChars);
}

// ---- judges ----

export interface JudgeResult {
  coverage: Coverage;
  tokens: number;
  cost_usd?: number;
}
export interface CoverageJudge {
  kind: string;
  judge(prompt: string, instructions: string): Promise<JudgeResult>;
}

/** `maxTurns` marks an Agent SDK `error_max_turns`: that one request ran out of turns, nothing else is wrong. */
export class JudgeError extends Error {
  status: number | null | undefined;
  maxTurns: boolean;
  constructor(message: string, status?: number | null, maxTurns = false) {
    super(message);
    this.name = 'JudgeError';
    this.status = status;
    this.maxTurns = maxTurns;
  }
}
/** Rate limits, overload, server errors and running out of turns: skip the request, a re-run retries it. */
export function isTransientJudgeError(err: unknown): boolean {
  if (!(err instanceof JudgeError)) return false;
  if (err.maxTurns) return true;
  const s = err.status;
  return typeof s === 'number' && (s === 429 || s === 529 || s >= 500);
}

/** The parts of an Agent SDK result message the judge reads (structural, so tests need no SDK). */
export interface ClaudeMessage {
  subtype: string;
  is_error: boolean;
  api_error_status?: number | null;
  result?: string;
  errors?: string[];
  structured_output?: unknown;
  modelUsage: Record<
    string,
    {
      inputTokens: number;
      outputTokens: number;
      cacheReadInputTokens: number;
      cacheCreationInputTokens: number;
      costUSD?: number;
    }
  >;
  usage: { input_tokens: number };
}

export function parseClaudeCoverage(message: ClaudeMessage): JudgeResult {
  if (message.subtype !== 'success' || message.is_error) {
    const detail = message.result ?? message.errors?.join('; ') ?? 'no detail';
    throw new JudgeError(
      `claude: ${message.subtype} (status ${message.api_error_status ?? '-'}): ${detail}`,
      message.api_error_status,
      message.subtype === 'error_max_turns',
    );
  }
  const parsed = coverageSchema.safeParse(message.structured_output);
  if (!parsed.success) {
    throw new Error(`claude: structured_output does not match the schema: ${parsed.error.message}`);
  }
  const usages = Object.values(message.modelUsage);
  const tokens = usages.length
    ? usages.reduce(
        (s, u) =>
          s + u.inputTokens + u.outputTokens + u.cacheReadInputTokens + u.cacheCreationInputTokens,
        0,
      )
    : message.usage.input_tokens;
  const costs = usages.map((u) => u.costUSD);
  const cost_usd =
    costs.length && costs.every((c) => typeof c === 'number')
      ? (costs as number[]).reduce((a, b) => a + b, 0)
      : undefined;
  return { coverage: parsed.data, tokens, ...(cost_usd === undefined ? {} : { cost_usd }) };
}

/** Agent SDK on the local Claude Code login (a subscription), not a billed API key. */
export function createClaudeCoverageJudge(model: string): CoverageJudge {
  return {
    kind: 'claude',
    async judge(prompt, instructions) {
      for await (const message of isolatedQuery({
        prompt,
        options: {
          model,
          maxTurns: 3, // structured output occasionally needs a second turn (error_max_turns at 1)
          thinking: { type: 'disabled' },
          systemPrompt: instructions,
          outputFormat: { type: 'json_schema', schema: COVERAGE_JSON_SCHEMA },
        },
      })) {
        if (message.type !== 'result') continue;
        return parseClaudeCoverage(message as unknown as ClaudeMessage);
      }
      throw new Error('claude: query() ended without a result message');
    },
  };
}

/**
 * Pull the coverage judgement out of a Messages API response. `tool_choice` is `auto` (forcing a tool
 * call is no longer supported on current models), so the model is not guaranteed to call `coverage` —
 * the prompt instructs it to, but a response with no matching `tool_use` block is possible and must
 * fail clearly rather than parse `undefined` into a confusing zod error.
 */
export function parseApiCoverage(
  message: {
    content: Array<{ type: string; name?: string; input?: unknown }>;
    usage: {
      input_tokens: number;
      output_tokens: number;
      cache_read_input_tokens?: number | null;
      cache_creation_input_tokens?: number | null;
    };
  },
  model: string,
): JudgeResult {
  const block = message.content.find((b) => b.type === 'tool_use' && b.name === 'coverage');
  if (!block) {
    throw new Error(
      'api: the model did not call the `coverage` tool (no matching tool_use block in the response)',
    );
  }
  const parsed = coverageSchema.safeParse(block.input);
  if (!parsed.success) {
    throw new Error(`api: no valid coverage judgement in the response: ${parsed.error.message}`);
  }
  const u = message.usage;
  const tokens =
    u.input_tokens +
    u.output_tokens +
    (u.cache_read_input_tokens ?? 0) +
    (u.cache_creation_input_tokens ?? 0);
  return { coverage: parsed.data, tokens, cost_usd: costUsdFromUsage(model, u) };
}

/**
 * The `api` judge's `max_tokens`, which `estimateCostUsd`'s worst-case output must assume
 * (hemsida-m6te, same gap as hemsida-8b2j in write-reasoning): with several requests in flight the
 * guard reserves each one's estimate, so a short-output guess let a batch of long (or truncated)
 * responses overspend the cap. Exported so the two stay in sync.
 */
export const SFS_JUDGE_MAX_OUTPUT_TOKENS = 1024;

/**
 * Billed Messages API (needs ANTHROPIC_API_KEY, gated behind `assertCiApiBilling`). Cost is computed
 * from the response's real token usage at the per-model price table in `api-billing.ts`, not the flat
 * `estimateCostUsd` guess, so `--max-cost` caps real spend.
 */
export function createApiCoverageJudge(model: string, client?: Anthropic): CoverageJudge {
  return {
    kind: 'api',
    async judge(prompt, instructions) {
      const response = await (client ??= createClient()).messages.create({
        model,
        max_tokens: SFS_JUDGE_MAX_OUTPUT_TOKENS,
        system: `${instructions}\n\nAlways call the \`coverage\` tool with your answer; never reply with plain text.`,
        tools: [
          {
            name: 'coverage',
            description: 'Record the coverage judgement of this promise/law pair.',
            input_schema: COVERAGE_JSON_SCHEMA as unknown as Anthropic.Tool.InputSchema,
            strict: true,
          },
        ],
        tool_choice: { type: 'auto' },
        messages: [{ role: 'user', content: prompt }],
      });
      return parseApiCoverage(response, model);
    },
  };
}

/** Deterministic offline judge for tests and smoke runs: 'none' unless the law title shares words with the promise. */
export function createFakeCoverageJudge(): CoverageJudge {
  const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]{5,}/gu) ?? []);
  return {
    kind: 'fake',
    async judge(prompt) {
      const law = /Rubrik: (.*)/.exec(prompt)?.[1] ?? '';
      const promise = /Titel: (.*)/.exec(prompt)?.[1] ?? '';
      const promiseWords = words(promise);
      const shared = [...words(law)].filter((w) => promiseWords.has(w)).length;
      const label: CoverageLabel = shared >= 2 ? 'full' : shared === 1 ? 'partial' : 'none';
      return {
        coverage: {
          coverage: label,
          confidence: 'low',
          covered_sv: label === 'none' ? '' : 'fake',
          missing_sv: label === 'full' ? '' : 'fake',
          reason: `fake judge: ${shared} shared title word(s)`,
        },
        tokens: Math.ceil(prompt.length / 3),
      };
    },
  };
}

export function createCoverageJudge(
  kind: string,
  model: string,
  env: Record<string, string | undefined> = process.env,
  opts: { ciApiBilling?: boolean } = {},
): CoverageJudge {
  if (kind === 'fake') return createFakeCoverageJudge();
  if (kind === 'claude') {
    if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN) {
      throw new Error(
        'ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN is set; the judge runs through the local subscription login (claude login), so unset it before running',
      );
    }
    return createClaudeCoverageJudge(model);
  }
  if (kind === 'api') {
    assertCiApiBilling({ flag: opts.ciApiBilling ?? false, env });
    // Fail fast on an unpriced model before any request is sent, so the budget guard never counts
    // a real request whose cost we could not have charged against --max-cost.
    priceForModel(model);
    return createApiCoverageJudge(model);
  }
  throw new Error(`unknown judge kind: ${kind}`);
}

// ---- cache and run ----

export interface CoverageCache {
  has(key: string): boolean;
  get(key: string): { coverage: Coverage; tokens: number } | undefined;
  put(key: string, entry: { coverage: Coverage; tokens: number }): void;
}
export function createMemoryCoverageCache(): CoverageCache {
  const m = new Map<string, { coverage: Coverage; tokens: number }>();
  return { has: (k) => m.has(k), get: (k) => m.get(k), put: (k, e) => void m.set(k, e) };
}

export interface SfsRequest {
  pair: SfsPair;
  key: string;
  prompt: string;
  estimated_cost_usd: number;
}
export interface RunSummary {
  /** `incomplete`: finished, but some requests were skipped on transient errors or error_max_turns. */
  status: 'complete' | 'incomplete' | 'budget_exceeded' | 'failed';
  error?: string;
  total: number;
  cached: number;
  sent: number;
  skipped: number;
  cost_usd: number;
  tokens: number;
}

/**
 * Flat price used to estimate a request before it is sent (input at Sonnet pricing plus the
 * worst-case output of `SFS_JUDGE_MAX_OUTPUT_TOKENS`, scaled by 1.5 after the pilot: SDK overhead made
 * real cost about 1.5x the raw estimate). The output used to be a 400-token guess; under concurrency
 * that under-reserved for long responses (hemsida-m6te).
 * This predates `api-billing.ts`'s price table and still uses the older Sonnet rate it was tuned
 * against ($3/$15 per MTok) rather than the current `claude-sonnet-5-5` price ($2/$10) — deliberately
 * left higher: it is only a pre-send sizing guess for the budget guard (`runRequests`'s
 * `estimated_cost_usd`), and the `api` judge's real spend always comes from `costUsdFromUsage`
 * afterwards, so overestimating here makes the guard conservative rather than wrong.
 */
export const estimateCostUsd = (prompt: string, instructions: string): number =>
  1.5 *
  (((prompt.length + instructions.length) / 3) * (3 / 1e6) +
    SFS_JUDGE_MAX_OUTPUT_TOKENS * (15 / 1e6));

/** Runs the uncached requests with a concurrency limit and a hard cost guard; completed ones are cached. */
export async function runRequests(
  requests: readonly SfsRequest[],
  opts: {
    judge: CoverageJudge;
    instructions: string;
    cache: CoverageCache;
    concurrency?: number;
    /** Cap for this call; the CLI passes the run's cap minus what earlier calls under the same name spent. */
    maxCostUsd: number;
    onProgress?: (done: number, total: number) => void;
    /** Called after each completed request with this call's running spend, so a crash loses nothing. */
    onSpend?: (costUsd: number) => void;
  },
): Promise<RunSummary> {
  const todo = requests.filter((r) => !opts.cache.has(r.key));
  const s: RunSummary = {
    status: 'complete',
    total: requests.length,
    cached: requests.length - todo.length,
    sent: 0,
    skipped: 0,
    cost_usd: 0,
    tokens: 0,
  };
  let next = 0;
  let inflight = 0;
  let stopped = false;
  async function worker(): Promise<void> {
    while (!stopped && next < todo.length) {
      const req = todo[next++]!;
      if (s.cost_usd + inflight + req.estimated_cost_usd > opts.maxCostUsd) {
        stopped = true;
        s.status = 'budget_exceeded';
        s.error = `budget guard: spent $${s.cost_usd.toFixed(4)}, next request estimated $${req.estimated_cost_usd.toFixed(4)}, cap $${opts.maxCostUsd}; completed requests are cached, re-run to resume`;
        return;
      }
      inflight += req.estimated_cost_usd;
      try {
        const res = await opts.judge.judge(req.prompt, opts.instructions);
        opts.cache.put(req.key, { coverage: res.coverage, tokens: res.tokens });
        s.sent++;
        s.tokens += res.tokens;
        s.cost_usd += res.cost_usd ?? req.estimated_cost_usd;
        opts.onSpend?.(s.cost_usd);
        opts.onProgress?.(s.cached + s.sent, s.total);
      } catch (err) {
        if (isTransientJudgeError(err)) {
          s.skipped++;
          continue;
        }
        stopped = true;
        if (s.status === 'complete') {
          s.status = 'failed';
          s.error = err instanceof Error ? err.message : String(err);
        }
      } finally {
        inflight -= req.estimated_cost_usd;
      }
    }
  }
  const n = Math.max(1, Math.min(opts.concurrency ?? 4, todo.length || 1));
  await Promise.all(Array.from({ length: n }, () => worker()));
  if (s.skipped > 0 && s.status === 'complete') {
    s.status = 'incomplete';
    s.error = `${s.skipped} request(s) skipped on transient errors (429/529/5xx/error_max_turns); re-run to retry them`;
  }
  return s;
}

export interface SfsResult {
  id: string;
  promise_id: string;
  sfs: string;
  sfs_dok_id: string;
  label: CoverageLabel;
  confidence: z.infer<typeof confidenceSchema>;
  covered_sv: string;
  missing_sv: string;
  reason: string;
  /** Template version of the prompt that produced this judgement. */
  template_version: string;
  /** An outside pair (`SfsPair.outside`): the law's propositions, for `apply-links` to link. */
  outside?: true;
  prop_ids?: string[];
}

/** Results of every request that has a cached judgement, in pair order. */
export function collectResults(
  requests: readonly SfsRequest[],
  cache: CoverageCache,
  laws: Record<string, SfsLaw>,
  templateVersion: string = SFS_JUDGE_TEMPLATE_VERSION,
): { results: SfsResult[]; missing: number } {
  const results: SfsResult[] = [];
  let missing = 0;
  for (const r of requests) {
    const hit = cache.get(r.key);
    if (!hit) {
      missing++;
      continue;
    }
    results.push({
      id: r.pair.id,
      promise_id: r.pair.promise_id,
      sfs: laws[r.pair.sfs_key]!.sfs,
      sfs_dok_id: r.pair.sfs_key,
      label: hit.coverage.coverage,
      confidence: hit.coverage.confidence,
      covered_sv: hit.coverage.covered_sv,
      missing_sv: hit.coverage.missing_sv,
      reason: hit.coverage.reason,
      template_version: templateVersion,
      ...(r.pair.outside ? { outside: true as const, prop_ids: r.pair.prop_ids } : {}),
    });
  }
  return { results, missing };
}

/**
 * Re-judging after a template change: pairs the earlier run labelled in `rerunLabels` (or never judged)
 * are sent again. An earlier label outside `rerunLabels` is kept only when its result already carries the
 * current template version (same input). A none or weaker label from another template version is
 * re-judged too: a changed template changes the input and can move labels up as well as down.
 * `kept` carries each kept result with its own template version.
 */
export function splitByEarlierRun(
  pairs: readonly SfsPair[],
  earlier: readonly SfsResult[],
  rerunLabels: ReadonlySet<string>,
  currentVersion: string = SFS_JUDGE_TEMPLATE_VERSION,
): { rerun: SfsPair[]; kept: SfsResult[] } {
  const byId = new Map(earlier.map((r) => [r.id, r]));
  const rerun: SfsPair[] = [];
  const kept: SfsResult[] = [];
  for (const p of pairs) {
    const old = byId.get(p.id);
    if (old && !rerunLabels.has(old.label) && old.template_version === currentVersion)
      kept.push(old);
    else rerun.push(p);
  }
  return { rerun, kept };
}

/**
 * Recheck mode: only the pairs the earlier run labelled `full` (any confidence) are judged again, with the
 * complete law section. Everything else keeps its earlier result untouched. Pairs the earlier run never
 * judged are neither rejudged nor kept (`unjudged`): a recheck refines a run, it does not extend it.
 * A full that already carries `recheckVersion` is kept (same input).
 */
export function splitForRecheck(
  pairs: readonly SfsPair[],
  earlier: readonly SfsResult[],
  recheckVersion: string = SFS_RECHECK_TEMPLATE_VERSION,
): { rerun: SfsPair[]; kept: SfsResult[]; unjudged: SfsPair[] } {
  const byId = new Map(earlier.map((r) => [r.id, r]));
  const rerun: SfsPair[] = [];
  const kept: SfsResult[] = [];
  const unjudged: SfsPair[] = [];
  for (const p of pairs) {
    const old = byId.get(p.id);
    if (!old) unjudged.push(p);
    else if (old.label === 'full' && old.template_version !== recheckVersion) rerun.push(p);
    else kept.push(old);
  }
  return { rerun, kept, unjudged };
}

/** Earlier results with the file-level template version as default; a version on the result itself wins (files from a recheck are mixed). */
export function resultsWithFileVersion(
  fileVersion: string,
  results: readonly Record<string, unknown>[],
): SfsResult[] {
  return results.map((r) => ({ template_version: fileVersion, ...r })) as unknown as SfsResult[];
}

/** Most of an outside law's SFS text the prompt carries (`--outside-laws`). */
export const MAX_SFS_TEXT_CHARS = 14000;

/**
 * An outside law's SFS text cut for the prompt, marked when cut. A long law keeps its start, its end
 * and the parts around the promise's terms (`terms`: its keywords and title, `excerptLawText`), so
 * the paragraph that concerns the promise is not lost behind the cut (hemsida-m4hj).
 */
export function trimSfsText(
  text: string,
  max = MAX_SFS_TEXT_CHARS,
  terms: readonly string[] = [],
): string {
  return excerptLawText(text, promiseTermStems(terms), max);
}
