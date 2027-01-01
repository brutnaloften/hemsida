/**
 * Layer (a) of the automated data-PR review (epic hemsida-bss6, design D-1): deterministic, free
 * rule checks over one changed promise file and over the PR as a whole. A `hard` finding makes a
 * file indefensible without a model call; an `attention` finding is a suspicion the billed judge
 * (hemsida-bss6.2) must confirm or clear against the full document text. No network, no
 * filesystem access: every input (base/head promise content, live document status) is injected,
 * so tests run entirely from fixtures (`tools/lib/riksdag.fixtures.ts`).
 *
 * These checks are belt-and-braces, not the only fix: known root causes from PR #326 are also
 * being fixed upstream (hemsida-itie: ingest must skip a `planerat` betänkande; hemsida-1ds7: the
 * verdict rules must not promote on a lone continuing budget line). See docs/data-model.md and
 * PR #326's review comments (the spec source for every check below).
 */
import { wrongDecisionMonths } from '../decided-by.ts';
import { decisionTextProblem } from '../decision-texts/validate.ts';
import { decisionId, lostContent, termOfRm } from '../decisions.ts';
import { lostMotionContent } from '../motions.ts';
import type { DocumentStatus } from '../riksdag.ts';
import { assertStagingGuard } from '../riksdag-incremental.ts';
import {
  decisionSchema,
  motionSchema,
  type Motion,
  isRiksdagEvidence,
  type Evidence,
  type PromiseRecord,
  type RiksdagEvidence,
} from '../schema.ts';
import { absenceSentences } from '../write-reasoning.ts';
import type { Finding } from './types.ts';

// ---------------------------------------------------------------------------
// Per-file checks
// ---------------------------------------------------------------------------

/** Live dokumentstatus for cited riksdag documents, keyed by `dok_id`. Missing key = unknown status. */
export type DocMeta = Readonly<Record<string, DocumentStatus>>;

export interface PreflightInput {
  /** Repo-relative path, e.g. `src/data/2026-2030/promises/<id>.json`; used only in finding text. */
  path: string;
  /** Parsed base-branch content; `undefined` for a newly added promise file. */
  base: PromiseRecord | undefined;
  /** Parsed head-branch content. */
  head: PromiseRecord;
  /** Live document status for every riksdag dok_id cited as NEW evidence on `head`. */
  docMeta: DocMeta;
}

const PROMOTABLE_VERDICTS = new Set(['in_progress', 'partially_fulfilled', 'fulfilled']);
const REGRESSED_VERDICTS = new Set(['unfulfilled', 'abandoned']);

/** True when `head`'s verdict is a NEW promotion into one of the three progress values. */
function isNewPromotion(base: PromiseRecord | undefined, head: PromiseRecord): boolean {
  return PROMOTABLE_VERDICTS.has(head.verdict.value) && base?.verdict.value !== head.verdict.value;
}

/**
 * Whether a cited bet has actually been decided: a `dokuppgift` entry with `kod` `rdbeslut` and
 * non-empty `text` (docs/riksdag-api.md; same signal as `tools/lib/decided-by.ts`'s
 * `isBetDecided`, used by apply-links.ts — kept in sync deliberately, see hemsida-itie). No other
 * signal is trusted: `document.status` is not one lifecycle per doktyp, so a bet printed but not
 * yet voted on can carry `Webbpublicering` or even `Klar` while still undecided (PR #326's NU7,
 * decision scheduled 2026-12-16, will hit exactly this window soon); `beslutdatumtid` looks like
 * the obvious signal but can be recorded several days before the actual vote; a `BES` dokaktivitet
 * marked `inträffat` was also found recorded with no `rdbeslut` on a live-cache check (HD01UU5).
 */
function isDecided(meta: DocumentStatus): boolean {
  return meta.notes.some((n) => n.kod === 'rdbeslut' && n.text.trim() !== '');
}

