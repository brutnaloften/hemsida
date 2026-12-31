/**
 * Deterministic invariant checks over every promise (hemsida-vr32). Report only: a finding is a
 * question for a human or a session, filed as a bead, never a build failure. Each new class of
 * problem the owner reports adds a rule to `RULES`.
 *
 * Pure logic; tools/check-invariants.ts loads the files and prints the report.
 */
import { isRiksdagEvidence } from './schema.ts';
import type { PromiseRecord } from './schema.ts';
import { termHasEnded } from './apply-links.ts';
import { manifestoYear, matchHash, type MatchRecord } from './match/record.ts';
import {
  checkInput,
  checkRequest,
  disagreements,
  pairKey,
  pairsToCheck,
  type Check,
} from './match/recurrence.ts';
import { predatesTerm, termStartYear } from './sfs-law-text.ts';
import type { SfsStore } from './sfs-register.ts';

export interface Finding {
  rule: RuleId;
  term: string;
  /** Promise ids, one or, for a pair rule, several. */
  ids: string[];
  /** Stable key for `tools/invariant-exceptions.json`: `<rule>:<ids joined by +>`. */
  key: string;
  reason: string;
  /** `missing-law` only: every `<promise_id>::<sfs-key>` pair behind the finding. */
  pairs?: string[];
}

export interface InvariantInput {
  term: string;
  /** YYYY-MM-DD */
  today: string;
  promises: readonly PromiseRecord[];
  /** The term's SFS store with prop corrections applied; without it `missing-law` is skipped. */
  sfs?: Pick<SfsStore, 'laws' | 'byProp'>;
  /** `<promise_id>::<sfs-key>` pairs already ruled out (rejected evidence, override, judge: none). */
  ruledOut?: ReadonlySet<string>;
  /** Withdrawn propositions by designation (`tools/withdrawn-props.json`). */
  withdrawn?: Readonly<Record<string, { skr: string }>>;
  /** The committed cross-year matching and its second check (all terms). */
  matching?: MatchingData;
}

export interface MatchingData {
  record: MatchRecord;
  pairs: readonly { earlier: string; later: string; relation: string }[];
  checks: readonly Check[];
  exclusions: Readonly<Record<string, string>>;
  /** Every manifesto promise of every term, by id. */
  promises: ReadonlyMap<string, PromiseRecord>;
}

export interface RuleResult {
  findings: Finding[];
  /** Set when the rule could not run for this term. */
  skipped?: string;
}

interface Rule {
  id: RuleId;
  title: string;
  run: (input: InvariantInput) => RuleResult;
}

export type RuleId =
  | 'stuck-in-progress'
  | 'missing-law'
  | 'unassessed-with-documents'
  | 'twin-verdicts'
  | 'withdrawn-bill'
  | 'never-matched'
  | 'recurrence-disagreement';

type Draft = Pick<Finding, 'ids' | 'reason' | 'pairs'>;

const found = (rule: RuleId, term: string, drafts: readonly Draft[]): RuleResult => ({
  findings: drafts
    .map((d) => ({ ...d, rule, term, key: `${rule}:${d.ids.join('+')}` }))
    .sort((a, b) => a.key.localeCompare(b.key)),
});

/**
 * Wording that says why a promise can still be open after its term: a decision or in-force date
 * still ahead. "Dokumenten täcker en del av löftet" is not such a reason.
 */
const OPEN_REASON =
  /vilande|efter (?:mandatperioden|valet)|nästa (?:riksdag|mandatperiod)|(?:träder|trätt|träda) i kraft|ännu inte|väntar på|ska (?:beslutas|behandlas)|inte beslutat (?:än|ännu)/i;

function stuckInProgress({ term, today, promises }: InvariantInput): RuleResult {
  if (!termHasEnded(term as PromiseRecord['term'], today)) return { findings: [] };
  return found(
    'stuck-in-progress',
    term,
    promises
      .filter((p) => p.verdict.value === 'in_progress' && !OPEN_REASON.test(p.verdict.reasoning))
      .map((p) => ({
        ids: [p.id],
        reason: `'Pågår' on a finished term and the reasoning names nothing still pending (${p.type}; ${kindsOf(p)})`,
      })),
  );
}

