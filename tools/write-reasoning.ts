/**
 * Replace the placeholder reasoning of model-set verdicts with plain Swedish.
 *   node --experimental-strip-types tools/write-reasoning.ts --run <link-run> [--term 2022-2026]
 *     [--id-prefix tido-] [--only <promise-id>] [--ids-file touched.json] [--model claude-sonnet-5-5]
 *     [--judge claude|api|fake] [--ci-api-billing] [--max-cost 15] [--concurrency 4] [--summary-out <file>]
 *     [--limit n] [--dry-run] [--pin <promise-id> --text <hand-written reasoning>] [--repin-stale]
 *     [--root <dir>] [--complete-through <date>]
 * --root overrides where `tools/out/link-runs`, `tools/out/reasoning-cache`,
 * `src/data/<term>/promises` and `tools/reasoning-pins.json` are all read/written from (default: this
 * repo), for a caller that needs them fully isolated from the real tree (hemsida-hmf2, mirroring
 * link.ts/judge-sfs.ts's `--promises-root`).
 * --judge fake (hemsida-hmf2) is the offline, no-network, no-credentials smoke-test judge
 * (`createFakeReasoningJudge` in tools/lib/write-reasoning.ts) used by `tools/riksdag-incremental.ts
 * --fake` and its own CLI tests; it is never used for a real run.
 * --judge api is billed per token (the Messages API, not the subscription login) and only runs behind
 * tools/lib/api-billing.ts's assertCiApiBilling gate (--ci-api-billing plus env BRUTNA_CI_API_BILLING=1,
 * env GITHUB_ACTIONS=true and ANTHROPIC_API_KEY all at once; see docs/riksdag-linking.md); without the
 * gate it fails before any request is sent. The prompt and output validator are identical to the
 * subscription path; only the transport/billing differs. The claude-kind cache key is UNCHANGED (it
 * must stay so, to not invalidate the existing reasoning-cache and tools/reasoning-pins.json); only
 * the api-kind key folds in the judge kind, which is still enough that the two never collide.
 * --max-cost is an overall cap for this invocation, from the real
 * cost of each response's token usage (api) or a flat estimate (claude, which has no per-token bill);
 * the run stops with status budget_exceeded, exits non-zero, and a rerun resumes from the cache.
 * --ids-file <file> restricts the run to the promise ids in that JSON array (e.g. apply-links
 * --touched-out's output).
 * --skipped-out <file> (hemsida-hmf2) writes the JSON array of promise ids, from among the ones
 * `--ids-file`/`--id-prefix`/`--only`/`--pin` selected for THIS run, that still do NOT have a usable (cached,
 * validator-passing) reasoning text once the run ends — i.e. ids still on apply-links' mechanical
 * placeholder, whether because this run gave up on them (4 rejected attempts) or never got to them
 * (budget_exceeded) or they were never attempted at all this run. A caller tracks this explicitly
 * (e.g. a committed `reasoning-pending.json`) rather than re-deriving "still placeholder" by pattern-
 * matching promise content later, which risks false positives against real, already-written reasoning
 * that happens to mention a designation for an unrelated reason.
 * A hand-corrected text is kept with --pin: it is validated, stored in the cache under the promise's
 * current prompt key and recorded with that key in tools/reasoning-pins.json (committed). Every run
 * re-applies the pins whose key still matches, so a rerun reproduces the text; once the evidence
 * changes the key changes, the pin is reported as stale and the model writes a new text.
 * After a deliberate change of the instructions (every key changes) --repin-stale re-keys the pins
 * whose evidence hash (stored in the pin) is unchanged and that still pass the validator. Pins
 * without a hash get one from the first non-dry run in which their key still matches.
 * --dry-run writes neither the pins file, the reasoning cache nor a promise file; with --pin it only
 * validates the text (and reports the counts as if it had been pinned).
 * --pin limits the whole run to the pinned promise: no other promise's text, pin or cache entry is
 * written (hemsida-cmjf), and --summary-out and --skipped-out count only that promise. It is therefore
 * rejected together with --repin-stale or an --only that names another promise.
 * A run only ever adds or updates pins: the whole file is read and written back, so pins of other
 * promises and terms are kept.
 * By default runs through the local Claude Code login (Agent SDK), refuses an API key like the other
 * claude tools; see --judge above for the billed alternative.
 * Results are cached in tools/out/reasoning-cache by hash of model, prompt version, promise and
 * evidence (plus judge kind, but only for --judge api; the default claude-kind key is unchanged from
 * before this flag existed), so a rerun only pays for promises whose evidence changed (a cached text
 * that fails the current validator is written again). Run `pnpm fmt` afterwards.
 * --summary-out <file> writes this invocation's { status, cost_usd, sent, cached, skipped } as JSON
 * (tools/lib/run-budget.ts's StepSummary), always (try/finally), so a shared CI run-budget ledger can
 * read real spend regardless of how the run ended. --ci-api-billing requires an explicit --max-cost (no
 * default), so CI can never silently fall back to an unlimited run.
 * --complete-through <date> (hemsida-5n3, code review round 1 rework) lets a reasoning text say "no
 * decision has been found in riksdagens register" through that date — the one case where an absence
 * claim becomes defensible (docs/data-model.md). It is NEVER derived from the ingest-only
 * `riksdag-<term>` freshness watermark (`src/data/freshness.json`): that watermark advances the
 * moment ingestion alone finishes, with no guarantee that link-pairs/judge-sfs ever judged anything
 * through it. The caller (tools/riksdag-incremental.ts) passes this flag explicitly, with the value
 * its OWN hold-back/revert check already validated as of the PREVIOUS run (never this run's own,
 * not-yet-validated advance — see that script's step 9 vs. its hold-back check ordering). Omitting
 * the flag falls back to the dedicated marker file on disk, `tools/lib/reasoning-completeness.ts`'s
 * `src/data/<term>/reasoning-completeness.json` — still never `freshness.json`.
 */