/** The riksdag evidence entries on `head` whose `dok_id` is not already on `base` (or `base` is absent). */
function newRiksdagEvidence(
  base: PromiseRecord | undefined,
  head: PromiseRecord,
): RiksdagEvidence[] {
  const baseIds = new Set((base?.evidence ?? []).filter(isRiksdagEvidence).map((e) => e.dok_id));
  return head.evidence.filter(isRiksdagEvidence).filter((e) => !baseIds.has(e.dok_id));
}

/**
 * Evidence kinds that can qualify toward a PROMOTION at all (never `agreement`; a `mot` only ever
 * qualifies `broken` for an opposition-only budget promise via the party's own contrary motion,
 * never a promotion up, so it is excluded here too; see docs/data-model.md). Not exact per verdict
 * value (e.g. `in_progress` only actually counts dir/sou/ds/prop), but close enough for
 * `continuing_budget_line`, which only needs to know whether anything OTHER than a budget-prop
 * chapter is present.
 */
function qualifyingEvidence(evidence: readonly Evidence[]): Evidence[] {
  return evidence.filter((e) => {
    if (e.kind === 'agreement' || e.kind === 'mot') return false;
    if (isRiksdagEvidence(e)) return e.relevance !== 'contradicts';
    return true; // budget, statistic
  });
}

/**
 * `outcome_type_rule` [hard]: an `outcome` promise promoted to a progress verdict with no
 * `statistic` evidence backing it. docs/data-model.md, "Outcome promises": do not set
 * `in_progress` (or better) from Riksdag documents alone.
 */
function checkOutcomeTypeRule(base: PromiseRecord | undefined, head: PromiseRecord): Finding[] {
  if (head.type !== 'outcome' || !isNewPromotion(base, head)) return [];
  if (head.evidence.some((e) => e.kind === 'statistic')) return [];
  return [
    {
      category: 'outcome_type_rule',
      severity: 'hard',
      detail:
        `an outcome promise was promoted to '${head.verdict.value}' with no statistic evidence; ` +
        `docs/data-model.md ("Outcome promises") says not to set a progress verdict on an outcome ` +
        `promise from Riksdag documents alone`,
    },
  ];
}

/**
 * `planned_not_decided` [hard/attention]: a NEW `bet` evidence entry with no real decision signal
 * (`isDecided`) in its live dokumentstatus (hard), or whose status is unknown because no `docMeta`
 * entry was given (attention). PR #326 C1: NU7, NU5, NU6 and CU6 were all cited as decisions while
 * still planned; the hard case also covers a bet that is printed but not yet voted on.
 */
function checkPlannedNotDecided(
  base: PromiseRecord | undefined,
  head: PromiseRecord,
  docMeta: DocMeta,
): Finding[] {
  const findings: Finding[] = [];
  for (const e of newRiksdagEvidence(base, head)) {
    if (e.kind !== 'bet') continue;
    const meta = docMeta[e.dok_id];
    if (meta === undefined) {
      findings.push({
        category: 'planned_not_decided',
        severity: 'attention',
        designation: e.designation,
        detail: `new bet evidence ${e.designation} (${e.dok_id}) has no live document status given, so it cannot be confirmed as decided`,
      });
    } else if (!isDecided(meta)) {
      findings.push({
        category: 'planned_not_decided',
        severity: 'hard',
        designation: e.designation,
        detail: `new bet evidence ${e.designation} (${e.dok_id}) has no rdbeslut note in its live dokumentstatus — not yet decided`,
      });
    }
  }
  return findings;
}

/** The register sometimes dates a SOU/Ds 1 January as a placeholder (see tools/lib/write-reasoning.ts). */
const PLACEHOLDER_DATE = /-01-01$/;

/**
 * `date_inconsistency` [attention]: a NEW `bet` dated before the proposition it `behandlar` (per
 * its live dokumentstatus references) — a sign the `date` on the evidence entry is a placeholder,
 * not the real date (PR #326 C1: Bet. 2026/27:CU6 was dated a month before Prop. 2026/27:21). Also
 * flags a NEW `sou`/`ds` entry dated 1 January, the register's own placeholder-date convention.
 */
