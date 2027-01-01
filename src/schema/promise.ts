/**
 * Shared promise schema (data model v2, see docs/data-model.md).
 *
 * Imported by the Astro content collection (src/content.config.ts) and by the
 * tooling in tools/ (via tools/lib/schema.ts). Keep it free of Astro and
 * browser imports so plain Node can load it.
 */
import { z } from 'zod';
import { analysisIssues, analysisSchema } from './analysis.ts';
import { AREAS } from './areas.ts';
import { isCurrent } from './basis.ts';
import { progressIssues, progressSchema } from './progress.ts';

/**
 * An absolute http(s) URL. Data URLs are rendered as hrefs on the site, so other schemes
 * (`javascript:`, `data:`, `file:`) are rejected rather than trusted.
 */
export const httpUrl = z.url({ protocol: /^https?$/ });

export const PARTIES = ['S', 'M', 'SD', 'C', 'V', 'KD', 'L', 'MP'] as const;
export const partySchema = z.enum(PARTIES);

export const ROLES = ['government', 'support', 'opposition'] as const;

export const PROMISE_TYPES = [
  'legislative',
  'inquiry',
  'budget',
  'outcome',
  'other_action',
  'vague',
] as const;

export const VERDICTS = [
  'unassessed',
  'no_evidence',
  'in_progress',
  'fulfilled',
  'partially_fulfilled',
  'unfulfilled',
  'abandoned',
  'broken',
  'not_assessable',
  'expired',
] as const;

/** Swedish display labels for verdict values. */
export const VERDICT_LABELS: Record<(typeof VERDICTS)[number], string> = {
  unassessed: 'Väntar',
  no_evidence: 'Inga framsteg',
  in_progress: 'Pågår',
  fulfilled: 'Uppfyllt',
  partially_fulfilled: 'Delvis uppfyllt',
  unfulfilled: 'Ej uppfyllt',
  abandoned: 'Övergivet',
  broken: 'Brutet',
  not_assessable: 'Ej bedömbart',
  expired: 'Löpt ut',
};

/**
 * The label for a verdict shown in a given term: `unassessed` reads "Väntar" while the term runs
 * and "Inte bedömt" once it has ended.
 */
export function verdictLabel(value: (typeof VERDICTS)[number], ended = false): string {
  return ended && value === 'unassessed' ? 'Inte bedömt' : VERDICT_LABELS[value];
}

/**
 * Evidence kinds in pipeline order (dir -> sou/ds -> prop -> bet -> sfs); mot sits outside it. `skr`
 * is a regeringens skrivelse (the Riksdag files it under prop, but it proposes nothing); it only
 * qualifies `fulfilled` on an `other_action` promise (see checkVerdictEvidence).
 */
export const EVIDENCE_KINDS = [
  'dir',
  'sou',
  'ds',
  'prop',
  'bet',
  'sfs',
  'mot',
  'skr',
  'vote',
] as const;

/** How a party voted on a betänkande or in a chamber vote. */
export const VOTE_VALUES = ['yes', 'no', 'abstain', 'absent'] as const;
export type VoteValue = (typeof VOTE_VALUES)[number];

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');
const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'expected a lowercase slug');

export const verdictValueSchema = z.enum(VERDICTS);

/**
 * How a government agreement (e.g. Tidöavtalet) treated a promise made elsewhere (e.g. a party
 * manifesto). Describes the agreement text only; it is never a verdict.
 */
export const AGREEMENT_OUTCOMES = [
  'included',
  'weakened',
  'strengthened',
  'contradicted',
  'not_addressed',
] as const;

/**
 * Swedish outcome phrases, completed with the agreement's name by agreementOutcomeLabel
 * ("Med i Tidöavtalet", "Motsägs av Tidöavtalet"). The preposition differs per outcome.
 */
export const AGREEMENT_OUTCOME_PHRASES: Record<AgreementOutcome, string> = {
  included: 'Med i',
  weakened: 'Urvattnat i',
  strengthened: 'Skärpt i',
  contradicted: 'Motsägs av',
  not_addressed: 'Saknas i',
};

/** The name used for an agreement in badges and headers: shortTitle, falling back to title. */
export function agreementName(source: { shortTitle?: string; title: string }): string {
  return source.shortTitle ?? source.title;
}

/** Badge label for an outcome in a given agreement, e.g. "Saknas i Tidöavtalet". */
export function agreementOutcomeLabel(
  outcome: AgreementOutcome,
  source: { shortTitle?: string; title: string },
): string {
  return `${AGREEMENT_OUTCOME_PHRASES[outcome]} ${agreementName(source)}`;
}

const agreementEvidenceSchema = z
  .object({
    kind: z.literal('agreement'),
    /** Id of the agreement's source file (kind government_agreement). */
    source: slug,
    date: isoDate,
    /** Ids of the agreement's promises that correspond to this one. */
    promises: z.array(slug).default([]),
    outcome: z.enum(AGREEMENT_OUTCOMES),
    note: z.string().nullable().default(null),
  })
  .strict()
  .superRefine((e, ctx) => {
    if (e.outcome === 'not_addressed' && e.promises.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['promises'],
        message: 'promises must be empty when the outcome is not_addressed',
      });
    }
    if (e.outcome !== 'not_addressed' && e.promises.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['promises'],
        message: 'promises must list at least one promise unless the outcome is not_addressed',
      });
    }
  });

/**
 * A prose budget intention found in a bet/prop text (e.g. "För 2026 avsätts 1 000 000 000 kronor
 * för ..."). Third evidence tier next to the binding anslag ceiling (budget evidence) and the
 * actual outcome (ESV utfall): it states what someone said they would spend, binds nothing and
 * never qualifies a verdict.
 */
