/**
 * Term-end sweep (hemsida-0tp): what happens to the promises of a finished term that were never
 * given a decisive verdict. Decisions by Andreas, 2026-11-25 (docs/data-model.md, "expired"):
 * - every `unassessed` promise becomes `expired` ("Löpt ut"), existing reasoning kept;
 * - an `in_progress` promise is split by evidence: one that already qualifies for
 *   partially_fulfilled / fulfilled under the normal rules is only FLAGGED (the rule check is a
 *   separate run, never this tool); one whose only Riksdag evidence is inquiry documents
 *   (dir/sou/ds, no law) becomes `expired`; the rest is left alone and listed for a decision;
 * - term-end finalisation (hemsida-7lus, decision by Andreas 2026-12-26): on an ended term nothing
 *   is pending, so a legislative or other_action `in_progress` promise that nothing delivered in the
 *   term also becomes `expired` (`expire_not_delivered`): a betänkande without a linked bill (rejected
 *   motions, a tillkännagivande) no longer blocks it, nor does a linked bill decided in the term
 *   without a law that delivers the promise. It stays `in_progress` when a linked bill was decided
 *   after the term or is vilande (its laws are decided by the next Riksdag), or when the proposition
 *   status cannot be told (a bill with no law that no betänkande of the evidence is recorded to have
 *   decided); a promise that a bill with no law delivered (judged `full`) and an other_action promise
 *   whose linked bill enacted laws are kept as retype candidates;
 * - nothing else changes. `unfulfilled` is never set here.
 *
 * Pure logic. The CLI (tools/term-end-sweep.ts) loads the files and writes the report.
 */

import { countsUndated, decidedAfterTerm } from './apply-links.ts';
import {
  EXPIRED_FALLBACK,
  isAnnualBudgetBillDesignation,
  isRiksdagEvidence,
  promiseSchema,
} from './schema.ts';
import type { PromiseRecord } from './schema.ts';
import type { LawCheck } from './term-end-law-check.ts';
import { lawCheckLines } from './term-end-law-check.ts';
import { absenceSentences } from './write-reasoning.ts';

export { EXPIRED_FALLBACK };

export type SweepAction =
  | 'expire' // unassessed -> expired
  | 'expire_inquiry_only' // in_progress with only dir/sou/ds -> expired
  | 'expire_not_delivered' // in_progress, term ended, nothing pending and nothing delivered
  | 'rule_check' // in_progress that already qualifies for partially_fulfilled / fulfilled
  | 'keep_needs_decision'; // in_progress, none of the above

/** The actions that write `expired`. */
export function isExpiring(action: SweepAction): boolean {
  return (
    action === 'expire' || action === 'expire_inquiry_only' || action === 'expire_not_delivered'
  );
}

/**
 * What became of a linked proposition, from the SFS register (`propStatusFrom`):
 * - `enacted`: at least one of its laws was decided within the term and has an in-force date, or
 *   was issued within the term without one (`countsUndated`);
 * - `late`: it has laws, but none of those (decided after the term, adopted as vilande, cancelled,
 *   or no in-force date and no issue date in the term);
 * - `no_law`: no law in the register cites it (a bill that changes no law, or one never decided).
 */
export type PropStatus = 'enacted' | 'late' | 'no_law';

/** What a betänkande's own XML records (`tools/lib/decided-by.ts`). */
export interface BetDecision {
  /** Propositions it handles (`behandlar`). */
  props: readonly string[];
  /** The chamber's decision is recorded (`rdbeslut`). */
  decided: boolean;
  /** A committee point adopts a bill only as vilande, or declares one vilande. */
  vilande: boolean;
}

/** Store data the finalisation step needs; without it, no `expire_not_delivered` is proposed. */
export interface SweepContext {
  propStatus: (dokId: string) => PropStatus;
  /** A betänkande's decision from its cached XML; undefined when the XML is not there. */
  betDecision: (dokId: string) => BetDecision | undefined;
  /** Designations of propositions the government withdrew (`tools/withdrawn-props.json`). */
  withdrawn?: ReadonlySet<string>;
}

/**
 * `PropStatus` of every proposition in an SFS store (`byProp` with the prop corrections applied).
 * A law with no in-force date that the term decided and issued counts as enacted, as in apply-links
 * on an ended term (`countsUndated`, hemsida-29jr); it needs its issue date (`issued`) and `ended`.
 */