function checkDateInconsistency(
  base: PromiseRecord | undefined,
  head: PromiseRecord,
  docMeta: DocMeta,
): Finding[] {
  const findings: Finding[] = [];
  const headByDokId = new Map(head.evidence.filter(isRiksdagEvidence).map((e) => [e.dok_id, e]));
  for (const bet of newRiksdagEvidence(base, head)) {
    if (bet.kind !== 'bet') continue;
    const handles =
      docMeta[bet.dok_id]?.references.filter((r) => r.referenstyp === 'behandlar') ?? [];
    for (const ref of handles) {
      const prop = headByDokId.get(ref.ref_dok_id);
      if (prop !== undefined && bet.date < prop.date) {
        findings.push({
          category: 'date_inconsistency',
          severity: 'attention',
          designation: bet.designation,
          detail: `${bet.designation} (${bet.dok_id}) is dated ${bet.date}, before ${prop.designation} (${prop.date}), the proposition it handles — likely a placeholder date, not the real one`,
        });
      }
    }
  }
  for (const e of newRiksdagEvidence(base, head)) {
    if ((e.kind === 'sou' || e.kind === 'ds') && PLACEHOLDER_DATE.test(e.date)) {
      findings.push({
        category: 'date_inconsistency',
        severity: 'attention',
        designation: e.designation,
        detail: `${e.designation} (${e.dok_id}) is dated ${e.date}; the Riksdag register dates some SOU/Ds documents 1 January as a placeholder`,
      });
    }
  }
  return findings;
}

/** "riksdagen fattade beslut", "riksdagen har fattat ett beslut", "riksdagen beslutade", "riksdagen har sagt ja". */
const DECISION_CLAIM =
  /riksdagen\s+(?:fattade|har\s+fattat)\s+(?:ett\s+)?beslut|riksdagen\s+beslutade|riksdagen\s+har\s+sagt\s+ja/i;

/**
 * `false_decision_claim` [attention]: the reasoning claims the Riksdag has decided something, but
 * no evidence entry is a decided `bet` (`isDecided`) or an `sfs`. PR #326 C1: several promises said
 * "riksdagen fattade beslut" about a still-planned betänkande.
 */
function checkFalseDecisionClaim(head: PromiseRecord, docMeta: DocMeta): Finding[] {
  if (!DECISION_CLAIM.test(head.verdict.reasoning)) return [];
  const decided = head.evidence.filter(isRiksdagEvidence).some((e) => {
    if (e.kind === 'sfs') return true;
    if (e.kind !== 'bet') return false;
    const meta = docMeta[e.dok_id];
    return meta !== undefined && isDecided(meta);
  });
  if (decided) return [];
  return [
    {
      category: 'false_decision_claim',
      severity: 'attention',
      detail:
        'reasoning claims the Riksdag has decided something ("fattade beslut" / "beslutade" / ' +
        '"sagt ja"), but no evidence entry is a decided bet or an sfs',
    },
  ];
}

/**
 * `false_decision_claim` [attention]: the reasoning names a month for a Riksdag decision that no
 * betänkande on the promise was decided in (hemsida-vq7f: typically the publication month). Only
 * when every `bet` entry's decision date is known from `docMeta`.
 */
function checkDecisionMonth(head: PromiseRecord, docMeta: DocMeta): Finding[] {
  const bets = head.evidence.filter(isRiksdagEvidence).filter((e) => e.kind === 'bet');
  const dates = bets.flatMap((e) =>
    (docMeta[e.dok_id]?.activities ?? [])
      .filter((a) => a.kod === 'BES' && a.status === 'inträffat')
      .map((a) => a.datum.slice(0, 10)),
  );
  if (bets.length === 0 || bets.some((e) => !docMeta[e.dok_id]?.activities.length)) return [];
  const wrong = wrongDecisionMonths(head.verdict.reasoning, dates);
  if (wrong.length === 0) return [];
  return [
    {
      category: 'false_decision_claim',
      severity: 'attention',
      detail: `reasoning says the Riksdag decided in ${wrong.join(', ')}, but its betänkanden were decided ${dates.join(', ')}`,
    },
  ];
}