import { betDecisionDate } from './lib/decided-by.ts';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { loadJson, writeJson, writeJsonAtomic } from './lib/json.ts';
import { defaultCompletenessPath, loadCompleteThrough } from './lib/reasoning-completeness.ts';
import { isRiksdagEvidence, promiseSchema } from './lib/schema.ts';
import { loadSourceDates, promiseMadeOn } from './lib/source-dates.ts';
import { type StepSummary, writeStepSummary } from './lib/run-budget.ts';
import {
  betNote,
  buildReasoningPrompt,
  earlierBreak,
  createReasoningJudge,
  hasLawInForce,
  isReasoningCached,
  pinEvidenceHash,
  pinStatus,
  type Pin,
  type ReasoningJob,
  reasoningInstructions,
  reasoningJobFlags,
  reasoningKey,
  reasoningProblems,
  runReasoningJobs,
  reasoningSchema,
  type ReasoningItem,
} from './lib/write-reasoning.ts';

const scriptRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: {
    run: { type: 'string' },
    term: { type: 'string', default: '2022-2026' },
    'id-prefix': { type: 'string', default: '' },
    model: { type: 'string', default: 'claude-sonnet-5-5' },
    judge: { type: 'string', default: 'claude' },
    'ci-api-billing': { type: 'boolean', default: false },
    'max-cost': { type: 'string' },
    'ids-file': { type: 'string' },
    concurrency: { type: 'string', default: '4' },
    limit: { type: 'string' },
    only: { type: 'string' },
    pin: { type: 'string' },
    'repin-stale': { type: 'boolean', default: false },
    text: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    'summary-out': { type: 'string' },
    'skipped-out': { type: 'string' },
    root: { type: 'string' },
    'complete-through': { type: 'string' },
  },
});
// hemsida-hmf2: where `tools/out/link-runs/<run>/results.json`, `tools/out/reasoning-cache`,
// `src/data/<term>/promises` and `tools/reasoning-pins.json` are all read/written from — defaults to
// `scriptRoot` (this repo; the previous, hardcoded behaviour) but `--root <dir>` lets a caller
// (notably `tools/riksdag-incremental.ts --fake --root <scratch repo>`) run this fully isolated,
// exactly as link.ts/judge-sfs.ts's `--promises-root` already do.
const root = values.root ? resolve(values.root) : scriptRoot;
if (!values.run) throw new Error('usage: write-reasoning.ts --run <link-run> [--dry-run]');
// --max-cost has no default under --ci-api-billing: CI must always pass the shared run-budget's
// remaining() explicitly, never fall back to an unlimited run.
if (values['ci-api-billing'] && values['max-cost'] === undefined) {
  throw new Error(
    'write-reasoning.ts: --ci-api-billing requires an explicit --max-cost (no default under CI billing)',
  );
}
const maxCostUsd = values['max-cost'] !== undefined ? Number(values['max-cost']) : undefined;
if (maxCostUsd !== undefined && (!Number.isFinite(maxCostUsd) || maxCostUsd <= 0))
  throw new Error('--max-cost must be positive');