export function propStatusFrom(
  sfs: {
    laws: Readonly<
      Record<
        string,
        {
          ikraft?: string | null;
          rskr?: string[];
          bets?: string[];
          omfattning?: string | null;
          issued?: string;
          start_set_by?: string[];
        }
      >
    >;
    byProp: Readonly<Record<string, readonly string[]>>;
  },
  term: string,
  /** Whether the term has ended (`termHasEnded`); an undated law counts only then, as in apply-links. */
  ended: boolean,
): (dokId: string) => PropStatus {
  const t = term as PromiseRecord['term'];
  return (dokId) => {
    const laws = (sfs.byProp[dokId] ?? []).map((k) => sfs.laws[k]).filter((l) => l !== undefined);
    if (laws.length === 0) return 'no_law';
    return laws.some((l) => (l.ikraft && !decidedAfterTerm(l, t)) || (ended && countsUndated(l, t)))
      ? 'enacted'
      : 'late';
  };
}

/** Riksmöte start year of a designation such as `Bet. 2021/22:MJU16` or `Prop. 2021/22:58`. */
const rmYear = (designation: string) => Number(/(\d{4})\/\d{2}:/.exec(designation)?.[1] ?? NaN);

export interface SweepItem {
  id: string;
  type: string;
  parties: string[];
  currentVerdict: string;
  evidenceKinds: string[];
  proposedVerdict: string;
  action: SweepAction;
  /** Evidence signature, e.g. "prop", "bet+prop", "statistic"; groups the keep / rule-check lists. */
  group: string;
  why: string;
  /** The reasoning would read as failure-implying next to "Löpt ut" (see failureImplying). */
  failureImplying: boolean;
  /** Carries a bet/other Riksdag entry judged `contradicts` (works against the promise). */
  contradicts: boolean;
}

/** Wording that says or hints the promise failed or that nothing happened. */
const FAILURE_WORDING =
  /(?<!\p{L})(?:misslyck\p{L}*|svek\p{L}*|övergiv\p{L}*|uteblev\p{L}*|brutit|bruten|lyckades\s+inte|ej\s+uppfyllt|inte\s+uppfyllt|inget\s+har\s+hänt|ingen\s+åtgärd|inga\s+åtgärder|inte\s+genomf\p{L}+|genomfördes\s+inte|har\s+inte\s+(?:införts|beslutats|genomförts|infört|beslutat|genomfört|tagits|tagit|vidtagits)|har\s+ingenting\s+hänt|inga\s+belägg|inga\s+dokument|inget\s+dokument)(?!\p{L})/iu;

/** True when the reasoning contains an absence claim or failure wording. */
export function failureImplying(reasoning: string): boolean {
  return FAILURE_WORDING.test(reasoning) || absenceSentences(reasoning).length > 0;
}

/** Riksdag evidence that counts toward a verdict (a `contradicts` entry never does). */
function countingRiksdag(p: PromiseRecord) {
  return p.evidence.filter(isRiksdagEvidence).filter((e) => e.relevance !== 'contradicts');
}

/** True when the promise would pass the normal evidence rules with the given verdict value. */
export function qualifiesFor(
  p: PromiseRecord,
  value: 'partially_fulfilled' | 'fulfilled',
): boolean {
  const candidate = {
    ...p,
    verdict: { ...p.verdict, value, reasoning: 'x', assessedBy: 'ai', history: [] },
  };
  return promiseSchema.safeParse(candidate).success;
}

/** Evidence signature without agreement entries (they never count toward a verdict). */
function signature(p: PromiseRecord): string {
  const kinds = [...new Set(p.evidence.map((e) => e.kind))].filter((k) => k !== 'agreement');
  return kinds.length === 0 ? '(none)' : kinds.sort().join('+');
}

/** Coarse group by the furthest stage of the evidence, for the grouped lists. */
export function stageGroup(p: PromiseRecord): string {
  const kinds = new Set(countingRiksdag(p).map((e) => e.kind));
  const other = new Set(p.evidence.map((e) => e.kind));
  if (kinds.has('sfs')) return 'law (sfs)';
  if (p.type === 'inquiry' && kinds.has('dir')) return 'inquiry directive (dir)';
  if (other.has('statistic')) return 'statistic-backed';
  if (other.has('budget')) return 'budget-backed';
  if (kinds.has('bet')) return kinds.has('prop') ? 'bet + prop, no law' : 'bet, no law';
  if (kinds.has('prop')) return 'prop, no law';
  if (kinds.has('mot')) return 'own motion (mot)';
  if (kinds.has('dir')) return 'directive (dir)';
  return 'other';
}