const BUDGET_PROP_DESIGNATION = /^Prop\.\s*\d{4}\/\d{2}:1$/;
const BUDGET_PROP_TITLE = /^Budgetpropositionen/i;

function isBudgetPropChapter(e: { designation: string; title: string }): boolean {
  return BUDGET_PROP_DESIGNATION.test(e.designation) || BUDGET_PROP_TITLE.test(e.title);
}

/**
 * `continuing_budget_line` [attention]: a promotion whose only qualifying evidence is a single
 * budget-proposition chapter (`Prop. YYYY/YY:1`, or titled "Budgetpropositionen..."). Attention
 * only: a dedicated new anslag can be legitimate (PR #326 kept the Ukraina and laddinfrastruktur
 * ones); a continuing appropriation with nothing else is the suspicious case (PR #326 C4).
 */
function checkContinuingBudgetLine(
  base: PromiseRecord | undefined,
  head: PromiseRecord,
): Finding[] {
  if (!isNewPromotion(base, head)) return [];
  const qualifying = qualifyingEvidence(head.evidence);
  if (qualifying.length === 0) return [];
  const propChapters = qualifying.filter(
    (e): e is Evidence & { kind: 'prop' } => e.kind === 'prop' && isBudgetPropChapter(e),
  );
  if (propChapters.length !== qualifying.length) return [];
  const chapter = propChapters[0]!;
  return [
    {
      category: 'continuing_budget_line',
      severity: 'attention',
      designation: chapter.designation,
      detail:
        `promotion to '${head.verdict.value}' rests only on ${chapter.designation}, a budget-proposition ` +
        `chapter; a continuing appropriation alone is not progress toward a specific promise unless the ` +
        `reasoning shows a new or changed measure that matches it`,
    },
  ];
}

/**
 * "1,445 miljoner" — in Swedish "," is the DECIMAL separator (thousands are grouped with a space),
 * so this reads as 1.445 miljoner, which can be 1000x smaller than an intended "1 445 miljoner"
 * (PR #326 C3). Only the "miljoner" scale is checked: "N,NNN miljarder" is often genuinely correct
 * (1,445 miljarder = 1 445 MSEK), so flagging it would risk the billed judge confirming a real
 * number as an error (PR #326 replay: val2026-mp-robust-livsmedelsforsorjning.json).
 */
const SWEDISH_UNIT_ERROR = /\b\d{1,3},\d{3}\s+miljon(?:er)?\b/i;

/** `unit_error` [attention]: a number shaped like a Swedish decimal fraction of a million. */
function checkUnitError(head: PromiseRecord): Finding[] {
  if (!SWEDISH_UNIT_ERROR.test(head.verdict.reasoning)) return [];
  return [
    {
      category: 'unit_error',
      severity: 'attention',
      detail:
        'reasoning contains a number shaped like "1,445 miljoner" — verify the magnitude against ' +
        'the source: Swedish text normally groups thousands with a space, not a comma ("," is the ' +
        'decimal separator), so a figure typed this way can be 1000x too small (PR #326 C3); this ' +
        'is a suspicion to confirm, not a confirmed error',
    },
  ];
}

/** Reversed word order the strict Tidö absence rule (absenceSentences) does not already catch.
 * Exported so `./context.ts`'s `reasoningStems` can reuse the exact same pattern rather than
 * duplicating it (code review round 2 on hemsida-bss6.2 found the real "urskogar inte nämns
 * särskilt" case from PR #326 slipped past the context builder's stems for exactly this reason). */
export const REVERSED_ABSENCE = /\binte\s+(?:n[äa]mns|n[äa]mner)\b/i;

/**
 * `false_absence_claim` [attention]: every sentence `absenceSentences` (tools/lib/write-reasoning.ts)
 * flags, plus a broader word-order variant ("inte nämns", "inte nämner") it misses — PR #326's
 * "urskogar inte nämns särskilt" slipped past the write-reasoning validator. The billed judge then
 * verifies each one against the cited documents' full text.
 */