export const evidenceFigureSchema = z
  .object({
    year: z.number().int().min(2006),
    /** Amount in mn kr, nominal, like budget evidence. */
    amount: z.number(),
    /** What the money is for, in the document's own Swedish wording. */
    scope: z.string().min(1),
    tier: z.literal('intention'),
    speaker: z
      .object({
        role: z.enum(['government', 'committee', 'reservation', 'statement']),
        party: partySchema.optional(),
      })
      .strict(),
    quote: z.string().min(1),
  })
  .strict();

/**
 * A Riksdag budget decision that demonstrably delivers a `budget` promise, or part of it
 * (docs/data-model.md, "Budget decisions"). Set by hand on the `bet` entry after reading the
 * betänkande.
 */
export const budgetDecisionSchema = z
  .object({
    /** Verbatim words of the promise (title, description or source quote) the money is for. */
    promise_quote: z.string().min(1),
    /** Verbatim words of the betänkande that state the money and what it is for. */
    decision_quote: z.string().regex(/\d/, 'the decision quote must state an amount or a year'),
    /**
     * `whole`: the decision delivers every commitment in the promise. `money`: it delivers the
     * money part and the laws in `rest` deliver the others. `part`: something is not shown.
     */
    covers: z.enum(['whole', 'money', 'part']),
    rest: z
      .array(z.string().regex(/^SFS \d{4}:\d+$/))
      .min(1)
      .optional(),
  })
  .strict();

const riksdagEvidenceSchema = z
  .object({
    kind: z.enum(EVIDENCE_KINDS),
    dok_id: z.string().min(1),
    designation: z.string().min(1),
    title: z.string().min(1),
    date: isoDate,
    url: httpUrl,
    /**
     * `contradicts` marks a document that works against the promise ("Motverkar"). It is shown in
     * the timeline but never counts toward a verdict, except where it documents `broken`
     * (see checkVerdictEvidence).
     */
    relevance: z.enum(['full', 'partial', 'contradicts']),
    note: z.string().nullable().default(null),
    votes: z.partialRecord(partySchema, z.enum(VOTE_VALUES)).optional(),
    /** Which committee point `votes` are from, so a vote can be traced and labelled. */
    vote_point: z
      .object({ punkt: z.string().min(1), rubrik: z.string(), votering_id: z.string().min(1) })
      .strict()
      .optional(),
    figures: z.array(evidenceFigureSchema).optional(),
    /** Only on `bet`: this budget decision delivers (part of) a `budget` promise. */
    budget_decision: budgetDecisionSchema.optional(),
    /**
     * Only on `sfs`: the government has not set the law's in-force date, and `date` is the day the
     * law was issued (utfärdad) instead. Counted only on an ended term (docs/data-model.md,
     * "Term-end finalisation", hemsida-29jr).
     */
    in_force_unset: z.literal(true).optional(),
  })
  // Strict like the other evidence kinds: a field of another kind (an agreement `outcome`, a budget
  // `amounts`) is rejected rather than silently dropped.
  .strict()
  .superRefine((e, ctx) => {
    if (e.vote_point !== undefined && e.votes === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['vote_point'],
        message: 'vote_point is only allowed together with votes',
      });
    }
    if (e.figures !== undefined && e.kind !== 'bet' && e.kind !== 'prop') {
      ctx.addIssue({
        code: 'custom',
        path: ['figures'],
        message: 'figures are only allowed on kind bet or prop',
      });
    }
    if (e.budget_decision !== undefined) {
      const d = e.budget_decision;
      const issue = (message: string) =>
        ctx.addIssue({ code: 'custom', path: ['budget_decision'], message });
      if (e.kind !== 'bet') issue('budget_decision is only allowed on kind bet');
      if (e.relevance === 'contradicts') {
        issue('budget_decision is not allowed on a contradicts entry');
      }
      if ((d.covers === 'money') !== (d.rest !== undefined)) {
        issue('budget_decision lists rest if and only if covers is money');
      }
    }
    if (e.in_force_unset !== undefined && e.kind !== 'sfs') {
      ctx.addIssue({
        code: 'custom',
        path: ['in_force_unset'],
        message: 'in_force_unset is only allowed on kind sfs',
      });
    }
    if (e.votes !== undefined && e.kind !== 'bet' && e.kind !== 'vote') {
      ctx.addIssue({
        code: 'custom',
        path: ['votes'],
        message: 'votes are only allowed on kind bet or vote',
      });
    }
    if (e.kind === 'sfs') {
      const m = /^sfs-(\d{4})-(\d+)$/.exec(e.dok_id);
      if (!m) {
        ctx.addIssue({
          code: 'custom',
          path: ['dok_id'],
          message: 'an sfs dok_id must look like sfs-<YYYY>-<N>, e.g. sfs-2025-625',
        });
      } else if (e.designation !== `SFS ${m[1]}:${m[2]}`) {
        ctx.addIssue({
          code: 'custom',
          path: ['designation'],
          message: `an sfs designation must be 'SFS ${m[1]}:${m[2]}' to match its dok_id`,
        });
      }
    }
  });

export const BUDGET_TIERS = ['ceiling', 'outcome'] as const;

/**
 * A budget comparison for one anslag (appropriation line): the amount before and after the
 * promise period, in mn kr nominal, as in src/data/budget. Describes the numbers only; it is never
 * a verdict. The anslag is identified by its restated code (`kod`, including the year suffix of a
 * discontinued anslag), which is only unique within one release of the ESV data, so the entry also
 * records the `release` year it was read from. `namn` is kept for readers and for the data test
 * that checks the reference still resolves.
 */
