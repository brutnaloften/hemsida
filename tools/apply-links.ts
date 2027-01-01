/**
 * Write evidence and verdicts from a judged link run (step 8 of docs/riksdag-linking.md).
 *   node --experimental-strip-types tools/apply-links.ts --run <name>[,<name>...] [--term 2022-2026]
 *     (several runs, comma separated: for a promise judged in more than one, the later run replaces
 *      the earlier, so give the main run first and a split re-link last)
 *     [--id-prefix tido-] [--today YYYY-MM-DD] [--dry-run]
 *     [--ids a,b] [--exclude c,d]   (only / never these promise ids, e.g. to protect hand-set verdicts)
 *     [--base-ref origin/main]      (verdict history and date are computed against this ref; falls
 *                                    back to HEAD with a message when it does not resolve)
 *     [--sfs-store tools/out/sfs-store/<term>.json --sfs-run <name | path to results.json>[,<...>]
 *      (several judge runs, comma separated, earliest first: a later run's judgement of the same
 *       promise/law replaces the earlier one)
 *      [--sfs-overrides tools/sfs-overrides.json]
 *      [--sfs-text tools/out/sfs-text]   (law texts from fetch-sfs-text: the issue date of a law
 *                                         with no in-force date, which counts on an ended term)]
 *     [--incremental [--touched-out <file>] [--refresh-sfs-notes]]
 *                                   (--refresh-sfs-notes, only with --ids: an sfs entry whose
 *                                    relevance is unchanged takes the new gap text from a corrected
 *                                    override or re-judgement; off by default because committed notes
 *                                    are often later hand rewrites, never used in CI)
 *     [--reopen-expired]            (an `expired` promise is recomputed from its pre-sweep verdict and
 *                                    written only when a law now makes it fulfilled or
 *                                    partially_fulfilled; see preExpiryVerdict)
 * Outside SFS judgements (`judge-sfs --outside-laws`) that say a law delivers link the law's own
 * proposition first (withOutsideLawPairs), so a budget-bill law reaches the promise. A law that cites
 * several propositions links only its budget bills and the propositions a link run judged on topic;
 * the others are listed, and --outside-props-out <file> writes them as an eval-pairs file for
 * `pnpm link-pairs`, whose run then goes in --run.
 * Hand-set relevance and notes (tools/relevance-overrides.json) win over the runs' judgements.
 * Budget promises are never touched, and a fulfilled / partially_fulfilled verdict is only recomputed
 * for legislative promises (with SFS input) and inquiry promises; elsewhere it is kept.
 * A run that would lower a fulfilled / partially_fulfilled verdict keeps it and lists it, unless
 * --allow-downgrade is given (runs only cover part of a term, so a missing judgement is not proof).
 * --incremental: for use in CI, where only this run's judgements exist (earlier link-runs and
 * sfs-judge-runs are local, gitignored artifacts not available there). The promise file's own
 * committed evidence is treated as an already-judged baseline, so a run that only covers part of a
 * term adds to that baseline instead of recomputing from (and so only reflecting) itself: existing
 * evidence is never removed, and never downgraded in confidence or relevance (see
 * tools/lib/apply-links.ts, `applyLinksIncremental`). Only promises with at least one proposed pair
 * in the given runs, or a law judgement in the given --sfs-run results, are touched; every other
 * promise's file is left byte-identical. Mutually exclusive with
 * --allow-downgrade (a plain error, since the point of --incremental is that nothing is ever lowered).
 * --touched-out <file>: with --incremental, write the ids of every promise this run actually changed
 * to <file> as a JSON array (for a later CI step that re-writes reasoning for just those promises).
 * --extra-docs <file>: a JSON array of documents (the riksdag store's shape) to use for the ids the
 * store does not hold: CI's store only has the documents of the run's own window.
 * Without --sfs-store and --sfs-run no SFS evidence is written and no fulfilled verdict is set.
 * Rules and limits: tools/lib/apply-links.ts. Run `pnpm fmt` afterwards.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  applyLinks,
  applyLinksIncremental,
  applySfsPropCaps,
  decidedAfterTerm,
  decidedBetsFor,
  isDowngrade,
  keptReasoningRemovals,
  mergeRunPairs,
  mergeUnderKeptVerdict,
  orphanedBetCandidates,
  mergeSfsResults,
  outsidePropsForJudging,
  rebaseVerdict,
  selectedId,
  sfsJudgements,
  preExpiryVerdict,
  REOPENS_EXPIRED,
  withOutsideLawPairs,
  type JudgedPair,
  type OutsideUnjudgedProp,
  type SfsInput,
  type SfsOverride,
  sfsPropCapsSchema,
  type StoreDocument,
} from './lib/apply-links.ts';
import { dirOverridesSchema } from './lib/dir-overrides.ts';
import { issuedDatesOfUndated } from './lib/sfs-law-text.ts';
import {
  documentDateOverridesSchema,
  linkLabelOverridesSchema,
  relevanceOverridesSchema,
  withDocumentDates,
  withEvidenceDates,
  withLabelOverrides,
} from './lib/link-overrides.ts';
import { blockedDokIds, loadVerdictHistory } from './lib/data-review/history.ts';
import { CONFIDENCES } from './lib/link/config.ts';
import { addDecisions, isBetDecided } from './lib/decided-by.ts';
import { SFS_JUDGE_TEMPLATE_VERSION, SFS_RECHECK_TEMPLATE_VERSION } from './lib/sfs-judge.ts';
import {
  applySfsPropCorrections,
  applySfsSupplements,
  sfsPropCorrectionsSchema,
  sfsSupplementsSchema,
  type SfsStore,
} from './lib/sfs-register.ts';
import { loadJson, writeJson } from './lib/json.ts';
import { defaultStorePath } from './lib/riksdag-ingest.ts';
import {
  isRiksdagEvidence,
  promiseSchema,
  verdictSchema,
  type PromiseRecord,
} from './lib/schema.ts';
import { rejectedCandidatesFileSchema } from '../src/schema/rejected.ts';

const { values } = parseArgs({
  options: {
    // Repository root; only the end-to-end test points it at a temporary tree.
    root: { type: 'string', default: resolve(dirname(fileURLToPath(import.meta.url)), '..') },
    run: { type: 'string' },
    term: { type: 'string', default: '2022-2026' },
    'id-prefix': { type: 'string', default: '' },
    today: { type: 'string', default: new Date().toISOString().slice(0, 10) },
    'dry-run': { type: 'boolean', default: false },
    list: { type: 'boolean', default: false },
    ids: { type: 'string' },
    exclude: { type: 'string' },
    'allow-downgrade': { type: 'boolean', default: false },
    'base-ref': { type: 'string', default: 'origin/main' },
    'sfs-store': { type: 'string' },
    'sfs-run': { type: 'string' },
    'sfs-overrides': { type: 'string' },
    incremental: { type: 'boolean', default: false },
    'touched-out': { type: 'string' },
    'reopen-expired': { type: 'boolean', default: false },
    'outside-props-out': { type: 'string' },
    'extra-docs': { type: 'string' },
    'refresh-sfs-notes': { type: 'boolean', default: false },
    'sfs-text': { type: 'string' },
  },
});
const root = resolve(values.root!);
if (!values.run) throw new Error('usage: apply-links.ts --run <name> [--dry-run]');
if (values.incremental && values['allow-downgrade']) {
  throw new Error('--incremental and --allow-downgrade are mutually exclusive');
}
if (values['refresh-sfs-notes'] && !(values.incremental && values.ids)) {
  throw new Error('--refresh-sfs-notes needs --incremental and --ids');
}
if (values['touched-out'] && !values.incremental) {
  throw new Error('--touched-out only makes sense with --incremental');
}

type ResultRow = {
  promise_id: string;
  document_id: string;
  judgement: Omit<JudgedPair, 'promise_id' | 'document_id' | 'proposed'> & { reason?: string };
  proposed: boolean;
};
// Several runs may be given, comma separated (the main run, then a re-link of split promises). For a
// promise judged in more than one run the LATER run replaces the earlier one completely, so applying
// them one after another with separate invocations no longer flip-flops.
// Judge `contradicts` labels checked by hand and found off topic: not written, and removed if an earlier run wrote them (reasons in the file).
const contradictsOverrides = loadJson(resolve(root, 'tools/contradicts-overrides.json')) as Record<
  string,
  string
>;
const runPairs: JudgedPair[][] = [];
// --incremental: the confidence of the baseline pairs synthesized from committed evidence (see
// applyLinksIncremental) is the LOWEST min_confidence threshold across all given runs — the most
// conservative choice when several are given (CI gives exactly one).
let incrementalMinConfidence: (typeof CONFIDENCES)[number] = 'high';
for (const run of values.run.split(',')) {
  const results = loadJson(resolve(root, 'tools/out/link-runs', run, 'results.json')) as
    | ResultRow[]
    | { results?: ResultRow[] };
  // `proposed` in results.json only covers the config's accept_labels (match, partial). A `contradicts`
  // judgement is shown as "Motverkar" evidence next to other evidence, at the same minimum confidence.
  const manifest = loadJson(resolve(root, 'tools/out/link-runs', run, 'manifest.json')) as {
    config: { thresholds: { min_confidence: (typeof CONFIDENCES)[number] } };
  };
  if (
    CONFIDENCES.indexOf(manifest.config.thresholds.min_confidence) <
    CONFIDENCES.indexOf(incrementalMinConfidence)
  ) {
    incrementalMinConfidence = manifest.config.thresholds.min_confidence;
  }
  const minConfidence = CONFIDENCES.indexOf(manifest.config.thresholds.min_confidence);
  const rows = Array.isArray(results) ? results : (results.results ?? []);
  runPairs.push(
    rows.map((r) => ({
      promise_id: r.promise_id,
      document_id: r.document_id,
      label: r.judgement.label,
      notContradiction: !!contradictsOverrides[`${r.promise_id}::${r.document_id}`],
      stage: r.judgement.stage,
      confidence: r.judgement.confidence,
      reason: r.judgement.reason,
      proposed:
        r.proposed ||
        (r.judgement.label === 'contradicts' &&
          CONFIDENCES.indexOf(r.judgement.confidence) >= minConfidence),
    })),
  );
}
// Hand-read judgements (tools/link-label-overrides.json) replace or add a pair before any rule runs.
const labelOverridesFile = resolve(root, 'tools/link-label-overrides.json');
let pairsBy = withLabelOverrides(
  mergeRunPairs(runPairs),
  existsSync(labelOverridesFile)
    ? linkLabelOverridesSchema.parse(loadJson(labelOverridesFile))
    : [],
);

const store = loadJson(defaultStorePath(root, values.term!)) as {
  documents: Record<string, StoreDocument>;
};
if (values['extra-docs']) {
  for (const d of loadJson(resolve(values['extra-docs'])) as StoreDocument[]) {
    store.documents[d.dok_id] ??= d;
  }
}
// Register dates known to be wrong (SOUs dated 1 January of the next year) are corrected here, so
// evidence dates, the timeline and the date-based verdict rules use the real date.
const dateOverridesFile = resolve(root, 'tools/document-date-overrides.json');
const dateOverrides = existsSync(dateOverridesFile)
  ? documentDateOverridesSchema.parse(loadJson(dateOverridesFile))
  : [];
const docs = withDocumentDates(
  new Map(
    Object.values(store.documents).map((d) => [d.dok_id, { ...d, text: d.text?.slice(0, 600) }]),
  ),
  dateOverrides,
);

// prop -> deciding betänkanden, from the betänkanden's own references in the fetched XML. Also,
// which of those betänkanden have an actual recorded decision (hemsida-itie): the "Riksdagen har
// fattat beslut" claim must not be made for a betänkande that is still only planned.
const decidedBy = new Map<string, string[]>();
const decidedBets = new Set<string>();
// Tri-state, unlike `decidedBets` above: present (true OR false) only when this bet's XML was
// actually fetched; ABSENT means "unknown", never collapsed to `false` (hemsida-bss6.9 review round
// 1 -- a missing/not-yet-fetched cache must never be read as "confirmed not decided", or a
// verdict-history entry correctly recorded as `decided_at_rejection: true` would wrongly look
// expired just because this particular run's cache happens to be empty).
const betDecidedKnown = new Map<string, boolean>();
const textDir = resolve(root, 'tools/out/riksdag-text');
for (const d of Object.values(store.documents)) {
  if (d.doktyp !== 'bet') continue;
  try {
    const xml = readFileSync(resolve(textDir, `${d.dok_id}.xml`), 'utf-8');
    addDecisions(decidedBy, d.dok_id, xml);
    const decided = isBetDecided(xml);
    betDecidedKnown.set(d.dok_id, decided);
    if (decided) decidedBets.add(d.dok_id);
  } catch (e) {
    // no fetched XML for this document: no decision link from it, and its live status stays
    // UNKNOWN in `betDecidedKnown` (not set at all -- see that map's own comment).
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
}

// Verdict history (hemsida-bss6.9): a reviewer-revert entry means one or more (promise, dok_id)
// pairs were already proposed and rejected TOGETHER (whole-entry expiry, `blockedDokIds`'s own doc
// comment). Every dok_id still blocked is merged below into the SAME `rejected` set
// `rejected-candidates.json` already feeds `applyLinks`/`applyLinksIncremental` with --
// `rejected.has(...)` already gates every path that can add evidence: a judged pair directly, a
// proposition's deciding bet via `decidedBy`, and an SFS law via `sfs.byProp`/`deliversLaw` (see
// `tools/lib/apply-links.ts`) -- so a history-blocked document can never slip back in through any
// of those paths, not just a direct judged pair.
const verdictHistory = loadVerdictHistory(root, values.term!);
function currentlyDecidedOf(dokId: string): boolean | undefined {
  return betDecidedKnown.get(dokId);
}

// SFS: laws reached through propositions plus the judge's coverage per (promise, law).
let sfs: SfsInput | undefined;
// Propositions of multi-proposition outside laws that no link run has judged (hemsida-iliq).
const outsideUnjudged: OutsideUnjudgedProp[] = [];
// Promises the given SFS runs judged a law for (hemsida-pur9): with --incremental they are processed
// even when the link runs have no pair for them, so a new law judgement is not skipped.
const sfsJudgedPromiseIds = new Set<string>();
if (!!values['sfs-store'] !== !!values['sfs-run']) {
  throw new Error('--sfs-store and --sfs-run go together');
}
if (values['sfs-store']) {
  // Laws the register gives no Förarbeten are added here too, so an older store has them.
  const supplementsFile = resolve(root, 'tools/sfs-supplements.json');
  const sfsStore = applySfsSupplements(
    loadJson(resolve(values['sfs-store'])) as SfsStore,
    existsSync(supplementsFile) ? sfsSupplementsSchema.parse(loadJson(supplementsFile)) : {},
    docs,
  );
  // Several runs, comma separated, earliest first: a later run's judgement of the same
  // (promise, law) replaces the earlier one.
  const sfsResults = mergeSfsResults(
    values['sfs-run']!.split(',')
      .map((r) => r.trim())
      .filter(Boolean)
      .map((runArg) => {
        const runPath = runArg.endsWith('.json')
          ? resolve(runArg)
          : resolve(root, 'tools/out/sfs-judge-runs', runArg, 'results.json');
        return (loadJson(runPath) as { results: Parameters<typeof sfsJudgements>[0] }).results;
      }),
  );
  // `id` is `<promise_id>::<sfs-key>`, the same key `sfsJudgements` reads.
  for (const r of sfsResults as readonly { id: string }[])
    sfsJudgedPromiseIds.add(r.id.split('::')[0]!);
  const overrides = loadJson(
    values['sfs-overrides']
      ? resolve(values['sfs-overrides'])
      : resolve(root, 'tools/sfs-overrides.json'),
  ) as Record<string, SfsOverride>;
  const stale = (sfsResults as readonly { label: string; template_version?: string }[]).filter(
    (r) =>
      (r.label === 'full' || r.label === 'partial' || r.label === 'weaker') &&
      r.template_version !== SFS_JUDGE_TEMPLATE_VERSION &&
      r.template_version !== SFS_RECHECK_TEMPLATE_VERSION,
  );
  if (stale.length > 0) {
    console.warn(
      `warning: ${stale.length} full/partial/weaker judgements come from an older template version`,
    );
  }
  // Laws whose Förarbeten cite the wrong proposition are reached through the real one too.
  const correctionsFile = resolve(root, 'tools/sfs-prop-corrections.json');
  const corrections = existsSync(correctionsFile)
    ? sfsPropCorrectionsSchema.parse(loadJson(correctionsFile))
    : {};
  const byProp = applySfsPropCorrections(sfsStore, corrections);
  // A ceiling on the laws of a hand-read proposition whose law is not issued yet (hemsida-7mch).
  const capsFile = resolve(root, 'tools/sfs-prop-caps.json');
  const caps = existsSync(capsFile) ? sfsPropCapsSchema.parse(loadJson(capsFile)) : {};
  // Issue dates of undated laws, from their cached text: on an ended term such a law counts from
  // the day it was issued (hemsida-29jr). Without the text it stays undated.
  const sfsTextDir = resolve(values['sfs-text'] ?? resolve(root, 'tools/out/sfs-text'));
  const issued = issuedDatesOfUndated(sfsStore.laws, (key) => {
    const file = resolve(sfsTextDir, `${key}.txt`);
    return existsSync(file) ? readFileSync(file, 'utf8') : null;
  });
  sfs = {
    laws: Object.fromEntries(
      Object.entries(sfsStore.laws).map(([key, law]) => [
        key,
        issued[key] ? { ...law, issued: issued[key] } : law,
      ]),
    ),
    byProp,
    judgements: applySfsPropCaps(
      sfsJudgements(sfsResults, overrides),
      byProp,
      caps,
      new Set(Object.keys(overrides)),
    ),
  };
  // Laws judged from the law side (judge-sfs --outside-laws) link their own proposition.
  const outside = (
    sfsResults as unknown as readonly {
      id: string;
      promise_id: string;
      sfs: string;
      outside?: boolean;
      prop_ids?: string[];
    }[]
  ).filter((r) => {
    // A law the next term's Riksdag decided links nothing (see decidedAfterTerm).
    const law = sfsStore.laws[r.id.split('::')[1]!];
    return r.outside && !(law && decidedAfterTerm(law, values.term!));
  });
  if (outside.length > 0) {
    pairsBy = withOutsideLawPairs(pairsBy, outside, sfs.judgements, {
      docs,
      unjudged: outsideUnjudged,
    });
  }
}

// Committed rejection list (src/data/<term>/rejected-candidates.json, shared with the candidate search):
// pairs reviewed and rejected, or hand-removed from a promise, never become evidence again.
const rejectedFile = resolve(root, 'src/data', values.term!, 'rejected-candidates.json');
const rejectedBy = new Map<string, Set<string>>();
for (const row of existsSync(rejectedFile)
  ? rejectedCandidatesFileSchema.parse(loadJson(rejectedFile))
  : []) {
  if (!rejectedBy.has(row.promise_id)) rejectedBy.set(row.promise_id, new Set());
  rejectedBy.get(row.promise_id)!.add(row.dok_id);
}
// Merge in every dok_id the verdict history still blocks (hemsida-bss6.9 AC2/AC3): same `rejected`
// set as above, so every path in `tools/lib/apply-links.ts` that can add evidence respects it.
for (const id of new Set(verdictHistory.entries.map((e) => e.id))) {
  const blocked = blockedDokIds(verdictHistory, id, { currentlyDecidedOf });
  if (blocked.size === 0) continue;
  const set = rejectedBy.get(id) ?? new Set<string>();
  for (const dokId of blocked) set.add(dokId);
  rejectedBy.set(id, set);
}

// Hand-confirmed directives for inquiry promises (docs/sfs-verdict-review.md, "Hand-confirmed directives").
const dirOverridesFile = resolve(root, 'tools/dir-overrides.json');
const dirOverrides = existsSync(dirOverridesFile)
  ? dirOverridesSchema.parse(loadJson(dirOverridesFile))
  : [];

// Hand-set relevance and notes on single evidence entries, so a rerun reproduces them.
const relevanceOverridesFile = resolve(root, 'tools/relevance-overrides.json');
const relevanceOverrides = existsSync(relevanceOverridesFile)
  ? relevanceOverridesSchema.parse(loadJson(relevanceOverridesFile))
  : {};

const dir = resolve(root, 'src/data', values.term!, 'promises');
const csv = (v?: string) => new Set((v ?? '').split(',').filter(Boolean));
const only = csv(values.ids);
const exclude = csv(values.exclude);
const knownIds = new Set(readdirSync(dir).map((f) => f.replace(/\.json$/, '')));
for (const [flag, ids] of [
  ['--ids', only],
  ['--exclude', exclude],
] as const) {
  const unknown = [...ids].filter((id) => !knownIds.has(id));
  if (unknown.length > 0) {
    console.warn(`warning: ${flag} names unknown promise ids: ${unknown.join(', ')}`);
  }
}

// Verdict history and date are computed against the base ref, not the working tree.
const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
let baseRef = values['base-ref']!;
try {
  git('rev-parse', '--verify', `${baseRef}^{commit}`);
} catch {
  console.warn(`warning: base ref ${baseRef} not found, using HEAD for verdict history`);
  baseRef = 'HEAD';
}
const baseVerdict = (file: string) => {
  let text: string;
  try {
    text = git('show', `${baseRef}:src/data/${values.term}/promises/${file}`);
  } catch {
    return null; // not on the base (new promise)
  }
  try {
    // Only the verdict block matters; the rest of the file may not match today's schema.
    return verdictSchema.parse((JSON.parse(text) as { verdict?: unknown }).verdict);
  } catch (e) {
    console.warn(
      `warning: ${file} on ${baseRef} has no parsable verdict (${(e as Error).message.split('\n')[0]}), keeping the computed verdict`,
    );
    return null;
  }
};
const kept: string[] = [];
const staleReasoning: string[] = [];
const touched: string[] = [];
let changed = 0;
const counts: Record<string, number> = {};
const fulfilledRows: string[] = [];
let entries = 0;
// The selected promises as committed and as this run leaves them, for the orphaned betänkande report.
const selected = readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .map((f) => f.replace(/\.json$/, ''))
  .filter((id) => id.startsWith(values['id-prefix']!) && selectedId(id, only, exclude))
  // A file this run never processes may be invalid; it is left out of the report, not an error.
  .flatMap((id) => {
    const p = promiseSchema.safeParse(loadJson(resolve(dir, `${id}.json`)));
    return p.success ? [p.data] : [];
  });
const evidenceAfter = new Map<string, PromiseRecord['evidence']>();
for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
  const id = file.replace(/\.json$/, '');
  if (!id.startsWith(values['id-prefix']!) || !selectedId(id, only, exclude)) continue;
  // --incremental only touches promises this run actually has a real, proposed, non-no_match pair
  // for, or a law judgement from the given SFS runs (hemsida-pur9: before, a promise with a new SFS
  // judgement but no link pair was skipped); a promise mentioned only via no_match/not-proposed pairs
  // (candidates the judge rejected) must stay byte-identical, not get rewritten by reconciliation
  // activity alone. Its committed evidence is the baseline, so no pairs at all is safe there. A full
  // (non-incremental) run still needs pairs: it rebuilds evidence from them, and none would drop it.
  const runPairsFor = pairsBy.get(id);
  if (values.incremental) {
    const hasPair = (runPairsFor ?? []).some((p) => p.proposed && p.label !== 'no_match');
    if (!hasPair && !sfsJudgedPromiseIds.has(id)) continue;
  } else if (!runPairsFor) continue;
  const pairs = runPairsFor ?? [];
  const raw = loadJson(resolve(dir, file));
  const parsed = promiseSchema.parse(raw);
  // Evidence written before a date override existed gets the corrected date even when nothing else
  // about the promise changes.
  const datedEvidence = withEvidenceDates(parsed.evidence, dateOverrides);
  // --reopen-expired: judge an expired promise against the verdict the term-end sweep replaced.
  const reopen = values['reopen-expired'] && parsed.verdict.value === 'expired';
  const promise = {
    ...parsed,
    evidence: [...datedEvidence],
    verdict: reopen ? preExpiryVerdict(parsed.verdict) : parsed.verdict,
  };
  const promiseDecidedBets = decidedBetsFor(promise, decidedBets, (dokId) =>
    betDecidedKnown.has(dokId),
  );
  let applied = values.incremental
    ? applyLinksIncremental(
        promise,
        pairs,
        docs,
        values.today!,
        decidedBy,
        sfs,
        rejectedBy.get(id) ?? new Set(),
        dirOverrides,
        incrementalMinConfidence,
        promiseDecidedBets,
        { refreshSfsNotes: values['refresh-sfs-notes'], relevanceOverrides },
      )
    : applyLinks(
        promise,
        pairs,
        docs,
        values.today!,
        decidedBy,
        sfs,
        rejectedBy.get(id) ?? new Set(),
        dirOverrides,
        promiseDecidedBets,
        relevanceOverrides,
      );
  if (!applied && datedEvidence !== parsed.evidence && !reopen)
    applied = { evidence: promise.evidence, verdict: promise.verdict };
  if (!applied) continue;
  if (reopen && !REOPENS_EXPIRED.has(applied.verdict.value)) continue;
  if (!values['allow-downgrade'] && isDowngrade(promise.verdict.value, applied.verdict.value)) {
    // The guard protects only the VERDICT from regressing; genuinely new documents this run found are
    // still merged in additively (hemsida-jbi5), and committed entries now on the rejection list go
    // (hemsida-7fln). See `mergeUnderKeptVerdict`.
    const merged = mergeUnderKeptVerdict(promise, applied, rejectedBy.get(id) ?? new Set());
    const change = merged
      ? [
          merged.added.length > 0 ? `+${merged.added.length} new documents merged` : '',
          merged.removed.length > 0 ? `-${merged.removed.length} rejected documents dropped` : '',
        ]
          .filter(Boolean)
          .join(', ')
      : '';
    kept.push(
      `${id}: ${promise.verdict.value} -> ${applied.verdict.value}${change ? ` (verdict kept; ${change})` : ''}`,
    );
    if (!merged) continue;
    const check = promiseSchema.safeParse({ ...(raw as object), ...merged.applied });
    if (!check.success) {
      // Dropping a rejected entry left the kept verdict without the evidence it needs: the verdict
      // has to be reassessed (e.g. with --allow-downgrade), not silently kept on missing evidence.
      console.warn(
        `warning: ${id}: kept ${promise.verdict.value} verdict no longer validates after the merge, file left unchanged: ${check.error.issues[0]?.message ?? ''}`,
      );
      continue;
    }
    applied = merged.applied;
  }
  const { later, ...written } = applied;
  const verdict = rebaseVerdict(written.verdict, baseVerdict(file), values.today!);
  const next = promiseSchema.parse({ ...(raw as object), ...written, verdict });
  changed++;
  touched.push(id);
  const stale = keptReasoningRemovals(parsed, next);
  if (stale) {
    const named = stale.named.length > 0 ? `; the text names ${stale.named.join(', ')}` : '';
    staleReasoning.push(
      `${id} (${next.verdict.value}): removed ${stale.removed.join(', ')}${named}`,
    );
  }
  entries += applied.evidence.length - promise.evidence.length;
  if (values.list) {
    console.log(`${id}: ${next.verdict.value}${later ? ' [later doc]' : ''}`);
    if (later) {
      for (const e of next.evidence.filter(isRiksdagEvidence)) {
        console.log(`    ${e.date} ${e.designation} ${e.relevance} ${e.title.slice(0, 100)}`);
      }
    }
  }
  if (values['dry-run']) {
    // What the write would change in the evidence list, so a dry run shows the diff per promise.
    const before = new Set(promise.evidence.filter(isRiksdagEvidence).map((e) => e.dok_id));
    const after = new Set(next.evidence.filter(isRiksdagEvidence).map((e) => e.dok_id));
    const diff = [
      ...[...after].filter((d) => !before.has(d)).map((d) => `+${d}`),
      ...[...before].filter((d) => !after.has(d)).map((d) => `-${d}`),
    ];
    console.log(
      `${id}: ${promise.verdict.value} -> ${next.verdict.value}${diff.length ? ` (${diff.join(' ')})` : ''}`,
    );
  }
  counts[next.verdict.value] = (counts[next.verdict.value] ?? 0) + 1;
  if (next.verdict.value === 'fulfilled' && next.verdict.value !== promise.verdict.value) {
    const laws = next.evidence
      .filter(isRiksdagEvidence)
      .filter((e) => e.kind === 'sfs')
      .map((e) => {
        const j = sfs?.judgements.get(`${id}::${e.dok_id}`);
        return `${e.designation} ${e.relevance}${j ? ` ${j.confidence}` : ''}`;
      });
    fulfilledRows.push(`| ${id} | ${laws.join('; ')} |`);
  }
  evidenceAfter.set(id, next.evidence);
  if (!values['dry-run']) writeJson(resolve(dir, file), next);
}
console.log(
  `${values['dry-run'] ? '[dry-run] ' : ''}${changed} promises changed (${Object.entries(counts)
    .map(([v, n]) => `${n} ${v}`)
    .join(', ')}), ${entries} evidence entries`,
);
if (kept.length > 0) {
  const hint = values.incremental
    ? '--incremental never applies a downgrade (and rejects --allow-downgrade outright)'
    : 'pass --allow-downgrade to apply';
  console.warn(
    `\nKept ${kept.length} fulfilled / partially_fulfilled verdicts that these runs would lower (${hint}); a line's parenthesis says what still changed:\n${kept.join('\n')}`,
  );
}
if (staleReasoning.length > 0) {
  console.warn(
    `\n${staleReasoning.length} verdicts keep their reasoning although evidence was removed, so the text may rest on documents that are gone. Check each: write-reasoning.ts --only <id> rewrites in_progress, fulfilled and partially_fulfilled, others are edited by hand:\n${staleReasoning.join('\n')}`,
  );
}
if (fulfilledRows.length > 0) {
  console.log(`\nFulfilled (law, relevance, judge confidence):\n| promise | laws |\n| --- | --- |`);
  console.log(fulfilledRows.join('\n'));
}
// Label overrides count as one more run.
const everyRun = [...runPairs, [...pairsBy.values()].flat()];
const orphans = selected.flatMap((p) =>
  orphanedBetCandidates(p, evidenceAfter.get(p.id) ?? p.evidence, {
    docs,
    decidedBy,
    runs: everyRun,
    rejected: rejectedBy.get(p.id),
    relevanceOverrides,
  }).map((o) => `${p.id} ${o.bet} (decided ${o.prop})`),
);
if (orphans.length > 0) {
  console.warn(
    `\n${orphans.length} betänkanden decide a dropped proposition and no run passed accepts them (nothing removed; check each and remove by hand through rejected-candidates.json):\n${orphans.join('\n')}`,
  );
}
// Without --sfs-store a fulfilled / partially_fulfilled law verdict cannot be recomputed, so
// `applyLinks` leaves the whole promise alone, a rejected law included. Say so instead of dropping
// evidence the kept verdict rests on.
const stillCited = selected.flatMap((p) =>
  (evidenceAfter.get(p.id) ?? p.evidence)
    .filter(isRiksdagEvidence)
    .filter((e) => rejectedBy.get(p.id)?.has(e.dok_id))
    .map((e) => `${p.id} ${e.dok_id}`),
);
if (stillCited.length > 0) {
  console.warn(
    `\n${stillCited.length} evidence entries are rejected or blocked for their promise but still cited (nothing removed; ${sfs ? 'check by hand' : 'rerun with --sfs-store and --sfs-run, or check by hand'}):\n${stillCited.join('\n')}`,
  );
}
if (values['touched-out']) writeJson(resolve(values['touched-out']), touched.slice().sort());
// Only the selected promises (--id-prefix, --ids, --exclude) are reported, and no pair that is
// already rejected (it could never become evidence whatever the link judge says).
const unjudgedSelected = outsideUnjudged.filter(
  (u) =>
    u.promise_id.startsWith(values['id-prefix']!) &&
    selectedId(u.promise_id, only, exclude) &&
    !rejectedBy.get(u.promise_id)?.has(u.document_id),
);
if (unjudgedSelected.length > 0) {
  console.warn(
    `\n${unjudgedSelected.length} propositions of laws that cite several propositions were not linked from the law side, because no link run judged them (judge them with --outside-props-out and pnpm link-pairs):\n${unjudgedSelected.map((u) => `${u.promise_id} ${u.document_id} (${u.sfs_id.split('::')[1]})`).join('\n')}`,
  );
}
if (values['outside-props-out']) {
  const promises = new Map(
    [...new Set(unjudgedSelected.map((u) => u.promise_id))].map((id) => [
      id,
      promiseSchema.parse(loadJson(resolve(dir, `${id}.json`))),
    ]),
  );
  const file = outsidePropsForJudging(values.term!, unjudgedSelected, promises, docs);
  const missing = unjudgedSelected.filter(
    (u) => !file.pairs.some((p) => p.id === `${u.promise_id}::${u.document_id}`),
  );
  if (missing.length > 0) {
    console.warn(
      `warning: ${missing.length} unjudged propositions are not in the store and were left out of --outside-props-out: ${missing.map((u) => `${u.promise_id}::${u.document_id}`).join(', ')}`,
    );
  }
  writeJson(resolve(values['outside-props-out']), file);
}