function checkFalseAbsenceClaim(head: PromiseRecord): Finding[] {
  // absenceSentences returns each flagged sentence with a small "inget beslut" fragment stripped
  // out, so its output is not always an exact string match for the raw sentence below — dedupe by
  // containment (the stripped text is always a substring of, or equal to, the raw one) rather than
  // by exact Set equality, or the same sentence can produce two findings.
  const sentences = absenceSentences(head.verdict.reasoning);
  for (const s of head.verdict.reasoning.split(/(?<=[.!?])\s+/)) {
    if (!REVERSED_ABSENCE.test(s)) continue;
    if (sentences.some((existing) => s.includes(existing) || existing.includes(s))) continue;
    sentences.push(s);
  }
  return sentences.map((s) => ({
    category: 'false_absence_claim',
    severity: 'attention',
    detail: `reasoning makes an absence claim ("${s.trim()}") that must be verified against the full cited text`,
  }));
}

/**
 * Ladder of progress values the pipeline only ever moves UP (design D-7: "any downgrade vs base").
 * Unlike `tools/lib/apply-links.ts`'s own `isDowngrade` (which only guards a drop FROM `fulfilled`
 * or `partially_fulfilled`, because a partial link run must not silently demote an already-settled
 * verdict), this check also needs to catch a silent `in_progress -> unassessed`/`no_evidence`
 * demotion — not a concern for apply-links' own guard, but exactly the kind of surprise D-7 wants
 * escalated here. `broken`, `unfulfilled` and `abandoned` are outside this ladder; they are
 * covered by `REGRESSED_VERDICTS` below instead (any move TO one of them is always flagged,
 * regardless of `base`). A move to `not_assessable` or `expired` is caught by neither: the
 * pipeline never sets either today (`expired` is term-end-sweep only, `assessedBy: 'ai'`), so this
 * is a known, low-priority gap rather than a deliberate exclusion.
 */
const PROGRESS_RANK: Readonly<Record<string, number>> = {
  unassessed: 0,
  no_evidence: 0,
  in_progress: 1,
  partially_fulfilled: 2,
  fulfilled: 3,
};

function isProgressDowngrade(prev: string, next: string): boolean {
  const prevRank = PROGRESS_RANK[prev];
  const nextRank = PROGRESS_RANK[next];
  return prevRank !== undefined && nextRank !== undefined && nextRank < prevRank;
}

/**
 * Transition flags [hard, `other_rule_violation`]: the pipeline never auto-sets `unfulfilled` or
 * `abandoned`, and never lowers a progress verdict (`isProgressDowngrade` above). Either happening
 * means something is off (design D-7).
 *
 * `broken` is different (hemsida-fu6g): the contrary-decision check (`tools/judge-contrary.ts`) may
 * set it, so a move to `broken` is an `unsupported_broken` [attention] finding the billed reviewer
 * must confirm or clear against the decision text, strictly. A `broken` with no `contradicts`
 * Riksdag entry at all is not what that check writes: [hard] right away.
 */
function checkTransition(base: PromiseRecord | undefined, head: PromiseRecord): Finding[] {
  const prev = base?.verdict.value;
  if (head.verdict.value === 'broken' && prev !== 'broken') {
    const against = head.evidence
      .filter(isRiksdagEvidence)
      .filter((e) => e.relevance === 'contradicts');
    if (against.length === 0) {
      return [
        {
          category: 'unsupported_broken',
          severity: 'hard',
          detail: `verdict moved ${prev !== undefined ? `from '${prev}' ` : ''}to 'broken' with no contradicts Riksdag evidence entry for the contrary act`,
        },
      ];
    }
    return [
      {
        category: 'unsupported_broken',
        severity: 'attention',
        detail:
          `verdict moved ${prev !== undefined ? `from '${prev}' ` : ''}to 'broken' on ` +
          `${against.map((e) => e.designation).join(', ')}: check strictly that the decision text shows ` +
          "an explicit contrary act of the promise's own party (its recorded vote on the cited point, or, " +
          'for a government or support party, a law that does the opposite), taken after the promise was made',
        designation: against[0]!.designation,
      },
    ];
  }
  const regressed =
    REGRESSED_VERDICTS.has(head.verdict.value) ||
    (prev !== undefined && isProgressDowngrade(prev, head.verdict.value));
  if (!regressed) return [];
  return [
    {
      category: 'other_rule_violation',
      severity: 'hard',
      detail:
        `verdict ${prev !== undefined ? `moved from '${prev}' ` : ''}to '${head.verdict.value}', which ` +
        `this pipeline never sets automatically — needs a human look`,
    },
  ];
}