const budgetEvidenceSchema = z
  .object({
    kind: z.literal('budget'),
    anslag: z
      .object({
        kod: z.string().regex(/^(\d{7}( \d{4})?|[0-9A-Z]{6} \d{4})$/, 'expected an anslag code'),
        namn: z.string().min(1),
        /** Last year of the ESV release the code belongs to (meta.years max), e.g. 2025. */
        release: z.number().int().min(2006),
      })
      .strict(),
    /** Years compared: `from` is the baseline year, `to` the later one. */
    years: z
      .object({ from: z.number().int().min(2006), to: z.number().int().min(2006) })
      .strict()
      .refine((y) => y.from < y.to, { message: 'years.from must be before years.to' }),
    /** Amounts in mn kr, nominal (not inflation adjusted). */
    amounts: z.object({ before: z.number(), after: z.number() }).strict(),
    /**
     * Which budget tier the amounts are: `ceiling` (the voted appropriation, `budget` plus
     * `andrad`) or `outcome` (ESV `utfall`). Optional for backward compatibility; an entry without
     * a tier never qualifies a verdict. See "Budget verdict rule" in docs/data-model.md.
     */
    tier: z.enum(BUDGET_TIERS).optional(),
    /** Swedish note on the baseline when it is not the 2022 outcome (one-offs, discontinued anslag). */
    baselineNote: z.string().min(1).optional(),
    /** Date of the evidence, used to place it on the timeline (e.g. the budget proposition). */
    date: isoDate,
    relevance: z.enum(['full', 'partial']),
    note: z.string().nullable().default(null),
  })
  .strict();

const periodKey = z
  .string()
  .regex(/^\d{4}(-Q[1-4]|-(0[1-9]|1[0-2]))?$/, 'expected YYYY, YYYY-Qn or YYYY-MM');
const periodFormat = (k: string) =>
  k.length === 4 ? 'year' : k.includes('Q') ? 'quarter' : 'month';

const periodValue = z
  .object({
    /** Period key as in the series file's `values`: "2022", "2022-Q1" or "2022-03". */
    period: periodKey,
    v: z.number(),
  })
  .strict();

/** What the promise asks of the series; `none` when it states no measurable direction or level. */
export const statisticTargetSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('threshold'),
      op: z.enum(['gte', 'lte']),
      value: z.number(),
      /** Year the promise sets for the level, when it sets one. */
      byYear: z.number().int().optional(),
    })
    .strict(),
  z.object({ type: z.literal('direction'), op: z.enum(['up', 'down']) }).strict(),
  z.object({ type: z.literal('none') }).strict(),
]);

/**
 * A measured outcome from an official statistics series (src/data/<term>/statistics/<id>.json, see
 * statisticSeriesSchema). Describes numbers only; it never sets `broken` or `unfulfilled` and a series that
 * moves against the promise never qualifies a verdict. There is no tier: a statistic is by
 * definition a measured result. See "Statistic evidence" in docs/data-model.md.
 */
const statisticEvidenceSchema = z
  .object({
    kind: z.literal('statistic'),
    /** Id of a series file in the same term; a data test checks it exists. */
    series: slug,
    /** Normally the last full year before the term (2022). */
    baseline: periodValue,
    /** The latest period at the series' `fetched_at`. */
    latest: periodValue,
    target: statisticTargetSchema,
    /** `partial` when the series is a proxy or covers only part of the promise. */
    relevance: z.enum(['full', 'partial']),
    /** Swedish note on the baseline when it is not the last full year before the term. */
    baselineNote: z.string().min(1).optional(),
    /**
     * Swedish note giving the inflation-adjusted change. Required (by the data test) for a series
     * with a `priceBasis`, because the comparison itself is nominal.
     */
    inflationNote: z.string().min(1).optional(),
    /** Release date of the latest period, used to place it on the timeline. */
    date: isoDate,
    note: z.string().nullable().default(null),
  })
  .strict()
  .refine((e) => periodFormat(e.baseline.period) === periodFormat(e.latest.period), {
    path: ['latest', 'period'],
    message: 'baseline and latest must use the same period format',
  })
  .refine((e) => e.baseline.period < e.latest.period, {
    path: ['latest', 'period'],
    message: 'latest.period must be after baseline.period',
  });

export const evidenceSchema = z.discriminatedUnion('kind', [
  riksdagEvidenceSchema,
  agreementEvidenceSchema,
  budgetEvidenceSchema,
  statisticEvidenceSchema,
]);

/** The direction a statistic target asks for, or undefined when it states none. */
function targetDirection(t: StatisticEvidence['target']): 'up' | 'down' | undefined {
  if (t.type === 'direction') return t.op;
  if (t.type === 'threshold') return t.op === 'gte' ? 'up' : 'down';
  return undefined;
}

/** True when the series moved from baseline to latest in the direction the promise asks for. */
export function statisticMoved(e: StatisticEvidence): boolean {
  const dir = targetDirection(e.target);
  if (dir === undefined) return false;
  return dir === 'up' ? e.latest.v > e.baseline.v : e.latest.v < e.baseline.v;
}

/** True when the target is reached at `latest` (threshold level, or direction with a move). */
export function statisticTargetMet(e: StatisticEvidence): boolean {
  const t = e.target;
  if (t.type === 'threshold') return t.op === 'gte' ? e.latest.v >= t.value : e.latest.v <= t.value;
  if (t.type === 'direction') return statisticMoved(e);
  return false;
}

/** Who set a verdict. Absent means the origin is not recorded (older verdicts and `unassessed`). */
export const ASSESSED_BY = ['ai', 'human'] as const;

const verdictEntry = z.object({
  value: verdictValueSchema,
  /** `ai` marks a verdict set by a model; the site shows an AI tag with a warning next to it. */
  assessedBy: z.enum(ASSESSED_BY).optional(),
  reasoning: z.string().default(''),
  date: isoDate,
});

/**
 * Non-empty reasoning for every verdict value except `unassessed` and `no_evidence`. The
 * `no_evidence` exemption only has effect on `history[]` entries: a current `no_evidence` verdict
 * needs reasoning recording a dated search, which checkVerdictEvidence enforces.
 */