/** What the sweep would do with one promise; null when it is left untouched. */
export function classify(p: PromiseRecord, ctx?: SweepContext): SweepItem | null {
  const base = {
    id: p.id,
    type: p.type,
    parties: p.parties,
    currentVerdict: p.verdict.value,
    evidenceKinds: [...new Set(p.evidence.map((e) => e.kind))].sort(),
    failureImplying: failureImplying(p.verdict.reasoning),
    contradicts: p.evidence.some((e) => isRiksdagEvidence(e) && e.relevance === 'contradicts'),
  };
  if (p.verdict.value === 'unassessed') {
    return {
      ...base,
      proposedVerdict: 'expired',
      action: 'expire',
      group: signature(p),
      why: 'Unassessed at term end: the term ended without a verdict.',
    };
  }
  if (p.verdict.value !== 'in_progress') return null;

  const kinds = [...new Set(countingRiksdag(p).map((e) => e.kind))];
  // Either verdict qualifying is enough: some promises pass fulfilled but not partially_fulfilled.
  const partial = qualifiesFor(p, 'partially_fulfilled');
  const full = qualifiesFor(p, 'fulfilled');
  if (partial || full) {
    const which =
      partial && full
        ? 'fulfilled or partially_fulfilled'
        : full
          ? 'fulfilled'
          : 'partially_fulfilled';
    return {
      ...base,
      proposedVerdict: which,
      action: 'rule_check',
      group: stageGroup(p),
      why: `Evidence already qualifies for ${which} under the existing rules (${signature(p)}); flagged for the rule check, not changed here.`,
    };
  }
  const onlyInquiry =
    kinds.length > 0 &&
    kinds.every((k) => k === 'dir' || k === 'sou' || k === 'ds') &&
    // statistic or budget evidence is a separate path; leave those for a decision
    p.evidence.every((e) => isRiksdagEvidence(e) || e.kind === 'agreement');
  if (onlyInquiry) {
    return {
      ...base,
      proposedVerdict: 'expired',
      action: 'expire_inquiry_only',
      group: signature(p),
      why: `Only inquiry documents (${kinds.join('+')}), no law: the term ended with the work at the planning stage.`,
    };
  }
  const finalised = ctx ? notDelivered(p, ctx) : null;
  if (finalised?.expire) {
    return {
      ...base,
      proposedVerdict: 'expired',
      action: 'expire_not_delivered',
      group: signature(p),
      why: finalised.why,
    };
  }
  return {
    ...base,
    proposedVerdict: 'in_progress (unchanged)',
    action: 'keep_needs_decision',
    group: finalised?.group ?? stageGroup(p),
    why:
      finalised?.why ??
      `In progress on ${signature(p)} without a law or inquiry-only evidence; needs a decision.`,
  };
}

/**
 * Term-end finalisation for a legislative or other_action `in_progress` promise that does not
 * qualify for a law-backed verdict: expire it unless a linked bill is still open at term end or was
 * delivered without a law. Null when the promise is outside this step (other types, statistic or
 * budget evidence).
 */