/**
 * Runs every per-file check against one changed promise file and returns every finding (in a
 * fixed, deterministic order). Pure: no network, no filesystem access.
 */
export function runPreflight(input: PreflightInput): Finding[] {
  const { base, head, docMeta } = input;
  return [
    ...checkOutcomeTypeRule(base, head),
    ...checkPlannedNotDecided(base, head, docMeta),
    ...checkDateInconsistency(base, head, docMeta),
    ...checkFalseDecisionClaim(head, docMeta),
    ...checkDecisionMonth(head, docMeta),
    ...checkContinuingBudgetLine(base, head),
    ...checkUnitError(head),
    ...checkFalseAbsenceClaim(head),
    ...checkTransition(base, head),
  ];
}

// ---------------------------------------------------------------------------
// PR-level checks
// ---------------------------------------------------------------------------

export interface PrCheckInput {
  /** Every path this run's commit(s) touch (the full changed-path list, as assertStagingGuard expects). */
  changedPaths: readonly string[];
  /** Term whose `riksdag-<term>` freshness.json entry this run may touch, e.g. "2026-2030". */
  term: string;
  /** Parsed base vs head `src/data/freshness.json`, when it changed; `undefined` when it did not. */
  freshness?: { base: unknown; head: unknown };
  /** Parsed head `reasoning-pending.json`, when it changed; `undefined` when it did not. */
  reasoningPending?: { content: unknown; knownIds: ReadonlySet<string> };
  /** Parsed base vs head `sfs-considered-laws.json` (hemsida-8acj), when it changed. A missing base
   * file is `[]`. */
  consideredLaws?: { base: unknown; head: unknown };
  /** Every changed decision file: its text at base and head (`undefined` where it does not exist). */
  decisions?: readonly { path: string; base: string | undefined; head: string | undefined }[];
  /** Every changed motion file, the same way. */
  motions?: readonly { path: string; base: string | undefined; head: string | undefined }[];
  /** Every changed decision text file, with the decision file of the same id on head. */
  decisionTexts?: readonly {
    path: string;
    base: string | undefined;
    head: string | undefined;
    decision: string | undefined;
  }[];
}

/**
 * Every changed path must be in `assertStagingGuard`'s own allow-list: no candidates/, no
 * tools/out/.
 */
function checkStagingGuard(changedPaths: readonly string[]): Finding[] {
  try {
    assertStagingGuard(changedPaths);
    return [];
  } catch (err) {
    return [
      {
        category: 'other_rule_violation',
        severity: 'hard',
        detail: err instanceof Error ? err.message : String(err),
      },
    ];
  }
}

type FreshnessDatasets = Record<string, { fetchedAt?: unknown; latestPeriod?: unknown }>;

function asFreshnessDatasets(value: unknown): FreshnessDatasets | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const datasets = (value as Record<string, unknown>).datasets;
  if (typeof datasets !== 'object' || datasets === null) return undefined;
  return datasets as FreshnessDatasets;
}

/**
 * `freshness.json` may only move the `riksdag-<term>` dataset's `fetchedAt`/`latestPeriod`
 * (`latestPeriod` never backwards); every other dataset must stay byte-for-byte the same.
 */