function requireReasoning(
  v: { value: string; reasoning: string },
  ctx: z.core.$RefinementCtx,
): void {
  if (v.value !== 'unassessed' && v.value !== 'no_evidence' && v.reasoning.trim() === '') {
    ctx.addIssue({
      code: 'custom',
      path: ['reasoning'],
      message:
        'reasoning is required unless the verdict is unassessed (a current no_evidence verdict needs a dated search note instead, checked separately)',
    });
  }
}

/**
 * The sentence the term-end sweep writes when a promise it expires has no reasoning. No model wrote
 * it, so the site shows no AI tag for it.
 */
export const EXPIRED_FALLBACK = 'Mandatperioden löpte ut utan avgörande bedömning.';

/**
 * `expired` is set only by the term-end sweep, which is a model run: it must say so with
 * `assessedBy: 'ai'`. It needs reasoning (general rule above) and no evidence.
 */
function requireAiForExpired(
  v: { value: string; assessedBy?: string | undefined },
  ctx: z.core.$RefinementCtx,
): void {
  if (v.value === 'expired' && v.assessedBy !== 'ai') {
    ctx.addIssue({
      code: 'custom',
      path: ['assessedBy'],
      message: "verdict expired is set by the term-end sweep and requires assessedBy: 'ai'",
    });
  }
}

export const verdictSchema = verdictEntry
  .extend({
    history: z
      .array(verdictEntry.superRefine(requireReasoning).superRefine(requireAiForExpired))
      .default([]),
  })
  .superRefine(requireReasoning)
  .superRefine(requireAiForExpired);

export const sourceRefSchema = z.object({
  id: slug,
  page: z.number().int().positive().optional(),
  quote: z.string().optional(),
});

const PLANNING_KINDS: readonly string[] = ['dir', 'sou', 'ds', 'prop'];
const ISO_DATE_IN_TEXT = /\d{4}-\d{2}-\d{2}/;
const MIN_SEARCH_NOTE_LENGTH = 30;

/**
 * The Riksdag committees by the abbreviation promises store in `committee`, with the full name a
 * search note may use instead. Exported for tests.
 */
export const COMMITTEE_NAMES: Readonly<Record<string, string>> = {
  AU: 'Arbetsmarknadsutskottet',
  CU: 'Civilutskottet',
  FiU: 'Finansutskottet',
  FöU: 'Försvarsutskottet',
  JuU: 'Justitieutskottet',
  KrU: 'Kulturutskottet',
  KU: 'Konstitutionsutskottet',
  MJU: 'Miljö- och jordbruksutskottet',
  NU: 'Näringsutskottet',
  SfU: 'Socialförsäkringsutskottet',
  SkU: 'Skatteutskottet',
  SoU: 'Socialutskottet',
  TU: 'Trafikutskottet',
  UbU: 'Utbildningsutskottet',
  UFöU: 'Sammansatta utrikes- och försvarsutskottet',
  UU: 'Utrikesutskottet',
};

/**
 * True when the text names the committee: its abbreviation as a whole word and in its own casing
 * (so `SoU` is not found in "SOU 2023:12", and `AU` not inside another word; a digit may follow, as
 * in "2023/24:SoU12"), or its full name in any casing and inflection ("Socialutskottets"). A
 * committee value that is not a known abbreviation is matched as a case-insensitive substring.
 */
function namesCommittee(text: string, committee: string): boolean {
  const lower = text.toLowerCase();
  const full = COMMITTEE_NAMES[committee];
  if (full === undefined) return lower.includes(committee.toLowerCase());
  const abbrev = new RegExp(`(?<!\\p{L})${committee}(?!\\p{L})`, 'u');
  // "Socialutskottet" -> "socialutskott", which also covers "socialutskottets"
  return abbrev.test(text) || lower.includes(full.toLowerCase().replace(/et$/, ''));
}

/** "SoU (Socialutskottet)" for a known abbreviation, else the value itself. */
function committeeLabel(committee: string): string {
  const full = COMMITTEE_NAMES[committee];
  return full === undefined ? committee : `${committee} (${full})`;
}

/**
 * The yearly budget bill (Prop. <rm>:1, e.g. "Prop. 2026/27:1"), as opposed to any other
 * proposition. Used to stop a budget-bill appropriation chapter from qualifying `in_progress` on
 * its own (hemsida-1ds7): most such chapters merely continue funding that was already there, not
 * new government action on the promise, and a cut can be topically relevant without being
 * progress. Exported so `tools/lib/apply-links.ts` (via `tools/lib/schema.ts`'s re-export) checks
 * an already-formatted `RiksdagEvidence.designation` the same way instead of its own copy of this
 * regex; `apply-links.ts`'s `isBudgetProp` is a separate, StoreDocument-shaped check (it also
 * catches a budget bill by title when the beteckning is missing) and is not folded in here.
 */
export function isAnnualBudgetBillDesignation(designation: string): boolean {
  return /^Prop\.\s*\d{4}\/\d{2}:1\b/.test(designation);
}

/**
 * True when the text cites the designation itself, not a longer one that starts with it
 * ("Bet. 2022/23:SoU10" does not cite "Bet. 2022/23:SoU1").
 */
function citesDesignation(text: string, designation: string): boolean {
  return text
    .split(designation)
    .slice(1)
    .some((rest) => !/^\d/.test(rest));
}

/**
 * Evidence-to-verdict constraints for the CURRENT verdict (history entries are not checked; they
 * were judged against the evidence available at the time). Only Riksdag evidence counts, and a
 * `contradicts` entry never qualifies a verdict, with three exceptions, all only for `broken`: the
 * party's own contrary motion on an opposition-only budget promise, a cited law (`sfs`) that
 * does the opposite of a promise with a government or support party, and, on a negative promise
 * (`negative: true`, a promise not to do something), a cited entry of any Riksdag kind that is the
 * act the promise ruled out (for an opposition-only negative promise only the party's own `mot`);
 * `agreement` evidence never qualifies; `budget` evidence only through the budget verdict rule;
 * `statistic` evidence only through the statistic verdict rule. An opposition-only inquiry promise
 * may also be judged on the party's own motion (`mot`), as an opposition-only budget promise is.
 * `fulfilled` through a law needs an `sfs` entry judged `full`; a `budget` promise may instead rest on
 * a `budget_decision`, alone or with the laws it names.
 * See "Verdict" in docs/data-model.md.
 */
