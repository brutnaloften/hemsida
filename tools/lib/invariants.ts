/**
 * Deterministic invariant checks over every promise (hemsida-vr32) and the decision files
 * (hemsida-5l60.7). Report only: a finding is a
 * question for a human or a session, filed as a bead, never a build failure. Each new class of
 * problem the owner reports adds a rule to `RULES`.
 *
 * Pure logic; tools/check-invariants.ts loads the files and prints the report.
 */
import { isRiksdagEvidence, meetingFileName } from './schema.ts';
import type {
  Decision,
  LocalItem,
  LocalMeeting,
  LocalMotions,
  Motion,
  Place,
  PromiseRecord,
} from './schema.ts';
import { daysBetween, daysOutsideSummer } from './freshness-check.ts';
import { decisionState, lawIndex } from '../../src/lib/decision-state.ts';
import { termOfRm } from './decisions.ts';
import { betRef } from './fill-votes.ts';
import { partyChoice } from './votes.ts';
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
  /**
   * What the finding is about: a promise id (several for a pair rule); for the decision rules a
   * betänkande's dok_id, an sfs evidence key or `<decision id>#<point>`; for the local rules a
   * place (`<level>/<slug>`), a meeting (`<place>/<date>`), a vote (`<meeting>#<§>:<n>`) or a
   * motion (`<place>#<diarienummer>`).
   */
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
  /** The committed decision files and the promises of all terms. */
  decisions?: DecisionData;
  /** The term's committed motion files. */
  motions?: readonly Motion[];
  /** The places with committed council meetings or motion lists in the term. */
  local?: readonly LocalPlace[];
}

export interface LocalPlace {
  place: Place;
  meetings: readonly LocalMeeting[];
  motions?: LocalMotions;
}