const kindsOf = (p: PromiseRecord) =>
  [...new Set(p.evidence.map((e) => e.kind).filter((k) => k !== 'agreement'))].sort().join('+') ||
  'no documents';

const budgetBill = /^Prop\.\s*\d{4}\/\d{2}:1\b/;

/** Verdicts an extra law could still change. */
const OPEN_VERDICTS = new Set([
  'unassessed',
  'no_evidence',
  'in_progress',
  'expired',
  'partially_fulfilled',
  'unfulfilled',
]);

/**
 * A legislative promise links a proposition that led to a law, and carries none of that
 * proposition's laws. Budget bills are left out (hundreds of laws each), as are laws decided after
 * the term and pairs already ruled out.
 */
function missingLaw({ term, promises, sfs, ruledOut }: InvariantInput): RuleResult {
  if (!sfs) return { findings: [], skipped: 'no SFS store (tools/ingest-sfs.ts)' };
  const startYear = termStartYear(term);
  const end = Number(term.split('-')[1]);
  const drafts: Draft[] = [];
  for (const p of promises) {
    if (p.type !== 'legislative' || !OPEN_VERDICTS.has(p.verdict.value)) continue;
    const carried = new Set(
      p.evidence
        .filter(isRiksdagEvidence)
        .filter((e) => e.kind === 'sfs')
        .map((e) => e.dok_id),
    );
    const missing: string[] = [];
    const pairs: string[] = [];
    for (const e of p.evidence.filter(isRiksdagEvidence)) {
      if (e.kind !== 'prop' || e.relevance === 'contradicts') continue;
      if (budgetBill.test(e.designation)) continue;
      const keys = sfs.byProp[e.dok_id] ?? [];
      if (keys.some((k) => carried.has(k))) continue;
      const open = keys.filter((k) => {
        const law = sfs.laws[k];
        if (!law || predatesTerm(law, startYear) || ruledOut?.has(`${p.id}::${k}`)) return false;
        const decided = law.rskr.length > 0 ? law.rskr : law.bets;
        return !decided.some((r) => Number(r.slice(0, 4)) >= end);
      });
      if (open.length > 0) {
        pairs.push(...open.map((k) => `${p.id}::${k}`));
        const shown = open.slice(0, 3).map((k) => `SFS ${sfs.laws[k]!.sfs}`);
        const more = open.length > 3 ? ` +${open.length - 3}` : '';
        missing.push(`${e.designation} (${e.relevance}) -> ${shown.join(', ')}${more}`);
      }
    }
    if (missing.length > 0) {
      drafts.push({
        ids: [p.id],
        reason: `${p.verdict.value}, but no law of ${missing.join('; ')}`,
        pairs,
      });
    }
  }
  return found('missing-law', term, drafts);
}

function unassessedWithDocuments({ term, promises }: InvariantInput): RuleResult {
  return found(
    'unassessed-with-documents',
    term,
    promises
      .filter(
        (p) => p.verdict.value === 'unassessed' && p.evidence.some((e) => e.kind !== 'agreement'),
      )
      .map((p) => ({ ids: [p.id], reason: `'Inte bedömt' with ${kindsOf(p)}` })),
  );
}

/** Title similarity (Jaccard over word stems) from which two promises count as the same. */
export const TWIN_THRESHOLD = 0.8;

const STOP = new Set(
  'och att en ett det den de för av på i till som med om ska vill vi är mot från vid inom fler mer'.split(
    ' ',
  ),
);

/** Lowercased words of a title, without stop words, cut to six letters to fold inflections. */
export function titleTokens(title: string): Set<string> {
  return new Set(
    (title.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
      .filter((w) => !STOP.has(w))
      .map((w) => w.slice(0, 6)),
  );
}

export function similarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let both = 0;
  for (const x of a) if (b.has(x)) both++;
  return both / (a.size + b.size - both);
}

/**
 * Verdicts that are comparable between two promises. `not_assessable` and `unassessed` are left
 * out: the first is about the wording of one promise, the second is the other rule's job.
 */