function checkFreshness(term: string, freshness: PrCheckInput['freshness']): Finding[] {
  if (!freshness) return [];
  const base = asFreshnessDatasets(freshness.base);
  const head = asFreshnessDatasets(freshness.head);
  if (base === undefined || head === undefined) {
    return [
      {
        category: 'other_rule_violation',
        severity: 'hard',
        detail: 'freshness.json changed but does not parse as {datasets: {...}}',
      },
    ];
  }
  const findings: Finding[] = [];
  const key = `riksdag-${term}`;
  for (const k of new Set([...Object.keys(base), ...Object.keys(head)])) {
    if (k === key) continue;
    if (JSON.stringify(base[k]) !== JSON.stringify(head[k])) {
      findings.push({
        category: 'other_rule_violation',
        severity: 'hard',
        detail: `freshness.json changed dataset '${k}', which this run never touches (only '${key}' may change)`,
      });
    }
  }
  const prevPeriod = base[key]?.latestPeriod;
  const nextPeriod = head[key]?.latestPeriod;
  if (typeof prevPeriod === 'string' && typeof nextPeriod === 'string' && nextPeriod < prevPeriod) {
    findings.push({
      category: 'other_rule_violation',
      severity: 'hard',
      detail: `freshness.json '${key}'.latestPeriod moved backwards, ${prevPeriod} -> ${nextPeriod}`,
    });
  }
  return findings;
}

/** `reasoning-pending.json` must parse as a JSON array of promise ids that actually exist. */
function checkReasoningPending(reasoningPending: PrCheckInput['reasoningPending']): Finding[] {
  if (!reasoningPending) return [];
  const { content, knownIds } = reasoningPending;
  if (!Array.isArray(content) || !content.every((x) => typeof x === 'string')) {
    return [
      {
        category: 'other_rule_violation',
        severity: 'hard',
        detail: 'reasoning-pending.json does not parse as a JSON array of strings',
      },
    ];
  }
  const unknown = content.filter((id) => !knownIds.has(id));
  if (unknown.length > 0) {
    return [
      {
        category: 'other_rule_violation',
        severity: 'hard',
        detail: `reasoning-pending.json lists id(s) that do not exist: ${unknown.join(', ')}`,
      },
    ];
  }
  return [];
}

const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string');

/** `sfs-considered-laws.json` must stay a JSON array of store keys that only ever grows. */
function checkConsideredLaws(consideredLaws: PrCheckInput['consideredLaws']): Finding[] {
  if (!consideredLaws) return [];
  const { base, head } = consideredLaws;
  if (!isStringArray(head)) {
    return [
      {
        category: 'other_rule_violation',
        severity: 'hard',
        detail: 'sfs-considered-laws.json does not parse as a JSON array of strings',
      },
    ];
  }
  const kept = new Set(head);
  const dropped = isStringArray(base) ? base.filter((k) => !kept.has(k)) : [];
  if (dropped.length > 0) {
    return [
      {
        category: 'other_rule_violation',
        severity: 'hard',
        detail: `sfs-considered-laws.json dropped law(s) it had already considered: ${dropped.join(', ')}`,
      },
    ];
  }
  return [];
}

/**
 * A changed decision file (hemsida-5l60.6) must still exist, parse against the schema, sit under the
 * id and term its own riksmöte and beteckning give, and keep every law and everything else it had
 * (`lostContent`). Facts only, so no model judges it.
 */
