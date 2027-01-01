/**
 * Pure helpers for the promise page: the "Vad har hänt?" timeline steps, the sidebar links and the
 * vote table. No Astro or React imports so they can be unit-tested with fixtures.
 */
import { partyRole } from './terms';
import type { Term } from '@/schema/term';
import {
  PARTIES,
  ROLES,
  agreementName,
  VERDICT_LABELS,
  isRiksdagEvidence,
  type AgreementEvidence,
  type BudgetEvidence,
  type StatisticEvidence,
  type VERDICTS,
  type Evidence,
  type PromiseRecord,
  type RiksdagEvidence,
  type Source,
  type VoteValue,
} from '@/schema/promise';
import { isForordning } from '@/lib/promise-labels';
import { REPO_URL, SUBMISSION_TYPE_OPTIONS, submissionUrl } from '@/lib/repo';

/**
 * Riksdag pipeline stages in order. `sou` and `ds` share one stage, a `skr` (regeringsskrivelse,
 * the government's own paper to the Riksdag) sits in the `prop` stage; `mot` sits outside it.
 */
export const PIPELINE_STAGES = ['dir', 'utredning', 'prop', 'bet', 'sfs'] as const;
export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export function stageOf(kind: RiksdagEvidence['kind']): PipelineStage | 'mot' | 'vote' {
  if (kind === 'sou' || kind === 'ds') return 'utredning';
  if (kind === 'skr') return 'prop';
  return kind;
}

/** Shown for a pipeline stage with no linked document. States absence of a link, nothing more. */
export const MISSING_LABELS: Record<PipelineStage, string> = {
  dir: 'Inget direktiv kopplat ännu',
  utredning: 'Ingen utredning (SOU/Ds) kopplad ännu',
  prop: 'Ingen proposition kopplad ännu',
  bet: 'Inget betänkande kopplat ännu',
  sfs: 'Ingen lag (SFS) kopplad ännu',
};

export type TimelineStep =
  | {
      type: 'promise';
      /** E.g. "Vallöfte" or "Utfäst i Tidöavtalet". */
      label: string;
      date: string | undefined;
      sourceTitle: string | undefined;
      page: number | undefined;
    }
  | { type: 'agreement'; evidence: AgreementEvidence }
  | { type: 'document'; stage: PipelineStage | 'mot' | 'vote'; evidence: RiksdagEvidence }
  | { type: 'budget'; evidence: BudgetEvidence }
  | { type: 'statistic'; evidence: StatisticEvidence }
  | { type: 'missing'; stage: PipelineStage; label: string };

function promiseLabel(source: Source | undefined): string {
  if (!source) return 'Utfäst';
  if (source.kind === 'manifesto') return 'Vallöfte';
  if (source.kind === 'government_agreement') return `Utfäst i ${agreementName(source)}`;
  return 'Utfäst';
}

const byDate = (a: { date: string }, b: { date: string }) => a.date.localeCompare(b.date);

/** Keeps the first entry per document (`dok_id`), optionally skipping ones already shown. */
export function uniqueDocuments<T extends { dok_id: string }>(
  docs: readonly T[],
  seen: Set<string> = new Set(),
): T[] {
  return docs.filter((d) => {
    if (seen.has(d.dok_id)) return false;
    seen.add(d.dok_id);
    return true;
  });
}

/**
 * Documents reached through an agreement, without the ones already in the promise's own timeline
 * (or in an earlier linked timeline). Linked promises left with nothing to show are dropped.
 */
export function withoutShownDocuments<T extends { evidence: RiksdagEvidence[] }>(
  own: readonly Evidence[],
  linked: readonly T[],
): T[] {
  const seen = new Set(own.filter(isRiksdagEvidence).map((e) => e.dok_id));
  return linked
    .map((t) => ({ ...t, evidence: uniqueDocuments(t.evidence, seen) }))
    .filter((t) => t.evidence.length > 0);
}

/**
 * Builds the timeline: the promise itself, then every agreement, Riksdag document, budget and
 * statistic entry in date order (same day: pipeline order), then a dashed "missing" step for every
 * pipeline stage without a document. A `not_assessable` promise gets no missing steps: there is
 * nothing to wait for. A contradicting document does not fill its stage, except the law (`sfs`)
 * that does the opposite of a `broken` promise with a government or support party: that law is the
 * contrary act, so no law is waited for; likewise a contradicting `bet` with the promise party's own
 * recorded vote on a `broken` promise. Never invents steps from the verdict.
 */