const COMPARABLE = new Set([
  'no_evidence',
  'in_progress',
  'fulfilled',
  'partially_fulfilled',
  'unfulfilled',
  'abandoned',
  'expired',
]);

/** A government act counts for a governing party but not for an opposition party (data-model.md). */
const governs = (p: PromiseRecord) => Object.values(p.roles).some((r) => r !== 'opposition');
const comparableActors = (a: PromiseRecord, b: PromiseRecord) =>
  (governs(a) && governs(b)) || [...a.parties].sort().join() === [...b.parties].sort().join();

function twinVerdicts({ term, promises }: InvariantInput): RuleResult {
  const list = promises
    .filter((p) => COMPARABLE.has(p.verdict.value))
    .map((p) => ({ p, t: titleTokens(p.title) }))
    .sort((a, b) => a.p.id.localeCompare(b.p.id));
  const drafts: Draft[] = [];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i]!;
      const b = list[j]!;
      if (a.p.verdict.value === b.p.verdict.value || !comparableActors(a.p, b.p)) continue;
      const score = similarity(a.t, b.t);
      if (score < TWIN_THRESHOLD) continue;
      drafts.push({
        ids: [a.p.id, b.p.id],
        reason: `'${a.p.title}' is ${a.p.verdict.value}, '${b.p.title}' is ${b.p.verdict.value} (title similarity ${score.toFixed(2)})`,
      });
    }
  }
  return found('twin-verdicts', term, drafts);
}

/**
 * A withdrawn proposition is linked and its evidence note does not name the withdrawal
 * skrivelse, so the timeline shows it as a live bill (hemsida-bffo).
 */
function withdrawnBill({ term, promises, withdrawn }: InvariantInput): RuleResult {
  if (!withdrawn) return { findings: [], skipped: 'no tools/withdrawn-props.json' };
  const drafts: Draft[] = [];
  for (const p of promises) {
    const unmarked = p.evidence.filter(isRiksdagEvidence).filter((e) => {
      const skr = e.kind === 'prop' ? withdrawn[e.designation]?.skr : undefined;
      return skr !== undefined && !e.note?.includes(skr);
    });
    if (unmarked.length > 0) {
      const what = unmarked
        .map((e) => `${e.designation} (${withdrawn[e.designation]!.skr})`)
        .join('; ');
      drafts.push({ ids: [p.id], reason: `links a withdrawn bill without saying so: ${what}` });
    }
  }
  return found('withdrawn-bill', term, drafts);
}

const checked = (p: PromiseRecord) => ({
  id: p.id,
  year: manifestoYear(p.source.id)!,
  party: p.parties[0]!,
  title: p.title,
  description: p.description,
  quote: p.source.quote ?? '',
});

/**
 * A manifesto promise that the cross-year matching has not seen as it reads now, or a `same` pair
 * without a second check of the current text (hemsida-gx7d.6). promise-matching.yml fixes both.
 */
function neverMatched({ term, promises, matching }: InvariantInput): RuleResult {
  if (!matching) return { findings: [], skipped: 'no tools/promise-match-record.json' };
  const drafts: Draft[] = [];
  for (const p of promises) {
    const year = manifestoYear(p.source.id);
    if (!year) continue;
    const hash = matchHash({
      ...checked(p),
      area: p.area,
      keywords: p.keywords ?? [],
    });
    if (matching.record[p.id] !== hash) {
      const reason = p.id in matching.record ? 'changed since it was matched' : 'never matched';
      drafts.push({ ids: [p.id], reason });
    }
  }
  const answered = new Map(matching.checks.map((c) => [pairKey(c), c.input]));
  const inTerm = new Set(promises.map((p) => p.id));
  for (const pair of pairsToCheck(matching.pairs, matching.exclusions)) {
    if (!inTerm.has(pair.later)) continue;
    const [a, b] = [matching.promises.get(pair.earlier), matching.promises.get(pair.later)];
    const input = a && b && checkInput(checkRequest(checked(a), checked(b), ''));
    if (input === undefined || answered.get(pairKey(pair)) !== input) {
      drafts.push({ ids: [pair.earlier, pair.later], reason: 'same pair without a second check' });
    }
  }
  return found('never-matched', term, drafts);
}