function checkVerdictEvidence(
  p: {
    type: string;
    parties: string[];
    roles: Partial<Record<string, string>>;
    term: string;
    verdict: { value: string; reasoning: string; date: string };
    evidence: Evidence[];
    committee?: string | undefined;
    keywords: string[];
    negative?: true | undefined;
    title: string;
    description: string;
    source: { quote?: string | undefined };
  },
  ctx: z.core.$RefinementCtx,
): void {
  const { value, reasoning } = p.verdict;
  // A document that works against the promise never qualifies a verdict; the exceptions, all for
  // `broken`, are checked separately below.
  const riksdag = p.evidence.filter(isRiksdagEvidence).filter((e) => e.relevance !== 'contradicts');
  const fail = (message: string) =>
    ctx.addIssue({ code: 'custom', path: ['verdict', 'value'], message });

  // Budget verdict rule (hemsida-dl5.6): for a `budget` promise made by at least one party in
  // government or support, a budget entry with a tier plus an anchoring prop/bet can stand in for
  // the law (outcome tier) or for the planning document (any tier). Opposition-only promises are
  // never judged on ESV data: it measures the government's budget, not that party's act.
  const budgetJudgeable =
    p.type === 'budget' &&
    Object.values(p.roles).some((r) => r === 'government' || r === 'support');
  const tiered = budgetJudgeable
    ? p.evidence.filter((e): e is BudgetEvidence => e.kind === 'budget' && e.tier !== undefined)
    : [];
  const anchored = riksdag.some((e) => e.kind === 'prop' || e.kind === 'bet');
  // Statistic verdict rule (hemsida-50r.2): for a promise with a government or support party, a
  // statistic plus action evidence (prop, bet or sfs) can qualify partially_fulfilled and
  // fulfilled. A statistic shows the result, not the cause, so the action evidence is required
  // too. Opposition-only promises are never judged on statistics, and a series that moved
  // against the promise qualifies nothing.
  const statisticJudgeable = Object.values(p.roles).some(
    (r) => r === 'government' || r === 'support',
  );
  const statistics = statisticJudgeable
    ? p.evidence.filter((e): e is StatisticEvidence => e.kind === 'statistic')
    : [];
  const termEnd = Number(p.term.slice(5));
  const acted = riksdag.some((e) => e.kind === 'prop' || e.kind === 'bet' || e.kind === 'sfs');
  // Both verdicts need the series to have moved in the promised direction; fulfilled also needs
  // the target reached. A series that moved against the promise qualifies nothing.
  const statisticPartial = acted && statistics.some((e) => statisticMoved(e));
  const statisticFull =
    acted &&
    statistics.some(
      (e) =>
        e.relevance === 'full' &&
        statisticMoved(e) &&
        statisticTargetMet(e) &&
        // a level promised for a year after the term cannot be settled before that year
        !(
          e.target.type === 'threshold' &&
          e.target.byYear !== undefined &&
          e.target.byYear > termEnd
        ),
    );
  const budgetOutcome = anchored && tiered.some((e) => e.tier === 'outcome');
  // Budget decision rule (hemsida-frhr, hemsida-j7be): a budget betänkande marked as delivering the
  // promise qualifies it, alone or together with the laws that deliver the rest of it.
  const decisions = budgetJudgeable
    ? riksdag.flatMap((e) => (e.budget_decision ? [e.budget_decision] : []))
    : [];
  const laws = new Set(riksdag.filter((e) => e.kind === 'sfs').map((e) => e.designation));
  const decisionWhole = decisions.some(
    (d) =>
      d.covers === 'whole' || (d.covers === 'money' && d.rest?.every((r) => laws.has(r)) === true),
  );
  // An opposition-only budget promise is judged on the party's own act: a motion (its budget
  // alternative) that proposes the money. `fulfilled` needs a motion judged to cover all of it.
  // The same holds for an opposition-only inquiry promise (hemsida-89cr): the party cannot appoint
  // an inquiry, so its own motion asking for it is its act.
  const oppositionOnly =
    p.parties.length > 0 && p.parties.every((x) => p.roles[x] === 'opposition');
  const oppositionOnlyBudget = p.type === 'budget' && oppositionOnly;
  const oppositionOnlyInquiry = p.type === 'inquiry' && oppositionOnly;
  const ownAct =
    oppositionOnlyBudget || oppositionOnlyInquiry ? riksdag.filter((e) => e.kind === 'mot') : [];
  // A law that does the opposite of a promise is naturally tagged `contradicts`. It can document
  // `broken` only for a promise with a government or support party: government acts never break an
  // opposition party's promise (docs/data-model.md, "Documents that work against a promise").
  const hasGoverningParty = Object.values(p.roles).some(
    (r) => r === 'government' || r === 'support',
  );
  const contradicting = p.evidence
    .filter(isRiksdagEvidence)
    .filter((e) => e.relevance === 'contradicts');
  // On a negative promise (a promise NOT to do something, hemsida-pc2f) the contrary act is the
  // very act the promise ruled out, which is naturally tagged `contradicts` whatever its kind: a
  // directive, a proposition or a law. For an opposition-only negative promise only the party's own
  // motion counts, since government acts never break an opposition promise.
  // A decision (`bet`) that goes against the promise, with the promise party's own recorded vote on
  // it (yes or no, `vote_point` naming the point), is that party's own act whatever its role
  // (hemsida-fu6g): the vote, not the government's act, is what breaks the promise. Which way the
  // vote cuts is read from the document text by the judge and the review; the schema only checks
  // that the party did vote. A joint promise needs a recorded yes or no of every one of its parties:
  // one party's vote never breaks the others' promise.
  // In a chamber vote (`vote`: prime minister or no confidence) an abstention is an act too: it
  // lets a proposed prime minister through.
  const ownVote = contradicting.filter(
    (e) =>
      (e.kind === 'bet' || e.kind === 'vote') &&
      e.vote_point !== undefined &&
      p.parties.length > 0 &&
      p.parties.every((x) => {
        const v = e.votes?.[x as keyof typeof e.votes];
        return v === 'yes' || v === 'no' || (e.kind === 'vote' && v === 'abstain');
      }),
  );
  const contraryActs = [
    ...(p.negative
      ? hasGoverningParty
        ? contradicting
        : oppositionOnly
          ? contradicting.filter((e) => e.kind === 'mot')
          : []
      : hasGoverningParty
        ? contradicting.filter((e) => e.kind === 'sfs')
        : []),
    ...ownVote,
  ];

  if (
    value === 'in_progress' &&
    !riksdag.some((e) => PLANNING_KINDS.includes(e.kind)) &&
    !(anchored && tiered.length > 0) &&
    decisions.length === 0 &&
    ownAct.length === 0
  ) {
    fail(
      'verdict in_progress requires Riksdag evidence of kind dir, sou, ds or prop (agreement and budget evidence do not count; a budget promise may instead use a tiered budget entry plus a prop or bet, or, if opposition-only, a mot entry)',
    );
  }
  // A budget-bill appropriation chapter never counts toward in_progress on its own, for any
  // promise type other than `budget` (whose own rule anchors a tiered budget entry on exactly
  // this kind of proposition, see the budget verdict rule below): every utgiftsområde chapter of
  // the same year's bill shares the designation `Prop. <rm>:1` but is its own `dok_id`/evidence
  // entry, so counting entries (rather than whether a NON-budget-bill dir/sou/ds/prop exists)
  // would let two chapters of the same bill (or one chapter plus an unrelated bet/mot/sfs entry)
  // slip through (hemsida-1ds7, code-reviewer round 1). `in_progress` needs at least one
  // dir/sou/ds/prop entry that is not itself a budget-bill chapter.
  const isBudgetBillEntry = (e: RiksdagEvidence) =>
    e.kind === 'prop' && isAnnualBudgetBillDesignation(e.designation);
  if (
    value === 'in_progress' &&
    p.type !== 'budget' &&
    // Skip when there is no dir/sou/ds/prop at all: the general check above already failed and
    // reported that (a promise with zero planning evidence would otherwise get two errors for the
    // same root problem).
    riksdag.some((e) => PLANNING_KINDS.includes(e.kind)) &&
    !riksdag.some((e) => PLANNING_KINDS.includes(e.kind) && !isBudgetBillEntry(e))
  ) {
    fail(
      'verdict in_progress cannot rest on budget-bill appropriation chapters (Prop. <rm>:1) alone, however many are linked; it needs at least one dir, sou, ds or non-budget-bill prop entry, since a budget chapter usually only continues existing funding rather than showing new government action on the promise',
    );
  }
  if (value === 'fulfilled' || value === 'partially_fulfilled') {
    if (p.type === 'inquiry') {
      // An inquiry promise is met once the government has appointed the inquiry: the directive is the
      // evidence, a later SOU is only shown. No law is needed (or expected) for it. An opposition-only
      // inquiry promise may instead rest on the party's own motion asking for the inquiry.
      if (
        !riksdag.some((e) => e.kind === 'dir') &&
        !(value === 'partially_fulfilled'
          ? ownAct.length > 0
          : ownAct.some((e) => e.relevance === 'full'))
      ) {
        fail(
          `verdict ${value} on an inquiry promise requires Riksdag evidence of kind dir (the inquiry directive; agreement and budget evidence do not count), or, for an opposition-only inquiry promise, a mot entry (the party's own motion asking for the inquiry${value === 'fulfilled' ? ', with relevance full' : ''})`,
        );
      }
    } else if (p.type === 'outcome') {
      // An outcome promise is judged on a measured result: a statistic plus action evidence. A law
      // alone says nothing about the result, and a series moving against the promise qualifies nothing.
      if (!(value === 'partially_fulfilled' ? statisticPartial : statisticFull)) {
        fail(
          value === 'fulfilled'
            ? 'verdict fulfilled on an outcome promise requires a statistic entry with relevance full that moved in the promised direction and reaches its target (a threshold level by a year within the term), plus a prop, bet or sfs entry; only for a promise with a government or support party'
            : 'verdict partially_fulfilled on an outcome promise requires a statistic entry that moved in the promised direction, plus a prop, bet or sfs entry; only for a promise with a government or support party',
        );
      }
    } else if (
      // A law judged `partial` can show part of a promise is delivered, never all of it.
      !riksdag.some(
        (e) => e.kind === 'sfs' && (value === 'partially_fulfilled' || e.relevance === 'full'),
      ) &&
      !(value === 'partially_fulfilled' ? decisions.length > 0 : decisionWhole) &&
      // An other_action promise asks for an act that is not a law: a treaty accession approved by a
      // Riksdag betänkande, or a national strategy delivered as a regeringsskrivelse. When that
      // document is the act promised, a bet or skr entry judged `full` makes it fulfilled. Never
      // partially_fulfilled, and no other promise type gets this route.
      !(
        p.type === 'other_action' &&
        value === 'fulfilled' &&
        riksdag.some((e) => (e.kind === 'bet' || e.kind === 'skr') && e.relevance === 'full')
      ) &&
      !(value === 'partially_fulfilled'
        ? ownAct.length > 0
        : ownAct.some((e) => e.relevance === 'full')) &&
      !(
        budgetOutcome &&
        // fulfilled needs an outcome entry that covers the whole promise, partial needs any outcome entry
        (value === 'partially_fulfilled' ||
          tiered.some((e) => e.tier === 'outcome' && e.relevance === 'full'))
      )
    ) {
      // An issued law is enough, including one whose in-force date (the sfs date) is still ahead:
      // the government's part is done once the law is adopted. Agreement and budget evidence do not count.
      fail(
        `verdict ${value} requires Riksdag evidence of kind sfs (an issued law, in force or not yet, with relevance full for fulfilled; agreement and budget evidence do not count), or, for a budget promise by a government or support party, a bet with a budget_decision (fulfilled: covers whole, or covers money with every law in rest among the sfs evidence), or, for an other_action promise, a bet or skr entry with relevance full that is the act promised (fulfilled only), or, for a budget promise by a government or support party, an outcome-tier budget entry plus a prop or bet, or, for an opposition-only budget promise, a mot entry (the party's own motion)${value === 'fulfilled' ? ' (fulfilled: the outcome or mot entry must have relevance full)' : ''}`,
      );
    }
  }
  if (value === 'broken' && oppositionOnlyBudget) {
    // The party's own act against its own promise: its motion rejects or cuts the targeted money.
    // A vote or a cited document does not stand in for it (docs/data-model.md, "Opposition promises").
    const contrary = p.evidence
      .filter(isRiksdagEvidence)
      .filter((e) => e.kind === 'mot' && e.relevance === 'contradicts');
    if (contrary.length === 0) {
      fail(
        "verdict broken on an opposition-only budget promise requires a mot entry with relevance contradicts (the party's own motion rejecting the targeted funding)",
      );
    } else if (!contrary.some((e) => citesDesignation(reasoning, e.designation))) {
      fail(
        'verdict broken on an opposition-only budget promise requires reasoning that cites the designation of the contradicting mot entry',
      );
    }
  } else if (value === 'broken') {
    // A recorded vote alone proves nothing: nearly every decided bet has one, and `yes`/`no` answer
    // the committee's proposal, so the schema cannot tell which way a party went on the promise.
    // The reasoning has to name the document, a vote's betänkande included.
    if (![...riksdag, ...contraryActs].some((e) => citesDesignation(reasoning, e.designation))) {
      fail(
        "verdict broken requires reasoning that cites the designation of a Riksdag evidence entry: the betänkande with the contrary vote, or the document documenting the reversal (a contradicts entry counts only if it is a law (sfs) and the promise has a government or support party, a bet with a recorded yes or no of every promise party (votes and vote_point), or if the promise is negative: any kind with a government or support party, the party's own mot if opposition-only)",
      );
    }
  }
  // `no_evidence` on a promise with Riksdag documents means "documents read, none moves the promise
  // forward" (hemsida-chul): naming one of those documents is the record of what was read, so no
  // search note is needed then. Without such a citation the reasoning records a search as before.
  const citesOwnDocument = p.evidence
    .filter(isRiksdagEvidence)
    .some((e) => citesDesignation(reasoning, e.designation));
  if (value === 'no_evidence' && !citesOwnDocument) {
    const text = reasoning.toLowerCase();
    const committee = p.committee?.trim() || undefined;
    const keywords = p.keywords.map((t) => t.trim()).filter((t) => t !== '');
    const problems: string[] = [];
    if (!ISO_DATE_IN_TEXT.test(reasoning)) problems.push('the date of the search (YYYY-MM-DD)');
    if (committee !== undefined || keywords.length > 0) {
      const found =
        (committee !== undefined && namesCommittee(reasoning, committee)) ||
        keywords.some((t) => text.includes(t.toLowerCase()));
      if (!found) {
        const expected = [
          ...(committee !== undefined ? [`the committee ${committeeLabel(committee)}`] : []),
          ...(keywords.length > 0
            ? [`one of the keywords ${keywords.map((k) => JSON.stringify(k)).join(', ')}`]
            : []),
        ].join(' or ');
        problems.push(`what was searched (mention ${expected})`);
      }
    } else if (reasoning.trim().length < MIN_SEARCH_NOTE_LENGTH) {
      problems.push(`what was searched (at least ${MIN_SEARCH_NOTE_LENGTH} characters)`);
    }
    if (problems.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['verdict', 'reasoning'],
        message: `verdict no_evidence requires reasoning recording the search: ${problems.join('; ')}`,
      });
    }
  }
}