export function buildTimelineSteps(
  promise: Pick<PromiseRecord, 'source' | 'evidence'> & {
    roles?: PromiseRecord['roles'];
    parties?: PromiseRecord['parties'];
    verdict?: Pick<PromiseRecord['verdict'], 'value'>;
    negative?: PromiseRecord['negative'];
  },
  source: Source | undefined,
): TimelineStep[] {
  const docs = uniqueDocuments(promise.evidence.filter(isRiksdagEvidence));
  const stageIndex = (d: RiksdagEvidence) => {
    const i = (PIPELINE_STAGES as readonly string[]).indexOf(stageOf(d.kind));
    return i === -1 ? PIPELINE_STAGES.length : i;
  };
  const dated: { date: string; step: TimelineStep }[] = [
    ...promise.evidence
      .filter((e): e is AgreementEvidence => e.kind === 'agreement')
      .map((evidence) => ({
        date: evidence.date,
        step: { type: 'agreement', evidence } as TimelineStep,
      })),
    ...[...docs]
      .sort((a, b) => stageIndex(a) - stageIndex(b))
      .map((evidence) => ({
        date: evidence.date,
        step: { type: 'document', stage: stageOf(evidence.kind), evidence } as TimelineStep,
      })),
    ...promise.evidence
      .filter((e): e is BudgetEvidence => e.kind === 'budget')
      .map((evidence) => ({
        date: evidence.date,
        step: { type: 'budget', evidence } as TimelineStep,
      })),
    ...promise.evidence
      .filter((e): e is StatisticEvidence => e.kind === 'statistic')
      .map((evidence) => ({
        date: evidence.date,
        step: { type: 'statistic', evidence } as TimelineStep,
      })),
  ].sort(byDate);

  // Government acts never break an opposition-only promise, so there the law does not count. On a
  // broken negative promise the act it ruled out is the contradicting entry of any kind.
  const brokenByLaw =
    promise.verdict?.value === 'broken' &&
    Object.values(promise.roles ?? {}).some((r) => r === 'government' || r === 'support');
  // A contrary decision with a recorded vote of every promise party (hemsida-fu6g) is their own
  // act whatever their role, so on a broken promise it fills the decision stage.
  const brokenByOwnVote = (d: RiksdagEvidence) =>
    promise.verdict?.value === 'broken' &&
    (d.kind === 'bet' || d.kind === 'vote') &&
    d.vote_point !== undefined &&
    (promise.parties ?? []).length > 0 &&
    (promise.parties ?? []).every((x) => {
      const v = d.votes?.[x as keyof NonNullable<typeof d.votes>];
      return v === 'yes' || v === 'no' || (d.kind === 'vote' && v === 'abstain');
    });
  const fillsStage = (d: RiksdagEvidence) =>
    d.relevance !== 'contradicts' ||
    (brokenByLaw && (d.kind === 'sfs' || promise.negative === true)) ||
    brokenByOwnVote(d);

  // A promise about forming a government is settled by chamber votes, not by the pipeline stages.
  const votesOnly = docs.length > 0 && docs.every((d) => d.kind === 'vote');

  const missing: TimelineStep[] =
    promise.verdict?.value === 'not_assessable' || votesOnly
      ? []
      : PIPELINE_STAGES.filter(
          (stage) => !docs.some((d) => stageOf(d.kind) === stage && fillsStage(d)),
        ).map((stage) => ({ type: 'missing', stage, label: MISSING_LABELS[stage] }));

  return [
    {
      type: 'promise',
      label: promiseLabel(source),
      date: source?.date,
      sourceTitle: source?.title,
      page: promise.source.page,
    },
    ...dated.map((d) => d.step),
    ...missing,
  ];
}

type Verdict = (typeof VERDICTS)[number];

/** The fields of a `verdict-history.json` entry the page reads (tools/lib/data-review/history.ts). */
export interface ReviewHistoryEntry {
  id: string;
  date: string;
  source: string;
  from_verdict?: string | undefined;
  categories: readonly string[];
  pr_number?: number | undefined;
}

/**
 * Swedish wording for the reviewer's finding categories (tools/lib/data-review/types.ts). `minor`
 * is left out on purpose: it never causes a rejection.
 */