function notDelivered(
  p: PromiseRecord,
  ctx: SweepContext,
): { expire: boolean; why: string; group?: string } | null {
  if (p.type !== 'legislative' && p.type !== 'other_action') return null;
  if (!p.evidence.every((e) => isRiksdagEvidence(e) || e.kind === 'agreement')) return null;
  const end = Number(p.term.split('-')[1]);
  const riksdag = countingRiksdag(p);
  // A budget-bill chapter is never a bill that is still waiting (it is decided every year).
  const bills = riksdag.filter(
    (e) => e.kind === 'prop' && !isAnnualBudgetBillDesignation(e.designation),
  );
  // A withdrawn bill is never decided, so it is neither pending nor delivered (hemsida-bffo).
  const withdrawn = bills.filter((e) => ctx.withdrawn?.has(e.designation));
  const props = bills.filter((e) => !withdrawn.includes(e));
  const withdrawnNote =
    withdrawn.length > 0
      ? ` Withdrawn and not counted: ${withdrawn.map((e) => e.designation).join('; ')}.`
      : '';
  // Every betänkande on the promise, whatever its label: which bills it decided, and how.
  const bets = p.evidence
    .filter(isRiksdagEvidence)
    .filter((e) => e.kind === 'bet')
    .map((e) => ({ e, d: ctx.betDecision(e.dok_id) }));
  const handling = (propId: string) => bets.filter((b) => b.d?.props.includes(propId));
  // A bill with no law is decided in the term when a betänkande of the term that handles it has a
  // recorded, final decision (not vilande); otherwise its decision cannot be told and it stays open.
  const lawlessDecided = (propId: string) =>
    handling(propId).some((b) => b.d!.decided && rmYear(b.e.designation) < end);
  const status = props.map((e) => {
    if (handling(e.dok_id).some((b) => b.d!.vilande)) return 'open';
    const s = ctx.propStatus(e.dok_id);
    if (s === 'no_law') return lawlessDecided(e.dok_id) ? 'decided' : 'open';
    return s === 'late' ? 'open' : 'enacted';
  });
  const open = props.filter((_, i) => status[i] === 'open');
  const vilandeBets = bets.filter((b) => b.d?.vilande).map((b) => b.e);
  if (open.length > 0 || vilandeBets.length > 0) {
    const what = [...open, ...vilandeBets].map((e) => e.designation).join('; ');
    return {
      expire: false,
      group: 'bill decided after the term, vilande or undetermined',
      why: `${what}: a linked bill has no law decided in the term (decided after it, vilande, no in-force date, or no recorded deciding betänkande of the term), or a betänkande adopts a bill as vilande; stays in_progress.`,
    };
  }
  // Delivered by a bill that changes no law: the linked bill, or a betänkande that decided one, is
  // judged to deliver all of the promise. Only a law is judged for a legislative verdict, so this is
  // a retype or rule-check candidate, not an expiry.
  const lawlessDelivering = [
    ...props.filter((e, i) => status[i] === 'decided' && e.relevance === 'full'),
    ...bets
      .filter(
        (b) =>
          b.e.relevance === 'full' &&
          b.d?.decided &&
          rmYear(b.e.designation) < end &&
          b.d.props.some((id) => ctx.propStatus(id) === 'no_law'),
      )
      .map((b) => b.e),
  ];
  if (lawlessDelivering.length > 0) {
    return {
      expire: false,
      group: 'delivered by a bill that changes no law (retype or rule-check candidate)',
      why: `${lawlessDelivering.map((e) => e.designation).join('; ')} judged full: a bill that changes no law was decided in the term and may have delivered the promise; retype or decide before expiring.`,
    };
  }
  const enacted = props.filter((_, i) => status[i] === 'enacted');
  if (p.type === 'other_action' && enacted.length > 0) {
    return {
      expire: false,
      group: 'other_action with an enacted bill (retype candidate)',
      why: `other_action promise whose linked bill ${enacted.map((e) => e.designation).join('; ')} enacted laws: may have been delivered by law; retype to legislative and run the SFS step before deciding.`,
    };
  }
  if (props.length === 0 && withdrawn.length > 0) {
    return {
      expire: true,
      why: `No bill left: the in_progress rested on ${signature(p)}.${withdrawnNote}`,
    };
  }
  if (props.length === 0) {
    return {
      expire: true,
      why: `No linked bill: the in_progress rested on ${signature(p)}; a betänkande without a bill (rejected motions, a tillkännagivande) does not deliver the promise, so the term ended at the planning stage.`,
    };
  }
  return {
    expire: true,
    why: `Linked bill ${props.map((e) => e.designation).join('; ')} decided in the term, with no law that delivers the promise; nothing is pending after the term.${withdrawnNote}`,
  };
}

export interface SweepReport {
  term: string;
  generatedAt: string;
  date: string;
  total: number;
  counts: {
    expire: number;
    expireInquiryOnly: number;
    expireNotDelivered: number;
    ruleCheck: number;
    keepNeedsDecision: number;
    unfulfilledCandidates: number;
    failureImplying: number;
  };
  byTypeAndParty: Record<string, Record<string, number>>;
  keepGroups: Record<string, number>;
  ruleCheckGroups: Record<string, number>;
  items: SweepItem[];
  /** Specific act due within the term and evidently not carried out; empty until one is identified. */
  unfulfilledCandidates: { id: string; act: string; why: string }[];
  /** Outside-law check of the legislative promises to be expired (set by the CLI). */
  lawCheck?: LawCheck;
  /** False when the term had not ended on `date` (set by the CLI; `--apply` then refuses). */
  termEnded?: boolean;
}

const bump = (m: Record<string, number>, k: string) => (m[k] = (m[k] ?? 0) + 1);

/** The promises a sweep run is limited to; without a prefix, all of them. */
export function withIdPrefix<T extends { id: string }>(
  items: readonly T[],
  prefix: string | undefined,
): T[] {
  return items.filter((p) => p.id.startsWith(prefix ?? ''));
}