function checkDecisions(decisions: PrCheckInput['decisions']): Finding[] {
  const problem = (path: string, detail: string): Finding => ({
    category: 'other_rule_violation',
    severity: 'hard',
    detail: `${path} ${detail}`,
  });
  return (decisions ?? []).flatMap(({ path, base, head }) => {
    if (head === undefined) {
      return [problem(path, 'was deleted; this pipeline never deletes a decision file')];
    }
    let parsed: ReturnType<typeof decisionSchema.safeParse>;
    try {
      parsed = decisionSchema.safeParse(JSON.parse(head));
    } catch {
      return [problem(path, 'is not valid JSON on head')];
    }
    if (!parsed.success) {
      return [problem(path, `does not parse against the decision schema: ${parsed.error.message}`)];
    }
    const d = parsed.data;
    const term = termOfRm(d.rm);
    if (
      d.id !== decisionId(d.rm, d.beteckning) ||
      d.term !== term ||
      path !== `src/data/${term}/decisions/${d.id}.json`
    ) {
      return [problem(path, `does not match its own id ${d.id} and riksmöte ${d.rm}`)];
    }
    if (base === undefined) return [];
    let before: ReturnType<typeof decisionSchema.safeParse>;
    try {
      before = decisionSchema.safeParse(JSON.parse(base));
    } catch {
      return [];
    }
    if (!before.success) return [];
    const laws = new Set(d.laws.map((l) => l.sfs));
    const dropped = before.data.laws.map((l) => l.sfs).filter((sfs) => !laws.has(sfs));
    const lost = [
      ...(dropped.length > 0 ? [`law(s) ${dropped.join(', ')}`] : []),
      ...lostContent(d, before.data),
    ];
    return lost.length > 0 ? [problem(path, `dropped ${lost.join(', ')}`)] : [];
  });
}

/**
 * A changed motion file (hemsida-5l60.25) must still exist, parse against the schema, sit under the
 * id and term its own riksmöte and number give, and say no less than it did: nothing that
 * `ingest-motions` refuses to drop (`lostMotionContent`), and points on as many yrkanden. Facts
 * only, so no model judges it.
 */
function checkMotions(motions: PrCheckInput['motions']): Finding[] {
  const problem = (path: string, detail: string): Finding => ({
    category: 'other_rule_violation',
    severity: 'hard',
    detail: `${path} ${detail}`,
  });
  const parse = (text: string) => {
    try {
      return motionSchema.safeParse(JSON.parse(text));
    } catch {
      return undefined;
    }
  };
  return (motions ?? []).flatMap(({ path, base, head }) => {
    if (head === undefined) {
      return [problem(path, 'was deleted; this pipeline never deletes a motion file')];
    }
    const parsed = parse(head);
    if (!parsed) return [problem(path, 'is not valid JSON on head')];
    if (!parsed.success) {
      return [problem(path, `does not parse against the motion schema: ${parsed.error.message}`)];
    }
    const m = parsed.data;
    const term = termOfRm(m.rm);
    if (
      m.id !== decisionId(m.rm, m.number) ||
      m.term !== term ||
      path !== `src/data/${term}/motions/${m.id}.json`
    ) {
      return [problem(path, `does not match its own id ${m.id} and riksmöte ${m.rm}`)];
    }
    const before = base === undefined ? undefined : parse(base);
    if (!before?.success) return [];
    const pointed = (v: Motion) => v.yrkanden.filter((y) => y.points).length;
    const lost = [
      ...lostMotionContent(m, before.data),
      ...(pointed(m) < pointed(before.data)
        ? [`points ${pointed(before.data)} -> ${pointed(m)}`]
        : []),
    ];
    return lost.length > 0 ? [problem(path, `dropped ${lost.join(', ')}`)] : [];
  });
}

/**
 * Decision texts (hemsida-5l60.12) are checked without a model: schema, id, and the writer's own
 * checks on figures, quotes and form against the decision on head. Never deleted.
 */
function checkDecisionTexts(texts: PrCheckInput['decisionTexts']): Finding[] {
  return (texts ?? []).flatMap(({ path, base, head, decision }) => {
    const problem =
      head === undefined
        ? 'was deleted; this pipeline never deletes a decision text'
        : decisionTextProblem({ path, base, head, decision });
    return problem
      ? [{ category: 'other_rule_violation', severity: 'hard', detail: `${path} ${problem}` }]
      : [];
  });
}

/** Runs every PR-level check and returns every finding (not tied to one promise file). */
export function runPrChecks(input: PrCheckInput): Finding[] {
  return [
    ...checkStagingGuard(input.changedPaths),
    ...checkFreshness(input.term, input.freshness),
    ...checkReasoningPending(input.reasoningPending),
    ...checkConsideredLaws(input.consideredLaws),
    ...checkDecisions(input.decisions),
    ...checkDecisionTexts(input.decisionTexts),
    ...checkMotions(input.motions),
  ];
}