export const promiseSchema = z
  .object({
    id: slug,
    term: z.string().regex(/^\d{4}-\d{4}$/, 'expected YYYY-YYYY'),
    title: z.string().min(1),
    description: z.string().min(1),
    source: sourceRefSchema,
    parties: z.array(partySchema).min(1),
    roles: z.partialRecord(partySchema, z.enum(ROLES)),
    type: z.enum(PROMISE_TYPES),
    area: z.enum(AREAS),
    committee: z.string().optional(),
    keywords: z.array(z.string()).default([]),
    /**
     * A promise NOT to do something ("inte höja skatten", "kommer inte att driva förslag om ...").
     * Only `true` is written; leave it out for an ordinary promise. On a negative promise a
     * `contradicts` entry that is the act the promise ruled out can back `broken` (hemsida-pc2f,
     * docs/data-model.md, "Negative promises").
     */
    negative: z.literal(true).optional(),
    verdict: verdictSchema,
    evidence: z.array(evidenceSchema).default([]),
    /**
     * Klart / Återstår / Motverkar lists for the verdict box (src/schema/progress.ts). Optional and
     * never backfilled: a promise without it looks as it always has.
     */
    progress: progressSchema.optional(),
    /** The Analys page (src/schema/analysis.ts). Optional; without it there is no such page. */
    analysis: analysisSchema.optional(),
  })
  .superRefine((p, ctx) => {
    for (const party of Object.keys(p.roles)) {
      if (!p.parties.includes(party as (typeof p.parties)[number])) {
        ctx.addIssue({
          code: 'custom',
          path: ['roles', party],
          message: 'role party must be listed in parties',
        });
      }
    }
    const agreementSources = new Set<string>();
    p.evidence.forEach((e, i) => {
      if (e.kind !== 'agreement') return;
      if (agreementSources.has(e.source)) {
        ctx.addIssue({
          code: 'custom',
          path: ['evidence', i, 'source'],
          message: `more than one agreement entry for source ${e.source}`,
        });
      }
      agreementSources.add(e.source);
    });
    p.evidence.forEach((e, i) => {
      if (e.kind === 'statistic' && p.type !== 'outcome') {
        ctx.addIssue({
          code: 'custom',
          path: ['evidence', i, 'kind'],
          message: 'statistic evidence is only allowed on an outcome promise',
        });
      }
    });
    p.evidence.forEach((e, i) => {
      if (!('budget_decision' in e) || !e.budget_decision) return;
      const issue = (message: string) =>
        ctx.addIssue({ code: 'custom', path: ['evidence', i, 'budget_decision'], message });
      if (p.type !== 'budget') issue('budget_decision is only allowed on a budget promise');
      const quote = e.budget_decision.promise_quote.toLowerCase();
      const texts = [p.title, p.description, p.source.quote ?? ''];
      if (!texts.some((t) => t.toLowerCase().includes(quote))) {
        issue('promise_quote must be quoted from the title, description or source quote');
      }
    });
    checkVerdictEvidence(p, ctx);
    // The verdict- and evidence-dependent rules hold only for a field written from the promise as
    // it is now. A stale field (the verdict or evidence changed since, e.g. a review revert to
    // unassessed) is a display rule, not a data error: the site hides it until it is rewritten.
    const extra = [
      ...(p.progress && isCurrent(p, p.progress)
        ? progressIssues({ ...p, progress: p.progress })
        : []),
      ...(p.analysis && isCurrent(p, p.analysis)
        ? analysisIssues({ ...p, analysis: p.analysis })
        : []),
    ];
    for (const issue of extra) ctx.addIssue({ code: 'custom', ...issue });
  });