// --pin is a one-promise operation; without this a pin run went on to write model texts for every
// other selected promise (hemsida-cmjf).
if (values.pin && values.only && values.only !== values.pin)
  throw new Error(`--pin ${values.pin} and --only ${values.only} name different promises`);
if (values.pin && values['repin-stale'])
  throw new Error(
    '--repin-stale covers every selected promise, so it cannot be combined with --pin',
  );
const only = values.pin ?? values.only;

// --summary-out carries this invocation's own { status, cost_usd, sent, cached, skipped } so a shared
// CI run-budget ledger can read real spend regardless of how the run ended. The try/finally starts
// here, right after argument validation, so EVERY failure past this point (a missing/malformed --run
// results file, a bad promise file, a credential problem) still gets a summary written.
let stepSummary: StepSummary = { status: 'failed', cost_usd: 0, sent: 0, cached: 0, skipped: 0 };
try {
  await run();
} finally {
  if (values['summary-out']) writeStepSummary(resolve(values['summary-out']!), stepSummary);
}

async function run(): Promise<void> {
  type Judgement = { reason: string; stage?: 'definitive' | 'preparatory' | 'background' };
  type Row = { promise_id: string; document_id: string; judgement: Judgement };
  // Several runs may be given, comma separated (e.g. the main run and a re-link of split promises).
  const rows = values.run!.split(',').flatMap((runName) => {
    const raw = loadJson(resolve(root, 'tools/out/link-runs', runName, 'results.json')) as
      | Row[]
      | { results: Row[] };
    return Array.isArray(raw) ? raw : raw.results;
  });
  const judgementBy = new Map(rows.map((r) => [`${r.promise_id}:${r.document_id}`, r.judgement]));

  const cacheDir = resolve(root, 'tools/out/reasoning-cache');
  if (!values['dry-run']) mkdirSync(cacheDir, { recursive: true });
  const dir = resolve(root, 'src/data', values.term!, 'promises');

  // hemsida-5n3 (code review round 1 rework): NEVER the bare `riksdag-<term>` freshness watermark —
  // `ingest-riksdag.ts` advances that the moment ingestion alone finishes, with no guarantee
  // link-pairs/judge-sfs ever judged anything through it (a bare bootstrap run can set it from
  // ingestion alone). `--complete-through` (passed by `tools/riksdag-incremental.ts`, with a value
  // its own hold-back/revert check already validated as of the PREVIOUS run) is the one case where
  // "no decision has been found" is a defensible claim, the same principle `no_evidence` already
  // relies on (docs/data-model.md). Falls back to the dedicated marker file on disk when the flag is
  // omitted (a standalone/manual invocation) — still never `freshness.json`. Only this (non-
  // submission) CLI ever computes this; the user-submission path never claims completeness.
  const completeThrough =
    values['complete-through'] ?? loadCompleteThrough(defaultCompletenessPath(root, values.term!));

  interface Job {
    file: string;
    raw: object;
    prompt: string;
    instructions: string;
    key: string;
    designations: string[];
    lawInForce: boolean;
    coverage?: 'unconfirmed_full' | 'partial';
    /** An inquiry promise (type inquiry): the text is about the directive, never a law. */
    inquiry: boolean;
    /** Manifesto promise in_progress with no law linked (any type, see `ReasoningJobFlags`). */
    nonLegislative: boolean;
    manifesto: boolean;
    evidence: string;
    /** See `ReasoningJobFlags.souVerifiedFromDir`. */
    souVerifiedFromDir: boolean;
    /** The exact date `instructions` was built with via `completenessInstructions`, if any (hemsida-5n3). */
    completeThrough: string | undefined;
  }
  const REASONED_VERDICTS: readonly string[] = ['in_progress', 'fulfilled', 'partially_fulfilled'];
  const today = new Date().toISOString().slice(0, 10);
  // Restricts the run to the touched ids apply-links --touched-out wrote (a flat JSON array of ids).
  const idsFile = values['ids-file']
    ? new Set(z.array(z.string()).parse(loadJson(resolve(values['ids-file']!))))
    : undefined;
  const jobs: Job[] = [];
  const textDir = resolve(root, 'tools/out/riksdag-text');
  // Unknown (no cached XML, or no decision in it) means the text may not say when it was decided.
  const decisionDateOf = (dokId: string): string | undefined => {
    const path = resolve(textDir, `${dokId}.xml`);
    return existsSync(path) ? betDecisionDate(readFileSync(path, 'utf8')) : undefined;
  };
  const decisionsDir = resolve(root, 'src/data', values.term!, 'decisions');
  const outcomes = new Map(
    (existsSync(decisionsDir) ? readdirSync(decisionsDir) : [])
      .filter((f) => f.endsWith('.json'))
      .map((f) => loadJson(resolve(decisionsDir, f)) as { dok_id: string; outcome: string })
      .map((d) => [d.dok_id, d.outcome]),
  );
  // When each promise was made, for the level-change rule (hemsida-k75u).
  const sourceDates = loadSourceDates(root);
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    if (!file.replace(/\.json$/, '').startsWith(values['id-prefix']!)) continue;
    if (only && file !== `${only}.json`) continue;
    if (idsFile && !idsFile.has(file.replace(/\.json$/, ''))) continue;
    const rawPromise = loadJson(resolve(dir, file)) as { verdict: unknown };
    const p = promiseSchema.parse(rawPromise);
    if (p.verdict.assessedBy !== 'ai' || !REASONED_VERDICTS.includes(p.verdict.value)) continue;
    const riksdag = p.evidence.filter(isRiksdagEvidence);
    const items: ReasoningItem[] = riksdag.map((e) => ({
      kind: e.kind,
      date: e.date,
      ...(e.kind === 'bet' ? { decided: decisionDateOf(e.dok_id) } : {}),
      ...(e.in_force_unset ? { inForceUnset: true } : {}),
      title: e.title,
      relevance: e.relevance,
      // A betänkande without a judgement was added because it decides a linked proposition.
      ...(judgementBy.get(`${p.id}:${e.dok_id}`)?.stage
        ? { stage: judgementBy.get(`${p.id}:${e.dok_id}`)!.stage! }
        : e.kind === 'bet' && { stage: 'definitive' as const }),
      // A law's own evidence note lists what the law lacks; it is not content, so the writer never sees it.
      note:
        e.kind === 'bet'
          ? betNote(
              judgementBy.get(`${p.id}:${e.dok_id}`)?.reason ??
                (outcomes.get(e.dok_id) === 'filed'
                  ? ''
                  : 'Riksdagens beslut om en proposition som hör till löftet.'),
              outcomes.get(e.dok_id),
            ).trim()
          : (judgementBy.get(`${p.id}:${e.dok_id}`)?.reason ?? ''),
    }));
    const { manifesto, inquiry, nonLegislative, noAbsenceClaims, coverage, souVerifiedFromDir } =
      reasoningJobFlags(p, p.verdict.value, items);
    if (
      p.verdict.value !== 'in_progress' &&
      !items.some((i) => i.kind === (p.type === 'inquiry' ? 'dir' : 'sfs'))
    ) {
      console.warn(
        `WARNING ${file}: verdict ${p.verdict.value} but no ${p.type === 'inquiry' ? 'dir' : 'sfs'} evidence; skipped`,
      );
      continue;
    }
    const prompt = buildReasoningPrompt(
      {
        ...p,
        madeOn: promiseMadeOn(p, sourceDates),
        earlierBreak: earlierBreak(p.verdict.history),
      },
      items,
      today,
      inquiry,
    );
    // A manifesto promise backed by a law gets the same strict instructions as the Tidö ones.
    const instructions = reasoningInstructions(
      items,
      p.verdict.value,
      today,
      p.type,
      noAbsenceClaims,
      completeThrough,
    );
    jobs.push({
      file,
      raw: rawPromise,
      prompt,
      instructions,
      key: reasoningKey(values.judge!, values.model!, prompt, instructions),
      designations: riksdag.map((e) => e.designation),
      lawInForce: hasLawInForce(items, today),
      inquiry,
      manifesto,
      evidence: pinEvidenceHash(p, items),
      nonLegislative,
      coverage,
      souVerifiedFromDir,
      completeThrough,
    });
  }
  const cachePath = (k: string) => resolve(cacheDir, `${k}.json`);
  const pinsPath = resolve(root, 'tools/reasoning-pins.json');
  const pins: Record<string, Pin> = existsSync(pinsPath) ? (loadJson(pinsPath) as typeof pins) : {};
  if (values.pin) {
    const job = jobs.find((j) => j.file === `${values.pin}.json`);
    if (!job || !values.text)
      throw new Error(`--pin needs --text and a reasoned promise ${values.pin}`);
    const problems = reasoningProblems(
      values.text,
      job.designations,
      job.lawInForce,
      job.coverage,
      job.inquiry,
      job.nonLegislative,
      job.souVerifiedFromDir,
      job.completeThrough,
      job.prompt,
    );
    if (problems.length > 0) throw new Error(`pinned text rejected: ${problems.join(', ')}`);
    pins[values.pin] = { key: job.key, reasoning: values.text, evidence: job.evidence };
    if (!values['dry-run']) writeJsonAtomic(pinsPath, pins);
  }
  // Pinned texts a dry run would have put in the cache, by key.
  const dryRunTexts = new Map<string, string>();
  for (const job of jobs) {
    const id = job.file.replace(/\.json$/, '');
    const pin = pins[id];
    if (!pin) continue;
    const status = pinStatus(pin, job);
    if (status === 'fresh' && pin.evidence === undefined && !values['dry-run']) {
      // Pins written before the evidence hash existed: record it while the key still proves they are current.
      pins[id] = { ...pin, evidence: job.evidence };
      writeJsonAtomic(pinsPath, pins);
    }
    if (status === 'rekey' && values['repin-stale']) {
      // After a deliberate change of the instructions: keep the hand text if it still passes the rules.
      const problems = reasoningProblems(
        pin.reasoning,
        job.designations,
        job.lawInForce,
        job.coverage,
        job.inquiry,
        job.nonLegislative,
        job.souVerifiedFromDir,
        job.completeThrough,
        job.prompt,
      );
      if (problems.length > 0) {
        console.warn(`pin for ${id} not carried over: ${problems.join(', ')}`);
        continue;
      }
      if (!values['dry-run']) {
        pins[id] = { key: job.key, reasoning: pin.reasoning, evidence: job.evidence };
        writeJsonAtomic(pinsPath, pins);
      }
      console.log(`pin for ${id} re-keyed`);
    } else if (status !== 'fresh') {
      console.warn(`pin for ${id} is stale (evidence changed); the model writes a new text`);
      continue;
    }
    const problems = reasoningProblems(
      pin.reasoning,
      job.designations,
      job.lawInForce,
      job.coverage,
      job.inquiry,
      job.nonLegislative,
      job.souVerifiedFromDir,
      job.completeThrough,
      job.prompt,
    );
    if (problems.length > 0) throw new Error(`pin for ${id} rejected: ${problems.join(', ')}`);
    if (values['dry-run']) dryRunTexts.set(job.key, pin.reasoning);
    else writeJsonAtomic(cachePath(job.key), { reasoning: pin.reasoning });
  }
  const limit = values.limit ? Number(values.limit) : jobs.length;
  const todo = jobs.slice(0, limit);
  // A cached text that no longer passes the rules (they get stricter) is written again.
  const cachedText = (j: Job): string | undefined =>
    dryRunTexts.get(j.key) ??
    (existsSync(cachePath(j.key))
      ? reasoningSchema.parse(JSON.parse(readFileSync(cachePath(j.key), 'utf8'))).reasoning
      : undefined);
  const usable = (j: Job): boolean => isReasoningCached(cachedText(j), j);
  const uncached = todo.filter((j) => !usable(j));
  const cachedCount = todo.length - uncached.length;
  console.log(
    `${todo.length} promises, ${cachedCount} cached, ${uncached.length} to write` +
      (maxCostUsd !== undefined ? ` (max cost $${maxCostUsd})` : ''),
  );
  if (values['dry-run']) {
    // Nothing was sent or billed; a dry run never constructs a judge.
    stepSummary = {
      status: 'complete',
      cost_usd: 0,
      sent: 0,
      cached: cachedCount,
      skipped: 0,
      total: todo.length,
      remaining: uncached.length,
    };
    return;
  }
  stepSummary = {
    status: 'failed',
    cost_usd: 0,
    sent: 0,
    cached: cachedCount,
    skipped: 0,
    total: todo.length,
    remaining: uncached.length,
  };

  // Constructed only now: a dry run needs no credentials regardless of --judge. --judge api fails here,
  // before any request is sent, unless tools/lib/api-billing.ts's assertCiApiBilling gate passes;
  // --judge claude (the default) still refuses an API key exactly as before this bead.
  const reasoningJudge = createReasoningJudge(values.judge!, values.model!, process.env, {
    ciApiBilling: values['ci-api-billing']!,
  });

  const byKey = new Map(uncached.map((j) => [j.key, j]));
  const reasoningJobs: ReasoningJob[] = uncached.map((j) => ({
    key: j.key,
    model: values.model!,
    prompt: j.prompt,
    instructions: j.instructions,
    designations: j.designations,
    lawInForce: j.lawInForce,
    coverage: j.coverage,
    inquiry: j.inquiry,
    nonLegislative: j.nonLegislative,
    souVerifiedFromDir: j.souVerifiedFromDir,
    completeThrough: j.completeThrough,
  }));
  const summary = await runReasoningJobs(reasoningJobs, {
    judge: reasoningJudge,
    concurrency: Number(values.concurrency),
    maxCostUsd,
    writeCache: (key, reasoning) => {
      const job = byKey.get(key)!;
      writeJsonAtomic(cachePath(key), { reasoning });
      console.error(`${job.file}: written`);
    },
    onProgress: (done, total) => {
      if (done % 20 === 0 || done === total) console.log(`${done}/${total}`);
    },
  });
  stepSummary = {
    status: summary.status,
    cost_usd: summary.cost_usd,
    sent: summary.sent,
    cached: cachedCount,
    skipped: summary.skipped,
    total: todo.length,
    remaining: summary.total - summary.sent,
  };
  console.log(
    `${summary.status}: sent ${summary.sent}, skipped ${summary.skipped}, cost $${summary.cost_usd.toFixed(4)}`,
  );
  if (summary.error) console.error(summary.error);
  // `incomplete` (some jobs gave up, their placeholder stays) exits 0, matching the pre-existing
  // behavior: a partial run still produced usable output and is not a CI failure. `budget_exceeded`
  // is the one status the acceptance criteria require to fail the run (distinguishable, non-zero).
  if (summary.status === 'budget_exceeded') process.exitCode = 1;

  // hemsida-hmf2: `stepSummary` above reports the JUDGING outcome, but the promise files themselves
  // — what a caller like riksdag-incremental.ts actually commits — are only written in this loop. If
  // writing one throws partway (disk, a bad cached entry), some promises could be left with a stale
  // placeholder while `stepSummary` still claims `complete`/`incomplete`/`budget_exceeded`; a caller
  // reading that status would wrongly treat this run's file set as finished rather than aborting.
  let updated = 0;
  try {
    for (const job of todo) {
      if (!usable(job)) continue;
      const { reasoning } = reasoningSchema.parse(
        JSON.parse(readFileSync(cachePath(job.key), 'utf8')),
      );
      const doc = job.raw as { verdict: { reasoning: string } };
      if (doc.verdict.reasoning === reasoning) continue;
      doc.verdict.reasoning = reasoning;
      writeJson(resolve(dir, job.file), doc);
      updated++;
    }
  } catch (err) {
    stepSummary = { ...stepSummary, status: 'failed' };
    throw err;
  }
  console.log(`${updated} promise files updated`);

  // hemsida-hmf2: the authoritative "still on the placeholder" list for this invocation's own
  // `--ids-file`/`--id-prefix`/`--only` selection — a caller tracks this explicitly (e.g. a committed
  // `reasoning-pending.json`) instead of re-deriving it later by pattern-matching promise content,
  // which risks false positives against real reasoning that happens to mention a designation for an
  // unrelated reason.
  if (values['skipped-out']) {
    const skippedIds = jobs.filter((j) => !usable(j)).map((j) => j.file.replace(/\.json$/, ''));
    writeJsonAtomic(resolve(values['skipped-out']!), skippedIds);
  }
}