export const REVERT_REASONS: Record<string, string> = {
  planned_not_decided:
    'Bedömningen byggde på ett betänkande som riksdagen ännu inte hade röstat om.',
  continuing_budget_line:
    'Belägget var ett kapitel i budgetpropositionen som inte visade någon ny eller ändrad åtgärd för löftet.',
  budget_direction_contradicts:
    'Budgetändringen som angavs som stöd för löftet gick i motsatt riktning.',
  outcome_type_rule:
    'Löftet gäller ett mätbart resultat. Då räcker inte riksdagens dokument som belägg, det behövs också statistik.',
  unit_error: 'Ett belopp i motiveringen var tusen gånger för stort eller för litet.',
  false_absence_claim:
    'Motiveringen påstod att ett dokument inte tog upp en sak som dokumentet faktiskt tar upp.',
  evidence_mismatch: 'Belägget handlade inte om den åtgärd som löftet gäller.',
  false_decision_claim:
    'Motiveringen påstod att riksdagen hade fattat ett beslut, men inget av beläggen visar det.',
  date_inconsistency:
    'Datumen på beläggen stämde inte med varandra, eller så saknades ett riktigt datum.',
  unsupported_broken: 'Beslutet visade inte att partiet självt hade gått emot löftet.',
  other_rule_violation: 'Bedömningen följde inte reglerna för hur vi bedömer löften.',
  progress_line: 'Listorna över vad som är klart och vad som återstår stämde inte med dokumenten.',
};

export interface Retraction {
  text: string;
  date: string;
  /** Empty when nothing records why: then the page gives no reason. */
  reasons: string[];
}

const verdictLabel = (value: string | undefined): string | undefined =>
  value && value !== 'unassessed' ? VERDICT_LABELS[value as Verdict] : undefined;

/**
 * Why an unassessed promise is not simply "never assessed": the latest reviewer rejection in the
 * term's verdict history, else an earlier verdict in the promise's own history. Undefined when the
 * promise has a verdict now or nothing of the kind is recorded. Reasons come only from the review
 * record's categories.
 */
export function retractionOf(
  promise: Pick<PromiseRecord, 'id' | 'verdict'>,
  entries: readonly ReviewHistoryEntry[],
): Retraction | undefined {
  if (promise.verdict.value !== 'unassessed') return undefined;
  const rejection = entries.findLast((e) => e.id === promise.id && e.source === 'reviewer_revert');
  if (rejection) {
    const label = verdictLabel(rejection.from_verdict);
    return {
      text: label
        ? `En AI-modell föreslog bedömningen ”${label}”. En automatisk granskning underkände förslaget.`
        : 'En AI-modell föreslog ett belägg för löftet. En automatisk granskning underkände förslaget.',
      date: rejection.date,
      reasons: rejection.categories.flatMap((c) => REVERT_REASONS[c] ?? []),
    };
  }
  const earlier = promise.verdict.history.findLast((h) => h.value !== 'unassessed');
  if (!earlier) return undefined;
  return {
    text: `Löftet hade tidigare bedömningen ”${VERDICT_LABELS[earlier.value]}” (${earlier.date}). Den har dragits tillbaka.`,
    date: promise.verdict.date,
    reasons: [],
  };
}

export interface ReviewRecord {
  date: string;
  text: string;
  reasons: string[];
  /** The pull request named in the record, when it names one. */
  pr: { number: number; url: string } | undefined;
}

/**
 * The second-reviewer records in the verdict history for one promise, newest first. The history only
 * holds rejections and corrections, never approvals, so an empty list says nothing about whether the
 * verdict was reviewed.
 */
export function reviewRecords(id: string, entries: readonly ReviewHistoryEntry[]): ReviewRecord[] {
  return entries
    .filter((e) => e.id === id && (e.source === 'reviewer_revert' || e.source === 'reviewer_retry'))
    .reverse()
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((e) => ({
      date: e.date,
      text:
        e.source === 'reviewer_retry'
          ? 'En AI-modell föreslog en ändring, men en automatisk granskning underkände förslaget. Ett omarbetat förslag godkändes sedan.'
          : 'En AI-modell föreslog en ändring av bedömningen eller beläggen. En automatisk granskning underkände förslaget, och ändringen gjordes inte.',
      reasons: e.categories.flatMap((c) => REVERT_REASONS[c] ?? []),
      pr:
        e.pr_number === undefined
          ? undefined
          : { number: e.pr_number, url: `${REPO_URL}/pull/${e.pr_number}` },
    }));
}