export const SERIES_SOURCES = [
  'scb',
  'bra',
  'migrationsverket',
  'skolverket',
  'socialstyrelsen',
  'energimyndigheten',
  'trafikanalys',
  'polisen',
  'other',
] as const;

/**
 * One official statistics series, `src/data/<term>/statistics/<id>.json`, written by an ingest
 * tool. `selection` keeps the exact query so a reader can re-run it. `values` is keyed by period
 * ("2022", "2022-Q1"). A price series sets `priceBasis` (the values are nominal or real); evidence
 * on it must then carry an `inflationNote`.
 */
export const statisticSeriesSchema = z
  .object({
    id: slug,
    source: z.enum(SERIES_SOURCES),
    table: z.string().min(1),
    selection: z.record(z.string(), z.string()),
    label: z.string().min(1),
    unit: z.string().min(1),
    frequency: z.enum(['year', 'quarter', 'month']),
    fetched_at: isoDate,
    priceBasis: z.enum(['nominal', 'real']).optional(),
    values: z.record(periodKey, z.number()),
  })
  .strict()
  .refine(
    (s) =>
      s.priceBasis !== undefined ||
      !/(?<![\p{L}\d])(kr|kronor|öre|sek)\s*(\/|per)\s*(l|liter|litre|kwh|mwh|kg|m3|m³)(?![\p{L}\d])/iu.test(
        s.unit,
      ),
    {
      path: ['priceBasis'],
      message: 'a price series (unit in kr or öre per unit) must set priceBasis',
    },
  )
  .refine((s) => Object.keys(s.values).every((k) => periodFormat(k) === s.frequency), {
    path: ['values'],
    message: 'every period key must match the series frequency (year, quarter or month)',
  })
  .refine((s) => Object.keys(s.values).length > 0, {
    path: ['values'],
    message: 'a series needs at least one value',
  });