/** Second-check answers that contradict each other within a thread. */
function recurrenceDisagreement({ term, promises, matching }: InvariantInput): RuleResult {
  if (!matching) return { findings: [], skipped: 'no tools/promise-match-record.json' };
  const inTerm = new Set(promises.map((p) => p.id));
  const drafts: Draft[] = disagreements(matching.checks, matching.pairs)
    .filter((d) => inTerm.has(d.rejected.later))
    .map((d) => {
      const third = [d.accepted.earlier, d.accepted.later].find(
        (id) => id !== d.rejected.earlier && id !== d.rejected.later,
      )!;
      return {
        ids: [d.rejected.earlier, d.rejected.later, third],
        reason:
          `rejected ${d.rejected.earlier} / ${d.rejected.later}, accepted ` +
          `${d.accepted.earlier} / ${d.accepted.later}, and the other ends are matched as ${d.link.relation}`,
      };
    });
  return found('recurrence-disagreement', term, drafts);
}

export const RULES: readonly Rule[] = [
  {
    id: 'stuck-in-progress',
    title: "Finished term, 'Pågår' without a stated reason",
    run: stuckInProgress,
  },
  { id: 'missing-law', title: "A linked bill's law is not on the promise", run: missingLaw },
  {
    id: 'unassessed-with-documents',
    title: "'Inte bedömt' with documents",
    run: unassessedWithDocuments,
  },
  {
    id: 'twin-verdicts',
    title: 'Near-identical promises with different verdicts',
    run: twinVerdicts,
  },
  { id: 'withdrawn-bill', title: 'A withdrawn bill shown as live', run: withdrawnBill },
  {
    id: 'never-matched',
    title: 'Manifesto promises not matched across election years',
    run: neverMatched,
  },
  {
    id: 'recurrence-disagreement',
    title: "'Lovat förut' answers that disagree within a thread",
    run: recurrenceDisagreement,
  },
];

export interface InvariantReport {
  today: string;
  rules: { id: RuleId; title: string; findings: Finding[]; skipped: string[]; excepted: number }[];
}

/** Every rule over every term. `exceptions` (by finding key) are triaged false positives. */
export function runRules(
  inputs: readonly InvariantInput[],
  exceptions: Readonly<Record<string, string>> = {},
): InvariantReport {
  return {
    today: inputs[0]?.today ?? '',
    rules: RULES.map((rule) => {
      const results = inputs.map((i) => ({ term: i.term, r: rule.run(i) }));
      const all = results.flatMap((x) => x.r.findings);
      const findings = all.filter((f) => !(f.key in exceptions));
      return {
        id: rule.id,
        title: rule.title,
        findings,
        skipped: results.filter((x) => x.r.skipped).map((x) => `${x.term}: ${x.r.skipped}`),
        excepted: all.length - findings.length,
      };
    }),
  };
}

/** Markdown report; with `limit`, each rule lists at most that many findings. */
export function renderReport(report: InvariantReport, limit = Infinity): string {
  const out = [
    `# Invariant checks ${report.today}`,
    '',
    'Report only. Triage findings into beads; a false positive goes in `tools/invariant-exceptions.json`.',
    '',
    '| rule | findings | excepted | not run |',
    '|---|---|---|---|',
    ...report.rules.map(
      (r) => `| ${r.id} | ${r.findings.length} | ${r.excepted} | ${r.skipped.join('; ') || '-'} |`,
    ),
  ];
  for (const r of report.rules) {
    if (r.findings.length === 0) continue;
    out.push('', `## ${r.title} (\`${r.id}\`, ${r.findings.length})`, '');
    for (const f of r.findings.slice(0, limit)) {
      out.push(`- ${f.term} ${f.ids.map((id) => `\`${id}\``).join(' + ')}: ${f.reason}`);
    }
    if (r.findings.length > limit) out.push(`- ... and ${r.findings.length - limit} more`);
  }
  return `${out.join('\n')}\n`;
}