export function buildReport(
  term: string,
  promises: readonly PromiseRecord[],
  date: string,
  generatedAt = new Date().toISOString(),
  ctx?: SweepContext,
): SweepReport {
  const items = promises
    .map((p) => classify(p, ctx))
    .filter((x): x is SweepItem => x !== null)
    .sort((a, b) => a.id.localeCompare(b.id));
  const byTypeAndParty: Record<string, Record<string, number>> = {};
  const keepGroups: Record<string, number> = {};
  const ruleCheckGroups: Record<string, number> = {};
  for (const i of items) {
    if (isExpiring(i.action)) {
      const row = (byTypeAndParty[i.type] ??= {});
      for (const party of i.parties) bump(row, party);
    }
    if (i.action === 'keep_needs_decision') bump(keepGroups, i.group);
    if (i.action === 'rule_check') bump(ruleCheckGroups, i.group);
  }
  const n = (a: SweepAction) => items.filter((i) => i.action === a).length;
  return {
    term,
    generatedAt,
    date,
    total: promises.length,
    counts: {
      expire: n('expire'),
      expireInquiryOnly: n('expire_inquiry_only'),
      expireNotDelivered: n('expire_not_delivered'),
      ruleCheck: n('rule_check'),
      keepNeedsDecision: n('keep_needs_decision'),
      unfulfilledCandidates: 0,
      failureImplying: items.filter((i) => isExpiring(i.action) && i.failureImplying).length,
    },
    byTypeAndParty,
    keepGroups,
    ruleCheckGroups,
    items,
    unfulfilledCandidates: [],
  };
}

const EXAMPLES = 10;

function table(items: SweepItem[]): string[] {
  return [
    '| id | type | party | current | evidence | proposed | why |',
    '|---|---|---|---|---|---|---|',
    ...items.map(
      (i) =>
        `| ${i.id} | ${i.type} | ${i.parties.join(',')} | ${i.currentVerdict} | ${i.evidenceKinds.join('+') || '-'} | ${i.proposedVerdict} | ${i.why} |`,
    ),
  ];
}

export function renderMarkdown(r: SweepReport): string {
  const by = (a: SweepAction) => r.items.filter((i) => i.action === a);
  const out: string[] = [
    `# Term-end sweep dry-run: ${r.term}`,
    '',
    `Generated ${r.generatedAt}; sweep date ${r.date}. Nothing was changed.`,
    '',
    ...(r.termEnded === false
      ? [
          `**The term had not ended on ${r.date}: this is a preview only, and \`--apply\` refuses.**`,
          '',
        ]
      : []),
    '## Summary',
    '',
    `- ${r.total} promises in the term`,
    `- ${r.counts.expire} unassessed -> expired`,
    `- ${r.counts.expireInquiryOnly} in_progress with only dir/sou/ds -> expired`,
    `- ${r.counts.expireNotDelivered} in_progress with nothing pending and nothing delivered in the term -> expired (term-end finalisation)`,
    `- ${r.counts.ruleCheck} in_progress that already qualify for partially_fulfilled / fulfilled (flag for the rule check, not changed)`,
    `- ${r.counts.keepNeedsDecision} in_progress kept, needs a decision`,
    `- ${r.counts.failureImplying} of the expired reasonings would read as failure-implying (flagged below)`,
    `- ${r.counts.unfulfilledCandidates} unfulfilled candidates (a specific act due in the term)`,
    '',
    '## (a) unassessed -> expired',
    '',
    'Counts of expired promises (both groups) by type and party:',
    '',
    '| type | party counts |',
    '|---|---|',
    ...Object.entries(r.byTypeAndParty).map(
      ([t, ps]) =>
        `| ${t} | ${Object.entries(ps)
          .sort()
          .map(([p, c]) => `${p} ${c}`)
          .join(', ')} |`,
    ),
    '',
    '### Failure-implying reasoning: rewrite before `--apply` (the tool refuses otherwise)',
    '',
    ...table(r.items.filter((i) => isExpiring(i.action) && i.failureImplying)),
    '',
    '### Expired group promises that carry a `contradicts` entry, unassessed ones included (check before applying)',
    '',
    ...table(r.items.filter((i) => isExpiring(i.action) && i.contradicts)),
    '',
    '## (b1) in_progress that should already be partial/fulfilled: flag for the rule check',
    '',
    ...Object.entries(r.ruleCheckGroups).map(([g, c]) => `- ${g}: ${c}`),
    '',
    ...table(by('rule_check').slice(0, EXAMPLES)),
    '',
    '## (b2) in_progress with only dir/sou/ds -> expired',
    '',
    ...table(by('expire_inquiry_only')),
    '',
    '## (b2b) in_progress, nothing pending and nothing delivered in the term -> expired',
    '',
    ...table(by('expire_not_delivered')),
    '',
    '## (b3) in_progress kept, needs a decision',
    '',
    ...Object.entries(r.keepGroups).map(([g, c]) => `- ${g}: ${c}`),
    '',
  ];
  for (const g of Object.keys(r.keepGroups)) {
    out.push(`### ${g}`, '');
    out.push(
      ...table(
        by('keep_needs_decision')
          .filter((i) => i.group === g)
          .slice(0, EXAMPLES),
      ),
      '',
    );
  }
  out.push(
    ...(r.lawCheck
      ? [
          '## Outside-law check (legislative promises to be expired)',
          '',
          ...lawCheckLines(r.lawCheck),
          '',
        ]
      : []),
    '## (c) unfulfilled candidates',
    '',
    r.unfulfilledCandidates.length === 0
      ? 'None identified. This tool never sets unfulfilled; it is reserved for a specific act due in the term.'
      : r.unfulfilledCandidates.map((c) => `- ${c.id}: ${c.act} (${c.why})`).join('\n'),
    '',
    'The full per-promise list is in the JSON report.',
    '',
  );
  return out.join('\n');
}