export type StatisticSeries = z.infer<typeof statisticSeriesSchema>;

export const sourceSchema = z
  .object({
    id: slug,
    title: z.string().min(1),
    /** Short name for badges and column headers, e.g. "Tidöavtalet". Required for government agreements. */
    shortTitle: z.string().min(1).optional(),
    kind: z.enum(['government_agreement', 'manifesto', 'speech', 'debate', 'other']),
    parties: z.array(partySchema).min(1),
    date: isoDate,
    url: httpUrl,
    archive: httpUrl,
    /** Date the original `url` was found dead (404/gone); the archive copy is then preferred. */
    urlDeadAsOf: isoDate.optional(),
  })
  .superRefine((s, ctx) => {
    if (s.kind === 'government_agreement' && s.shortTitle === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['shortTitle'],
        message: 'shortTitle is required for kind government_agreement',
      });
    }
  });

/** True for evidence that is a Riksdag document (not agreement, budget or statistic evidence). */
export function isRiksdagEvidence(e: Evidence): e is RiksdagEvidence {
  return e.kind !== 'agreement' && e.kind !== 'budget' && e.kind !== 'statistic';
}

export type PromiseRecord = z.infer<typeof promiseSchema>;
export type Evidence = z.infer<typeof evidenceSchema>;
export type RiksdagEvidence = Extract<Evidence, { kind: (typeof EVIDENCE_KINDS)[number] }>;
export type EvidenceFigure = z.infer<typeof evidenceFigureSchema>;
export type BudgetEvidence = Extract<Evidence, { kind: 'budget' }>;
export type StatisticEvidence = Extract<Evidence, { kind: 'statistic' }>;
export type AgreementEvidence = Extract<Evidence, { kind: 'agreement' }>;
export type AgreementOutcome = (typeof AGREEMENT_OUTCOMES)[number];
export type Verdict = z.infer<typeof verdictSchema>;
export type Source = z.infer<typeof sourceSchema>;
