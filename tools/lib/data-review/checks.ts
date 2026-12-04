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
import { isDowngrade } from '../apply-links.ts';
import type { DocumentStatus } from '../riksdag.ts';
import { assertStagingGuard } from '../riksdag-incremental.ts';
import {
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
const REGRESSED_VERDICTS = new Set(['broken', 'unfulfilled', 'abandoned']);

/** True when `head`'s verdict is a NEW promotion into one of the three progress values. */
function isNewPromotion(base: PromiseRecord | undefined, head: PromiseRecord): boolean {
  return PROMOTABLE_VERDICTS.has(head.verdict.value) && base?.verdict.value !== head.verdict.value;
}

/** The riksdag evidence entries on `head` whose `dok_id` is not already on `base` (or `base` is absent). */
function newRiksdagEvidence(
  base: PromiseRecord | undefined,
  head: PromiseRecord,
): RiksdagEvidence[] {
  const baseIds = new Set((base?.evidence ?? []).filter(isRiksdagEvidence).map((e) => e.dok_id));
  return head.evidence.filter(isRiksdagEvidence).filter((e) => !baseIds.has(e.dok_id));
}

/** Evidence kinds that can qualify toward a verdict at all (never `agreement`; see data-model.md). */
function qualifyingEvidence(evidence: readonly Evidence[]): Evidence[] {
  return evidence.filter((e) => {
    if (e.kind === 'agreement') return false;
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
 * `planned_not_decided` [hard/attention]: a NEW `bet` evidence entry whose live dokumentstatus is
 * still `planerat` (hard), or whose status is unknown because no `docMeta` entry was given
 * (attention). PR #326 C1: NU7, NU5, NU6 and CU6 were all cited as decisions while still planned.
 */
function checkPlannedNotDecided(
  base: PromiseRecord | undefined,
  head: PromiseRecord,
  docMeta: DocMeta,
): Finding[] {
  const findings: Finding[] = [];
  for (const e of newRiksdagEvidence(base, head)) {
    if (e.kind !== 'bet') continue;
    const status = docMeta[e.dok_id]?.document.status;
    if (status === undefined) {
      findings.push({
        category: 'planned_not_decided',
        severity: 'attention',
        designation: e.designation,
        detail: `new bet evidence ${e.designation} (${e.dok_id}) has no live document status given, so it cannot be confirmed as decided`,
      });
    } else if (/planerat/i.test(status)) {
      findings.push({
        category: 'planned_not_decided',
        severity: 'hard',
        designation: e.designation,
        detail: `new bet evidence ${e.designation} (${e.dok_id}) is still 'planerat' per its live dokumentstatus — not yet decided`,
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
 * no evidence entry is a decided `bet` (status not `planerat`) or an `sfs`. PR #326 C1: several
 * promises said "riksdagen fattade beslut" about a still-planned betänkande.
 */
function checkFalseDecisionClaim(head: PromiseRecord, docMeta: DocMeta): Finding[] {
  if (!DECISION_CLAIM.test(head.verdict.reasoning)) return [];
  const decided = head.evidence.filter(isRiksdagEvidence).some((e) => {
    if (e.kind === 'sfs') return true;
    if (e.kind !== 'bet') return false;
    const status = docMeta[e.dok_id]?.document.status;
    return status !== undefined && !/planerat/i.test(status);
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

/** "1,445 miljoner" where Swedish notation means 1 445, a 1000x unit error (PR #326 C3). */
const SWEDISH_UNIT_ERROR = /\b\d{1,3},\d{3}\s+miljon(?:er)?\b|\b\d{1,3},\d{3}\s+miljard(?:er)?\b/i;

/** `unit_error` [attention]: a number shaped like Swedish-grouped thousands misread as decimals. */
function checkUnitError(head: PromiseRecord): Finding[] {
  if (!SWEDISH_UNIT_ERROR.test(head.verdict.reasoning)) return [];
  return [
    {
      category: 'unit_error',
      severity: 'attention',
      detail:
        'reasoning contains a number shaped like "1,445 miljoner" — Swedish notation uses "," as a ' +
        'thousands separator, so this is 1000x too small (PR #326 C3)',
    },
  ];
}

/** Reversed word order the strict Tidö absence rule (absenceSentences) does not already catch. */
const REVERSED_ABSENCE = /\binte\s+(?:n[äa]mns|n[äa]mner)\b/i;

/**
 * `false_absence_claim` [attention]: every sentence `absenceSentences` (tools/lib/write-reasoning.ts)
 * flags, plus a broader word-order variant ("inte nämns", "inte nämner") it misses — PR #326's
 * "urskogar inte nämns särskilt" slipped past the write-reasoning validator. The billed judge then
 * verifies each one against the cited documents' full text.
 */
function checkFalseAbsenceClaim(head: PromiseRecord): Finding[] {
  const sentences = new Set(absenceSentences(head.verdict.reasoning));
  for (const s of head.verdict.reasoning.split(/(?<=[.!?])\s+/)) {
    if (REVERSED_ABSENCE.test(s)) sentences.add(s);
  }
  return [...sentences].map((s) => ({
    category: 'false_absence_claim',
    severity: 'attention',
    detail: `reasoning makes an absence claim ("${s.trim()}") that must be verified against the full cited text`,
  }));
}

/**
 * Transition flags [hard, `other_rule_violation`]: the pipeline never auto-sets `broken`,
 * `unfulfilled` or `abandoned`, and never downgrades a `fulfilled`/`partially_fulfilled` verdict
 * (`isDowngrade`, tools/lib/apply-links.ts). Either happening means something is off (design D-7).
 */
function checkTransition(base: PromiseRecord | undefined, head: PromiseRecord): Finding[] {
  const prev = base?.verdict.value;
  const regressed =
    REGRESSED_VERDICTS.has(head.verdict.value) ||
    (prev !== undefined && isDowngrade(prev, head.verdict.value));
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
}

/** Every changed path must be one promise file or `freshness.json` (no candidates/, no tools/out/). */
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

/** Runs every PR-level check and returns every finding (not tied to one promise file). */
export function runPrChecks(input: PrCheckInput): Finding[] {
  return [
    ...checkStagingGuard(input.changedPaths),
    ...checkFreshness(input.term, input.freshness),
    ...checkReasoningPending(input.reasoningPending),
  ];
}