/**
 * One line on what made a promise `fulfilled`, following the rule `checkVerdictEvidence` applies to
 * its type and evidence. Undefined for other verdicts, or when no rule can be pointed to.
 */
export function whyFulfilled(
  promise: Pick<PromiseRecord, 'type' | 'parties' | 'roles' | 'evidence' | 'verdict'>,
): string | undefined {
  if (promise.verdict.value !== 'fulfilled') return undefined;
  const docs = promise.evidence
    .filter(isRiksdagEvidence)
    .filter((e) => e.relevance !== 'contradicts');
  const opposition = promise.parties.every((p) => promise.roles[p] === 'opposition');
  if (promise.type === 'inquiry') {
    if (docs.some((e) => e.kind === 'dir'))
      return 'Löftet gäller en utredning, och det räcker att den har tillsatts genom ett direktiv.';
    // An opposition party cannot appoint an inquiry; its own motion asking for it is its act
    // (hemsida-89cr, `checkVerdictEvidence`).
    return opposition && docs.some((e) => e.kind === 'mot' && e.relevance === 'full')
      ? 'Partiet var i opposition och kunde inte själv tillsätta en utredning. Det föreslog utredningen i en motion. Det betyder inte att riksdagen beslutade om det.'
      : undefined;
  }
  if (promise.type === 'outcome')
    return 'Löftet gäller ett resultat. Statistiken visar att målet har nåtts, och det finns också dokument om åtgärder.';
  if (promise.type === 'budget') {
    const decisions = docs.flatMap((e) => ('budget_decision' in e ? [e.budget_decision] : []));
    if (decisions.some((d) => d?.covers === 'money'))
      return 'Löftet gäller både pengar och en lag. Riksdagen har beslutat om pengarna, och lagen är utfärdad.';
    if (decisions.some((d) => d?.covers === 'whole'))
      return 'Löftet gäller pengar, och riksdagens beslut om budgeten visar att de går till det som lovades.';
  }
  const laws = docs.filter((e) => e.kind === 'sfs');
  if (laws.length > 0 && laws.every(isForordning))
    return 'Regeringen kan själv besluta om det som lovades, och förordningen är utfärdad.';
  // On an ended term a law counts without an in-force date (hemsida-29jr, `in_force_unset`).
  if (laws.length > 0 && laws.every((e) => e.kind === 'sfs' && e.in_force_unset))
    return 'Lagen är utfärdad. Mandatperioden är slut, så lagen räknas även om regeringen inte har bestämt när den ska träda i kraft.';
  if (laws.some((e) => e.kind === 'sfs' && e.in_force_unset))
    return 'Lagarna är utfärdade. Det räcker även om de träder i kraft senare. Mandatperioden är slut, så en lag räknas även om regeringen inte har bestämt när den ska träda i kraft.';
  if (laws.length > 0) return 'Lagen är utfärdad. Det räcker även om den träder i kraft senare.';
  if (promise.type === 'budget') {
    if (opposition)
      return docs.some((e) => e.kind === 'mot' && e.relevance === 'full')
        ? 'Partiet var i opposition och föreslog själv det utlovade i sin budgetmotion. Det betyder inte att riksdagen beslutade om det.'
        : undefined;
    return promise.evidence.some(
      (e) => e.kind === 'budget' && e.tier === 'outcome' && e.relevance === 'full',
    )
      ? 'Löftet gäller pengar, och statsbudgetens utfall visar att det utlovade har genomförts.'
      : undefined;
  }
  if (
    promise.type === 'other_action' &&
    docs.some((e) => (e.kind === 'bet' || e.kind === 'skr') && e.relevance === 'full')
  )
    return 'Löftet gäller en åtgärd som inte kräver en ny lag, och det finns ett dokument som är själva åtgärden.';
  return undefined;
}