/**
 * Apply mode: the verdict block of one swept promise. The reasoning is the WORKING-TREE one
 * (`current`: failure-implying reasons are rewritten there before the run; an empty one gets a
 * fallback sentence). Only the history comes from `base` (the verdict as on the base ref): its
 * history plus the base verdict object itself. Returns null when the promise is not swept to
 * `expired`; throws when the reasoning that would be written is still failure-implying and
 * `allowFailureWording` is not set.
 */
export function applyVerdict(
  base: PromiseRecord['verdict'],
  current: PromiseRecord['verdict'],
  item: SweepItem,
  date: string,
  allowFailureWording = false,
): PromiseRecord['verdict'] | null {
  if (!isExpiring(item.action)) return null;
  const prev: PromiseRecord['verdict']['history'][number] = {
    value: base.value,
    ...(base.assessedBy ? { assessedBy: base.assessedBy } : {}),
    reasoning: base.reasoning,
    date: base.date,
  };
  const reasoning = current.reasoning.trim() === '' ? EXPIRED_FALLBACK : current.reasoning;
  if (!allowFailureWording && failureImplying(reasoning)) {
    throw new Error(
      `${item.id}: the reasoning to be written is failure-implying; rewrite it first`,
    );
  }
  return {
    value: 'expired',
    assessedBy: 'ai',
    reasoning,
    date,
    history: [...base.history, prev],
  };
}

const VERDICT_KEY_ORDER = ['value', 'assessedBy', 'reasoning', 'date', 'history'];

/**
 * `next` with the key order of `existing` (the raw JSON verdict): existing keys keep their place,
 * a new key goes after the nearest preceding key of the canonical order.
 */
export function inKeyOrder(
  existing: Record<string, unknown>,
  next: Record<string, unknown>,
): Record<string, unknown> {
  const order = Object.keys(existing).filter((k) => k in next);
  for (const k of VERDICT_KEY_ORDER) {
    if (!(k in next) || order.includes(k)) continue;
    const before = VERDICT_KEY_ORDER.slice(0, VERDICT_KEY_ORDER.indexOf(k)).filter((x) =>
      order.includes(x),
    );
    const at = before.length === 0 ? 0 : order.indexOf(before[before.length - 1]!) + 1;
    order.splice(at, 0, k);
  }
  return Object.fromEntries(order.map((k) => [k, next[k]]));
}

/**
 * The verdict as on the base ref. `baseText` is the file content on the base, or null when the file
 * does not exist there (a promise added after the base); only then the working-tree verdict is
 * used, with a warning.
 */
export function resolveBaseVerdict(
  baseText: string | null,
  current: PromiseRecord['verdict'],
  warn: (msg: string) => void,
  label = '',
): PromiseRecord['verdict'] {
  if (baseText === null) {
    warn(`${label}: not on the base ref, using the working-tree verdict`);
    return current;
  }
  return promiseSchema.parse(JSON.parse(baseText)).verdict;
}