export interface DecisionData {
  decisions: readonly Decision[];
  promises: readonly PromiseRecord[];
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
  | 'recurrence-disagreement'
  | 'decision-missing'
  | 'decision-law-missing'
  | 'decision-vote-missing'
  | 'decision-votes-disagree'
  | 'decision-repeal-unsupported'
  | 'motion-yrkanden-unmatched'
  | 'local-votes-over-seats'
  | 'local-votes-over-council'
  | 'local-meeting-unread'
  | 'local-protocol-late'
  | 'local-place-quiet'
  | 'local-motion-still-open';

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

const NO_DECISIONS = 'no decision files (tools/build-decisions.ts)';

/** `a, b, c +2` */
const listed = (items: readonly string[]) =>
  items.slice(0, 3).join(', ') + (items.length > 3 ? ` +${items.length - 3}` : '');

const betsOf = (p: PromiseRecord) =>
  p.evidence.filter(isRiksdagEvidence).filter((e) => e.kind === 'bet');

/**
 * A betänkande that a promise cites has no decision file. Only betänkanden of a term that has
 * decision files of betänkanden are asked for (2018-2022 has none yet; a chamber vote's file does
 * not count). A designation that names no riksmöte is reported under the citing promise's term.
 */
function decisionMissing({ term, promises, decisions }: InvariantInput): RuleResult {
  if (!decisions) return { findings: [], skipped: NO_DECISIONS };
  if (!decisions.decisions.some((d) => d.term === term && !d.chamber_vote)) return { findings: [] };
  const have = new Set(decisions.decisions.map((d) => d.dok_id));
  const missing = new Map<string, { designation: string; promises: Set<string> }>();
  const own = new Set(promises.map((p) => p.id));
  for (const p of decisions.promises) {
    for (const e of betsOf(p)) {
      const rm = betRef(e.designation)?.rm;
      if (have.has(e.dok_id) || (rm ? termOfRm(rm) !== term : !own.has(p.id))) continue;
      let entry = missing.get(e.dok_id);
      if (!entry) {
        missing.set(e.dok_id, (entry = { designation: e.designation, promises: new Set() }));
      }
      entry.promises.add(p.id);
    }
  }
  return found(
    'decision-missing',
    term,
    [...missing].map(([dokId, m]) => ({
      ids: [dokId],
      reason: `${m.designation} has no decision file; cited by ${listed([...m.promises].sort())}`,
    })),
  );
}

/**
 * A promise links a betänkande and a law, and no decision file lists that law, so the decision page
 * it belongs on shows neither the law nor, through it, the promise.
 */
function decisionLawMissing({ term, decisions }: InvariantInput): RuleResult {
  if (!decisions) return { findings: [], skipped: NO_DECISIONS };
  const inLaws = new Set(
    decisions.decisions.flatMap((d) => d.laws.map((l) => `sfs-${l.sfs.replace(':', '-')}`)),
  );
  const byDok = new Map(decisions.decisions.map((d) => [d.dok_id, d]));
  const missing = new Map<string, { promises: Set<string>; bets: Set<string>; terms: string[] }>();
  for (const p of decisions.promises) {
    const linked = betsOf(p).flatMap((e) => byDok.get(e.dok_id) ?? []);
    if (linked.length === 0) continue;
    for (const e of p.evidence.filter(isRiksdagEvidence)) {
      if (e.kind !== 'sfs' || inLaws.has(e.dok_id)) continue;
      let entry = missing.get(e.dok_id);
      if (!entry) {
        missing.set(e.dok_id, (entry = { promises: new Set(), bets: new Set(), terms: [] }));
      }
      entry.promises.add(p.id);
      for (const d of linked) {
        entry.bets.add(d.id);
        entry.terms.push(d.term);
      }
    }
  }
  return found(
    'decision-law-missing',
    term,
    [...missing]
      // Once per law, in the earliest term of the decisions it is linked with.
      .filter(([, m]) => [...m.terms].sort()[0] === term)
      .map(([key, m]) => ({
        ids: [key],
        reason:
          `no decision lists the law; ${listed([...m.promises].sort())} links it together with ` +
          listed([...m.bets].sort()),
      })),
  );
}

/**
 * A point that was not decided by acclamation and has no tally: a vote under special rules, which
 * the API leaves without a table (hemsida-5l60.10 reads those from the protocols).
 */
function decisionVoteMissing({ term, decisions }: InvariantInput): RuleResult {
  if (!decisions) return { findings: [], skipped: NO_DECISIONS };
  return found(
    'decision-vote-missing',
    term,
    decisions.decisions
      .filter((d) => d.term === term)
      .flatMap((d) =>
        d.points
          .filter((pt) => pt.method !== 'acclamation' && !pt.vote)
          .map((pt) => ({
            ids: [`${d.id}#${pt.punkt}`],
            reason: `${pt.method === 'vote' ? 'decided by vote' : 'method unknown'}, no tally: ${pt.rubrik}`,
          })),
      ),
  );
}

/**
 * A decision shown as no longer in force without a repeal date and repealing act on every law, and
 * an act whose laws disagree on the repeal across decisions (then one of them lacks it). A later
 * judged replacement (hemsida-5l60.14) joins the first check as the other possible support.
 */
function decisionRepealUnsupported({ term, today, decisions }: InvariantInput): RuleResult {
  if (!decisions) return { findings: [], skipped: NO_DECISIONS };
  const byLaw = lawIndex(decisions.decisions);
  const drafts: Draft[] = decisions.decisions
    .filter(
      (d) =>
        d.term === term &&
        decisionState(d, [], today, byLaw).state === 'ended' &&
        !d.laws.every((l) => l.repealed && l.repealed_by),
    )
    .map((d) => ({ ids: [d.dok_id], reason: `${d.id} is ended without a repeal date` }));
  const acts = new Map<string, { values: Set<string>; terms: Set<string> }>();
  for (const d of decisions.decisions) {
    for (const l of d.laws) {
      let act = acts.get(l.base_sfs);
      if (!act) acts.set(l.base_sfs, (act = { values: new Set(), terms: new Set() }));
      act.values.add(l.repealed ?? 'none');
      act.terms.add(d.term);
    }
  }
  for (const [base, { values, terms }] of acts) {
    // Once per act, in its earliest term.
    if (values.size < 2 || [...terms].sort()[0] !== term) continue;
    drafts.push({
      ids: [`sfs-${base.replace(':', '-')}`],
      reason: `decision files disagree on when SFS ${base} is repealed: ${[...values].sort().join(', ')}`,
    });
  }
  return found('decision-repeal-unsupported', term, drafts);
}

/** The party votes on bet evidence against the decision file's vote on the same point. */
function decisionVotesDisagree({ term, promises, decisions }: InvariantInput): RuleResult {
  if (!decisions) return { findings: [], skipped: NO_DECISIONS };
  const byDok = new Map(decisions.decisions.map((d) => [d.dok_id, d]));
  const drafts: Draft[] = [];
  for (const p of promises) {
    const wrong: string[] = [];
    for (const e of betsOf(p)) {
      const d = byDok.get(e.dok_id);
      if (!d || !e.votes || !e.vote_point) continue;
      const where = `${d.id} point ${e.vote_point.punkt}`;
      const vote = d.points.find((pt) => String(pt.punkt) === e.vote_point!.punkt)?.vote;
      if (!vote) {
        wrong.push(`${where}: the decision file has no vote`);
        continue;
      }
      if (vote.id && vote.id !== e.vote_point.votering_id.toLowerCase()) {
        wrong.push(`${where}: another votering_id`);
      }
      if (vote.about !== 'decision') wrong.push(`${where}: the file has only the motivfråga`);
      for (const [party, value] of Object.entries(e.votes)) {
        const row = vote.parties[party as keyof typeof vote.parties];
        const file =
          row &&
          partyChoice({
            parti: party,
            Ja: row[0],
            Nej: row[1],
            Avstår: row[2],
            Frånvarande: row[3],
          });
        if (file !== value) wrong.push(`${where}: ${party} ${value}, file ${file ?? 'none'}`);
      }
    }
    if (wrong.length > 0) drafts.push({ ids: [p.id], reason: listed(wrong) });
  }
  return found('decision-votes-disagree', term, drafts);
}

/**
 * Share of a riksmöte's answered yrkanden that have their points (99 % and more in 2022-2026 when
 * the matching was written): below it, the text of the betänkanden has likely changed form.
 */
export const MATCHED_YRKANDEN_FLOOR = 0.95;
/** A riksmöte with fewer answered yrkanden says nothing about the share. */
const MATCHED_YRKANDEN_MIN = 100;

/** Motion yrkanden that could not be tied to a committee point, per riksmöte of the report. */
function motionYrkandenUnmatched({ term, motions }: InvariantInput): RuleResult {
  if (!motions) return { findings: [], skipped: 'no motion files' };
  const years = new Map<string, { answered: number; missed: Map<string, number> }>();
  for (const y of motions.flatMap((m) => m.yrkanden)) {
    if (y.chamber === null || !y.report) continue;
    const rm = y.report.split(':')[0]!;
    let year = years.get(rm);
    if (!year) years.set(rm, (year = { answered: 0, missed: new Map() }));
    year.answered++;
    if (!y.points) year.missed.set(y.report, (year.missed.get(y.report) ?? 0) + 1);
  }
  const drafts: Draft[] = [];
  for (const [rm, { answered, missed }] of years) {
    const unmatched = [...missed.values()].reduce((a, b) => a + b, 0);
    const share = (answered - unmatched) / answered;
    if (answered < MATCHED_YRKANDEN_MIN || share >= MATCHED_YRKANDEN_FLOOR) continue;
    const worst = [...missed].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    drafts.push({
      ids: [rm],
      reason:
        `${answered - unmatched} of ${answered} answered yrkanden have a point ` +
        `(${(100 * share).toFixed(1)} %, under ${100 * MATCHED_YRKANDEN_FLOOR} %); unmatched in ` +
        listed(worst.map(([report, n]) => `${report} (${n})`)),
    });
  }
  return found('motion-yrkanden-unmatched', term, drafts);
}

const NO_LOCAL = 'no local data';

const placeId = (p: Place) => `${p.level}/${p.slug}`;
const meetingId = (p: Place, m: LocalMeeting) => `${placeId(p)}/${meetingFileName(m)}`;

/** A local rule: `run` gives the findings of one place. */
const localRule =
  (rule: RuleId, run: (local: LocalPlace, input: InvariantInput) => Draft[]) =>
  (input: InvariantInput): RuleResult => {
    if (!input.local) return { findings: [], skipped: NO_LOCAL };
    return found(
      rule,
      input.term,
      input.local.flatMap((l) => run(l, input)),
    );
  };

/** Every vote of a place with its id. */
const votesOf = ({ place, meetings }: LocalPlace) =>
  meetings.flatMap((m) =>
    m.items.flatMap((item) =>
      item.votes.map((vote, i) => ({
        id: `${meetingId(place, m)}#${item.paragraph}:${i + 1}`,
        vote,
      })),
    ),
  );

const rowSum = (row: readonly (number | null)[]) => row.reduce<number>((a, b) => a + (b ?? 0), 0);

/** Places whose record has no seats for the term: their votes cannot be checked. */
const unseated = ({ term, local }: InvariantInput) =>
  (local ?? []).filter((l) => !l.place.terms[term]).map((l) => placeId(l.place));

const withSeats =
  (run: (input: InvariantInput) => RuleResult) =>
  (input: InvariantInput): RuleResult => {
    const result = run(input);
    const missing = unseated(input);
    return missing.length > 0
      ? { ...result, skipped: `no seats for ${missing.join(', ')}` }
      : result;
  };

/** A party cannot cast more votes than it has seats: a substitute takes a seat, adds none. */
const localVotesOverSeats = withSeats(
  localRule('local-votes-over-seats', (l, { term }) => {
    const seats = l.place.terms[term]?.seats;
    if (!seats) return [];
    return votesOf(l).flatMap(({ id, vote }) => {
      if (vote.detail !== 'per_party') return [];
      const over = Object.entries(vote.parties)
        .filter(([code, row]) => rowSum(row) > (seats[code] ?? 0))
        .map(([code, row]) => `${code} ${rowSum(row)} of ${seats[code] ?? 0} seats`);
      return over.length > 0 ? [{ ids: [id], reason: listed(over) }] : [];
    });
  }),
);

const localVotesOverCouncil = withSeats(
  localRule('local-votes-over-council', (l, { term }) => {
    const size = l.place.terms[term]?.councilSize;
    if (size === undefined) return [];
    return votesOf(l).flatMap(({ id, vote }) => {
      const total = rowSum(vote.totals);
      return total > size
        ? [{ ids: [id], reason: `totals add up to ${total}, the council has ${size}` }]
        : [];
    });
  }),
);

/**
 * Fewer decisions and motion answers than this say nothing about a meeting: a short meeting with
 * one unread item is not a sign that its minutes are read badly.
 */
export const UNREAD_MIN_ITEMS = 3;
/** The items whose outcome the reading is judged by (docs/local-ingest.md, "Adding a place"). */
const decided = (i: LocalItem) => i.kind === 'decision' || i.kind === 'motion_answer';

const localMeetingUnread = localRule('local-meeting-unread', ({ place, meetings }) =>
  meetings.flatMap((m) => {
    const ids = [meetingId(place, m)];
    if (m.documents.length > 0 && m.items.length === 0) {
      return [{ ids, reason: 'the minutes gave no items' }];
    }
    const items = m.items.filter(decided);
    const unread = items.filter((i) => i.outcome === 'not_stated').length;
    return items.length >= UNREAD_MIN_ITEMS && unread * 2 > items.length
      ? [
          {
            ids,
            reason: `${unread} of ${items.length} decisions and motion answers are not_stated`,
          },
        ]
      : [];
  }),
);

export const PROTOCOL_LATE_DAYS = 45;

const localProtocolLate = localRule('local-protocol-late', ({ place, meetings }, { today }) =>
  meetings
    .filter((m) => m.documents.length === 0 && daysBetween(m.date, today) > PROTOCOL_LATE_DAYS)
    .map((m) => ({
      ids: [meetingId(place, m)],
      reason: `held ${m.date}, no protocol after ${PROTOCOL_LATE_DAYS} days`,
    })),
);

export const QUIET_DAYS = 90;

const localPlaceQuiet = localRule('local-place-quiet', ({ place, meetings }, { term, today }) => {
  // Councils take office on 15 October, so a term's last day is 14 October of its end year.
  if (today > `${term.slice(5)}-10-14`) return [];
  const last = meetings
    .map((m) => m.date)
    .sort()
    .at(-1);
  if (!last) return [];
  const days = daysOutsideSummer(last, today);
  return days > QUIET_DAYS
    ? [
        {
          ids: [placeId(place)],
          reason: `newest meeting ${last}, ${days} days ago not counting June to August`,
        },
      ]
    : [];
});

/** Outcomes that leave a motion open (referred back, tabled) or say nothing. */
const UNSETTLED: ReadonlySet<LocalItem['outcome']> = new Set(['referred', 'tabled', 'not_stated']);
const caseNumber = (s: string) => s.replace(/\s+/g, '').toUpperCase();

const localMotionStillOpen = localRule(
  'local-motion-still-open',
  ({ place, meetings, motions }) => {
    if (!motions) return [];
    const answers = new Map<string, string>();
    for (const m of [...meetings].sort((a, b) => a.date.localeCompare(b.date))) {
      for (const item of m.items) {
        if (item.kind !== 'motion_answer' || UNSETTLED.has(item.outcome)) continue;
        if (!item.diarienummer) continue;
        answers.set(
          caseNumber(item.diarienummer),
          `${meetingFileName(m)} § ${item.paragraph} (${item.outcome})`,
        );
      }
    }
    return motions.motions.flatMap((motion) => {
      if (motion.status !== 'open' || !motion.diarienummer) return [];
      const answer = answers.get(caseNumber(motion.diarienummer));
      return answer
        ? [
            {
              ids: [`${placeId(place)}#${motion.diarienummer}`],
              reason: `listed as open, answered ${answer}`,
            },
          ]
        : [];
    });
  },
);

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
  {
    id: 'decision-missing',
    title: 'A cited betänkande without a decision file',
    run: decisionMissing,
  },
  {
    id: 'decision-law-missing',
    title: 'A linked law that no decision lists',
    run: decisionLawMissing,
  },
  { id: 'decision-vote-missing', title: 'A voted point without a tally', run: decisionVoteMissing },
  {
    id: 'decision-repeal-unsupported',
    title: 'A repeal that decisions do not support',
    run: decisionRepealUnsupported,
  },
  {
    id: 'decision-votes-disagree',
    title: "Evidence votes that differ from the decision file's",
    run: decisionVotesDisagree,
  },
  {
    id: 'motion-yrkanden-unmatched',
    title: 'Fewer motion yrkanden matched to a point than usual',
    run: motionYrkandenUnmatched,
  },
  {
    id: 'local-votes-over-seats',
    title: 'A party with more council votes than seats',
    run: localVotesOverSeats,
  },
  {
    id: 'local-votes-over-council',
    title: 'More council votes than the council has members',
    run: localVotesOverCouncil,
  },
  {
    id: 'local-meeting-unread',
    title: 'A council meeting mostly not read',
    run: localMeetingUnread,
  },
  {
    id: 'local-protocol-late',
    title: 'A council meeting without a protocol',
    run: localProtocolLate,
  },
  { id: 'local-place-quiet', title: 'A place with no new meeting', run: localPlaceQuiet },
  {
    id: 'local-motion-still-open',
    title: 'A motion listed as open but answered in a meeting',
    run: localMotionStillOpen,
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