const LONG_REASONING = 280;
const PARAGRAPH = 450;
const ABBREVIATION =
  /(?:^|[\s(])(?:Prop|Bet|Mot|Dir|Skr|bl\.a|t\.ex|dvs|d\.v\.s|m\.m|m\.fl|s\.k|t\.o\.m|fr\.o\.m|resp|ca|jfr|enl)\.$/;

/**
 * Splits long reasoning into a lead sentence and detail paragraphs of a few sentences each. The
 * text itself is unchanged. Short or single-sentence reasoning is all lead.
 */
export function splitReasoning(reasoning: string): { lead: string; details: string[] } {
  const text = reasoning.trim();
  if (text.length <= LONG_REASONING) return { lead: text, details: [] };
  const sentences: string[] = [];
  for (const part of text.split(/(?<=[.!?])\s+(?=[A-ZÅÄÖ”"])/)) {
    const last = sentences.at(-1);
    if (last !== undefined && ABBREVIATION.test(last))
      sentences[sentences.length - 1] = `${last} ${part}`;
    else sentences.push(part);
  }
  const [lead = text, ...rest] = sentences;
  const details: string[] = [];
  for (const sentence of rest) {
    const last = details.at(-1);
    if (last !== undefined && last.length + sentence.length < PARAGRAPH)
      details[details.length - 1] = `${last} ${sentence}`;
    else details.push(sentence);
  }
  return { lead, details };
}

/** The submission form, prefilled for "Föreslå en källa" (new evidence on this promise). */
export function suggestSourceUrl(promise: Pick<PromiseRecord, 'id' | 'title'>): string {
  return submissionUrl({
    submission_type: SUBMISSION_TYPE_OPTIONS.evidence,
    promise: promise.id,
    title: `Inskick: belägg för ${promise.title}`,
  });
}

/** The submission form, prefilled for "Föreslå ett löfte". */
export function suggestPromiseUrl(): string {
  return submissionUrl({ submission_type: SUBMISSION_TYPE_OPTIONS.promise });
}

/** GitHub history of the promise file: every assessment change is a commit there. */
export function historyUrl(term: string | undefined, id: string): string | undefined {
  return term ? `${REPO_URL}/commits/main/src/data/${term}/promises/${id}.json` : undefined;
}

interface Linkable {
  id: string;
  title: string;
  parties: readonly string[];
  evidence: readonly Evidence[];
}

/**
 * Promises of other parties that the agreement links to the same agreement point as this promise
 * (e.g. two parties' manifesto promises that both fed into one Tidöavtalet point). `reverse` maps
 * an agreement point id to the promises linking to it (see buildReverseIndex). Only promises with
 * at least one party this promise lacks count. Empty means the page omits the block.
 */
export function relatedFromOtherParties<T extends Linkable>(
  promise: T,
  reverse: ReadonlyMap<string, readonly T[]>,
): T[] {
  const found = new Map<string, T>();
  for (const e of promise.evidence) {
    if (e.kind !== 'agreement') continue;
    for (const point of e.promises) {
      for (const p of reverse.get(point) ?? []) found.set(p.id, p);
    }
  }
  found.delete(promise.id);
  return [...found.values()]
    .filter((p) => p.parties.some((party) => !promise.parties.includes(party)))
    .sort((a, b) => a.title.localeCompare(b.title, 'sv'));
}

export const VOTE_LABELS: Record<VoteValue, string> = {
  yes: 'Ja',
  no: 'Nej',
  abstain: 'Avstår',
  absent: 'Frånvarande',
};

/** Text symbol per vote so colour is never the only signal. */
export const VOTE_SYMBOLS: Record<VoteValue, string> = {
  yes: '✓',
  no: '✗',
  abstain: '–',
  absent: '○',
};

/** Swedish count line over the recorded votes, e.g. "Ja: 4 partier, Nej: 3 partier"; empty when none. */
export function voteSummary(votes: Partial<Record<(typeof PARTIES)[number], VoteValue>>): string {
  const rows = voteRows(votes);
  return (['yes', 'no', 'abstain', 'absent'] as const)
    .map((v) => ({ v, n: rows.filter((r) => r.vote === v).length }))
    .filter(({ n }) => n > 0)
    .map(({ v, n }) => `${VOTE_LABELS[v]}: ${n} ${n === 1 ? 'parti' : 'partier'}`)
    .join(', ');
}

/**
 * Vote rows in fixed party order; parties without a recorded vote are left out. `role` is the
 * party's role in the term record (not the promise's own `roles`, which only cover its parties);
 * undefined while the term's roles are pending.
 */
export function voteRows(
  votes: Partial<Record<(typeof PARTIES)[number], VoteValue>>,
  term?: Pick<Term, 'roles'>,
): {
  party: (typeof PARTIES)[number];
  vote: VoteValue;
  label: string;
  role: (typeof ROLES)[number] | undefined;
}[] {
  return PARTIES.flatMap((party) => {
    const vote = votes[party];
    return vote
      ? [{ party, vote, label: VOTE_LABELS[vote], role: term ? partyRole(term, party) : undefined }]
      : [];
  });
}
