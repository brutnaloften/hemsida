/**
 * Coverage judge for (promise, law) pairs (hemsida-d8i.3): does the enacted law implement the whole
 * commitment, only part of it, a clearly weaker form, or none of it?
 *   node --experimental-strip-types tools/judge-sfs.ts [--term 2022-2026] [--id-prefix tido-]
 *     [--only <promise-id>] [--ids a,b,c] [--since YYYY-MM-DD] [--laws k1,k2] [--limit n] [--name <run>]
 *     [--model claude-sonnet-5-5] [--judge claude|api|fake] [--concurrency 4] [--max-cost 15]
 *     [--out-dir tools/out] [--dry-run] [--pairs-from <results.json> [--labels full,partial]]
 *     [--ci-api-billing] [--summary-out <file>] [--promises-root <dir>]
 * --promises-root overrides where `src/data/<term>/promises` is read from (default: this repo), for
 * a caller that needs it fully isolated from the real tree (hemsida-4np.21.8).
 * --summary-out <file> writes this invocation's own { status, cost_usd, sent, cached, skipped } as JSON
 * (tools/lib/run-budget.ts's StepSummary), always (try/finally), so a shared CI budget ledger can read
 * real spend regardless of how the run ended. --max-cost has NO default when --ci-api-billing is also
 * passed: it must be given explicitly (the shared ledger's remaining()), so CI can never silently fall
 * back to this tool's own default of 15.
 * --since restricts pairs to laws reached through a proposition dated on/after it (for CI, where only
 * this run's newly-ingested propositions should be judged); it composes with --ids and --id-prefix.
 * --laws <sfs keys> (hemsida-8acj) also plans, for every legislative promise of the term regardless of
 * --ids and --since, the pairs whose law is one of these store keys (`sfs-YYYY-N`): CI passes the laws
 * newly issued since its last merged run, so a law for a proposition linked in an earlier run is
 * still judged. `--ids ''` selects no promise, so `--laws` alone decides what is planned.
 * --judge api is billed per token (the Messages API, not the subscription login) and only runs when
 * tools/lib/api-billing.ts's assertCiApiBilling gate passes: --ci-api-billing, env
 * BRUTNA_CI_API_BILLING=1, env GITHUB_ACTIONS=true and ANTHROPIC_API_KEY all at once — see
 * docs/riksdag-linking.md. --judge api without the gate fails before any request is sent; a --dry-run
 * never calls the judge, so it needs no credentials regardless of --judge.
 * --max-cost is an OVERALL cap per run name: spend of earlier calls is read from manifest.json (written
 * after every request, so a crash loses nothing) and subtracted. --pairs-from re-judges only pairs the
 * earlier results.json labelled --labels (default full,partial) or never judged, plus none/weaker pairs
 * whose earlier result is from another template version (a changed template changes the input); the
 * rest keep their earlier result. Each prompt includes the law's
 * own lagtext/författningskommentar from the proposition text when it can be found.
 * --outside-laws budget|unlinked|all-outside|all [--min-hits N] plans pairs for laws the linked
 * propositions never reach instead (hemsida-nha5): the laws of budget/ändringsbudget bills and/or of
 * propositions no promise links, proposed by keyword from the law's own text in tools/out/sfs-text
 * (tools/fetch-sfs-text.ts first), for every legislative promise not already fulfilled; the prompt
 * carries that text. Results are marked `outside`, and apply-links links the law's proposition when
 * the law delivers (docs/riksdag-linking.md, "Laws outside linked propositions").
 * --related-laws plans pairs for laws a promise is related to but does not reach through its own
 * linked propositions (planRelatedLawPairs, hemsida-sxt4.29): laws whose deciding betänkande or
 * proposition is evidence on the promise, and laws that are evidence on a sibling promise (a near-
 * identical title, or a shared full/partial bet/prop). Marked `outside` like the law-side pairs.
 * Pairs: legislative promises x laws reached through a proposition already linked as evidence
 * (tools/out/sfs-store from ingest-sfs.ts). Runs through the local Claude Code login (refuses an API
 * key). Judgements are cached in <out-dir>/sfs-judge-cache by hash of model, template version and
 * prompt; results go to <out-dir>/sfs-judge-runs/<name>/results.json. Sets no verdict and writes no
 * promise file. `--out-dir` also locates the inputs (riksdag-store, sfs-store, riksdag-tier1,
 * riksdag-text), so a worktree can point it at the main checkout's tools/out.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { designationOf, type StoreDocument } from './lib/apply-links.ts';
import { loadJson, writeJsonAtomic } from './lib/json.ts';
import { type StepSummary, writeStepSummary } from './lib/run-budget.ts';
import { loadStore } from './lib/riksdag-ingest.ts';
import { parseRiksdagText } from './lib/riksdag-text.ts';
import { extractTier1 } from './lib/riksdag-tier1.ts';
import { promiseSchema } from './lib/schema.ts';
import { readLawTexts } from './lib/sfs-law-text-files.ts';
import {
  isBudgetBill,
  LAW_SCOPES,
  lawsInScope,
  termStartYear,
  type LawScope,
} from './lib/sfs-law-text.ts';
import { applySfsSupplements, sfsStoreSchema, sfsSupplementsSchema } from './lib/sfs-register.ts';
import {
  SFS_JUDGE_INSTRUCTIONS,
  SFS_JUDGE_TEMPLATE_VERSION,
  SFS_RECHECK_TEMPLATE_VERSION,
  RECHECK_LAW_SECTION_CHARS,
  splitForRecheck,
  resultsWithFileVersion,
  buildPrompt,
  changedProposal,
  collectResults,
  extractLawSections,
  coverageSchema,
  createCoverageJudge,
  estimateCostUsd,
  splitByEarlierRun,
  type SfsResult,
  judgeKey,
  linkedDokIds,
  planOutsideLawPairs,
  planRelatedLawPairs,
  planSfsPairs,
  renderTier1,
  trimSfsText,
  MAX_SFS_TEXT_CHARS,
  runRequests,
  type CoverageCache,
  type SfsRequest,
} from './lib/sfs-judge.ts';
import { loadTermPromises, priorProps } from './lib/prior-props.ts';
import { loadSourceDates, promiseMadeOn } from './lib/source-dates.ts';
import { z } from 'zod';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: {
    term: { type: 'string', default: '2022-2026' },
    'id-prefix': { type: 'string', default: '' },
    only: { type: 'string' },
    ids: { type: 'string' },
    since: { type: 'string' },
    laws: { type: 'string' },
    limit: { type: 'string' },
    name: { type: 'string' },
    model: { type: 'string', default: 'claude-sonnet-5-5' },
    judge: { type: 'string', default: 'claude' },
    concurrency: { type: 'string', default: '4' },
    'max-cost': { type: 'string' },
    'out-dir': { type: 'string', default: resolve(root, 'tools/out') },
    'pairs-from': { type: 'string' },
    recheck: { type: 'string' },
    labels: { type: 'string', default: 'full,partial' },
    'dry-run': { type: 'boolean', default: false },
    'ci-api-billing': { type: 'boolean', default: false },
    'summary-out': { type: 'string' },
    'promises-root': { type: 'string' },
    'outside-laws': { type: 'string' },
    'related-laws': { type: 'boolean', default: false },
    'min-hits': { type: 'string', default: '1' },
  },
});
const term = values.term!;
const outDir = resolve(values['out-dir']!);
const dryRun = values['dry-run']!;
// --max-cost has no default under --ci-api-billing: CI must always pass the shared run-budget's
// remaining() explicitly, never fall back to this tool's own (otherwise-reasonable) local default of
// 15, which would silently let a single step exhaust the whole workflow's cap.
if (values['ci-api-billing'] && values['max-cost'] === undefined) {
  throw new Error(
    'judge-sfs: --ci-api-billing requires an explicit --max-cost (no default under CI billing)',
  );
}
const maxCost = values['max-cost'] !== undefined ? Number(values['max-cost']) : 15;
if (!Number.isFinite(maxCost) || maxCost <= 0) throw new Error('--max-cost must be positive');
const name = values.name ?? `${term}-${values.model}`;
if (values.since && !/^\d{4}-\d{2}-\d{2}$/.test(values.since)) {
  throw new Error('--since must be YYYY-MM-DD');
}

// --summary-out carries THIS invocation's own spend/status (never the cumulative manifest total used
// below), so a shared CI run-budget ledger (tools/lib/run-budget.ts, hemsida-4np.21.7) can read exactly
// what this call cost, whatever ended it: a normal finish, the budget guard, or a thrown error. The
// try/finally starts here, right after argument parsing, so EVERY failure past this point (a missing
// --out-dir file, a malformed --pairs-from/--recheck input, the run-already-spent-its-cap check below,
// a thrown error from the judge itself) still gets a summary written.
let stepSummary: StepSummary = { status: 'failed', cost_usd: 0, sent: 0, cached: 0, skipped: 0 };
try {
  await run();
} finally {
  if (values['summary-out']) writeStepSummary(resolve(values['summary-out']!), stepSummary);
}

async function run(): Promise<void> {
  const MAX_PROP_CHARS = 9000;
  const MAX_BET_CHARS = 2500;
  const recheck = values.recheck !== undefined;
  if (recheck && values['pairs-from']) throw new Error('--recheck and --pairs-from are exclusive');
  const MAX_LAW_SECTION_CHARS = recheck ? RECHECK_LAW_SECTION_CHARS : 2500;
  // Results written by this invocation carry the recheck version when the input was the larger section.
  const OUT_VERSION = recheck ? SFS_RECHECK_TEMPLATE_VERSION : SFS_JUDGE_TEMPLATE_VERSION;

  const store = loadStore(resolve(outDir, 'riksdag-store', `${term}.json`), term);
  // Plus the propositions promises link from before the store's window (hemsida-nrj6).
  const docs = [
    ...(Object.values(store.documents) as StoreDocument[]),
    ...priorProps(loadTermPromises(values['promises-root'] ?? root, term), store.documents),
  ];
  const docById = new Map(docs.map((d) => [d.dok_id, d]));
  // Laws the register gives no Förarbeten (tools/sfs-supplements.json) are added here as in
  // apply-links, so a store ingested before a supplement was committed still reaches them.
  const supplementsFile = resolve(root, 'tools/sfs-supplements.json');
  const storedSfs = sfsStoreSchema.parse(loadJson(resolve(outDir, 'sfs-store', `${term}.json`)));
  const sfs = {
    ...storedSfs,
    ...applySfsSupplements(
      storedSfs,
      existsSync(supplementsFile) ? sfsSupplementsSchema.parse(loadJson(supplementsFile)) : {},
      docById,
    ),
  };

  const promiseDir = resolve(values['promises-root'] ?? root, 'src/data', term, 'promises');
  const ids = values.ids !== undefined ? new Set(values.ids.split(',').filter(Boolean)) : undefined;
  const laws =
    values.laws !== undefined ? new Set(values.laws.split(',').filter(Boolean)) : undefined;
  // With --laws every promise is loaded: a new law may reach one outside --ids (planSfsPairs filters).
  const promises = readdirSync(promiseDir)
    .filter((f) => f.endsWith('.json'))
    .filter((f) => !ids || laws || ids.has(f.replace(/\.json$/, '')))
    .sort()
    .map((f) => promiseSchema.parse(loadJson(resolve(promiseDir, f))));
  const promiseById = new Map(promises.map((p) => [p.id, p]));
  // When each promise was made, for the level-change rule (hemsida-k75u).
  const sourceDates = loadSourceDates(values['promises-root'] ?? root);

  const limit = values.limit ? Number(values.limit) : undefined;
  const outsideScope = values['outside-laws'] as LawScope | undefined;
  if (outsideScope && !LAW_SCOPES.includes(outsideScope)) {
    throw new Error(`--outside-laws must be one of ${LAW_SCOPES.join(', ')}`);
  }
  // --pairs-from is allowed: a cheap screening run, then the non-none pairs re-judged by a stronger model.
  if (outsideScope && values.recheck) {
    throw new Error('--outside-laws cannot be combined with --recheck');
  }
  if (laws && (outsideScope || values['related-laws'])) {
    throw new Error('--laws cannot be combined with --outside-laws or --related-laws');
  }
  if (values['related-laws'] && (outsideScope || values.recheck)) {
    throw new Error('--related-laws cannot be combined with --outside-laws or --recheck');
  }
  const sfsTextDir = resolve(outDir, 'sfs-text');
  const sfsTexts = new Map<string, string>();
  let pairs: ReturnType<typeof planSfsPairs>;
  if (outsideScope) {
    // Every promise of the term decides which propositions are linked, not only the selected ones.
    const linked = linkedDokIds(
      readdirSync(promiseDir)
        .filter((x) => x.endsWith('.json'))
        .map((f) => promiseSchema.parse(loadJson(resolve(promiseDir, f)))),
    );
    const lawKeys = lawsInScope(sfs, docs, linked, outsideScope, termStartYear(term));
    const withText = readLawTexts(sfsTextDir, sfs, lawKeys);
    for (const [key, { text }] of withText) sfsTexts.set(key, text);
    if (withText.size < lawKeys.length) {
      console.warn(
        `warning: ${lawKeys.length - withText.size} of ${lawKeys.length} laws in scope have no text in ${sfsTextDir} (run tools/fetch-sfs-text.ts --scope ${outsideScope})`,
      );
    }
    const selected = promises.filter(
      (p) =>
        p.type === 'legislative' &&
        p.verdict.value !== 'fulfilled' &&
        (!values['id-prefix'] || p.id.startsWith(values['id-prefix'])) &&
        (!values.only || p.id === values.only),
    );
    pairs = planOutsideLawPairs(selected, sfs, docs, withText, Number(values['min-hits']));
    if (limit !== undefined) pairs = pairs.slice(0, limit);
    console.log(
      `--outside-laws ${outsideScope}: ${withText.size} laws with text, ${selected.length} promises, ${pairs.length} keyword candidates`,
    );
  } else if (values['related-laws']) {
    // Siblings are looked up among every promise of the term, not only the selected (--ids) ones.
    const all = readdirSync(promiseDir)
      .filter((x) => x.endsWith('.json'))
      .map((f) => promiseSchema.parse(loadJson(resolve(promiseDir, f))));
    const selected = promises.filter(
      (p) =>
        (!values['id-prefix'] || p.id.startsWith(values['id-prefix'])) &&
        (!values.only || p.id === values.only),
    );
    pairs = planRelatedLawPairs(selected, all, sfs, docs, { startYear: termStartYear(term) });
    if (limit !== undefined) pairs = pairs.slice(0, limit);
    // A budget-bill law has no usable proposition text: its own SFS text stands in when fetched.
    for (const [key, { text }] of readLawTexts(sfsTextDir, sfs, [
      ...new Set(pairs.map((p) => p.sfs_key)),
    ]))
      sfsTexts.set(key, text);
    console.log(
      `--related-laws: ${selected.length} promises, ${pairs.length} pairs (laws of their own betänkanden/propositions and of sibling promises)`,
    );
  } else {
    pairs = planSfsPairs(promises, sfs, docs, {
      idPrefix: values['id-prefix'],
      only: values.only,
      since: values.since,
      ...(laws ? { ids, laws } : {}),
      limit,
    });
  }

  /** Tier-1 sections of a document: the precomputed file, else extracted from the cached text. */
  const tier1Cache = new Map<string, { heading: string; text: string }[]>();
  function sectionsOf(dokId: string): { heading: string; text: string }[] {
    const hit = tier1Cache.get(dokId);
    if (hit) return hit;
    const doc = docById.get(dokId);
    let sections: { heading: string; text: string }[] = [];
    const t1 = resolve(outDir, 'riksdag-tier1', `${dokId}.json`);
    const raw = resolve(outDir, 'riksdag-text', `${dokId}.xml`);
    if (existsSync(t1)) {
      sections = z
        .object({ sections: z.array(z.object({ heading: z.string(), text: z.string() })) })
        .parse(loadJson(t1)).sections;
    } else if (existsSync(raw) && doc) {
      sections = extractTier1(dokId, doc.doktyp, readFileSync(raw, 'utf8')).sections;
    }
    tier1Cache.set(dokId, sections);
    return sections;
  }

  const paragraphCache = new Map<string, { text: string }[]>();
  function paragraphsOf(dokId: string): { text: string }[] {
    let ps = paragraphCache.get(dokId);
    if (!ps) {
      const raw = resolve(outDir, 'riksdag-text', `${dokId}.xml`);
      ps = existsSync(raw) ? parseRiksdagText(readFileSync(raw, 'utf8')) : [];
      paragraphCache.set(dokId, ps);
    }
    return ps;
  }

  // --pairs-from <results.json>: only pairs the earlier run labelled --labels (default full,partial) or never
  // judged are sent; the rest keep their earlier result (with that file's template version) in the output.
  let kept: SfsResult[] = [];
  let toJudge = pairs;
  if (values['pairs-from']) {
    const file = z
      .object({ template_version: z.string(), results: z.array(z.looseObject({ id: z.string() })) })
      .parse(loadJson(resolve(values['pairs-from'])));
    const earlier = resultsWithFileVersion(file.template_version, file.results);
    // splitByEarlierRun compares against the judge version: recheck results (full law section) would be
    // re-judged with the short section and silently downgraded.
    if (earlier.some((r) => r.template_version === SFS_RECHECK_TEMPLATE_VERSION))
      throw new Error(
        `--pairs-from cannot take a run containing recheck (${SFS_RECHECK_TEMPLATE_VERSION}) results`,
      );
    ({ rerun: toJudge, kept } = splitByEarlierRun(
      pairs,
      earlier,
      new Set(values.labels!.split(',')),
      SFS_JUDGE_TEMPLATE_VERSION,
    ));
    console.log(
      `--pairs-from: ${toJudge.length} pairs to judge, ${kept.length} keep their earlier label`,
    );
  }

  // --recheck <run or results.json>: re-judge only the pairs that run labelled full (any confidence) with the
  // complete law section (SFS_RECHECK_TEMPLATE_VERSION); every other result is carried over unchanged.
  if (recheck) {
    const arg = values.recheck!;
    const path = arg.endsWith('.json')
      ? resolve(arg)
      : resolve(outDir, 'sfs-judge-runs', arg, 'results.json');
    const file = z
      .object({ template_version: z.string(), results: z.array(z.looseObject({ id: z.string() })) })
      .parse(loadJson(path));
    const earlier = resultsWithFileVersion(file.template_version, file.results);
    let unjudged: typeof pairs;
    ({ rerun: toJudge, kept, unjudged } = splitForRecheck(pairs, earlier));
    // Results of pairs outside this invocation's filter (--ids etc.) stay carried over too.
    const seen = new Set(pairs.map((p) => p.id));
    kept = [...kept, ...earlier.filter((r) => !seen.has(r.id))];
    console.log(
      `--recheck: ${toJudge.length} full pairs to re-judge, ${kept.length} carried over, ${unjudged.length} pairs not in the earlier run (skipped)`,
    );
  }

  const truncatedLaw = new Set<string>();
  const requests: SfsRequest[] = toJudge.map((pair) => {
    const promise = promiseById.get(pair.promise_id)!;
    const law = sfs.laws[pair.sfs_key]!;
    // A budget bill's store text has no law text (an errata sheet, a chapter list): for an outside
    // pair the law's own SFS text stands in for it.
    const propIds = pair.outside
      ? pair.prop_ids.filter((id) => docById.has(id) && !isBudgetBill(docById.get(id)!))
      : pair.prop_ids;
    const propTexts = propIds.map((id) => ({
      designation: designationOf(docById.get(id)!),
      text:
        renderTier1(sectionsOf(id), MAX_PROP_CHARS / propIds.length) ||
        '(ingen utdragen text finns för propositionen)',
    }));
    const lawSections = propIds.flatMap((id) => {
      const text = extractLawSections(paragraphsOf(id), law.title, MAX_LAW_SECTION_CHARS);
      return text ? [{ designation: designationOf(docById.get(id)!), text }] : [];
    });
    if (lawSections.some((l) => l.text.includes('[... avkortat ...]'))) truncatedLaw.add(pair.id);
    let betProposal: { designation: string; text: string } | undefined;
    for (const betId of pair.bet_ids) {
      const text = changedProposal(sectionsOf(betId), MAX_BET_CHARS);
      if (text) {
        betProposal = { designation: designationOf(docById.get(betId)!), text };
        break;
      }
    }
    const prompt = buildPrompt({
      promise: {
        title: promise.title,
        description: promise.description,
        quote: promise.source && 'quote' in promise.source ? promise.source.quote : undefined,
        madeOn: promiseMadeOn(promise, sourceDates),
      },
      law,
      propTexts,
      betProposal,
      lawSections,
      sfsText: pair.outside
        ? trimSfsText(sfsTexts.get(pair.sfs_key) ?? '', MAX_SFS_TEXT_CHARS, [
            ...(promise.keywords ?? []),
            promise.title,
          ])
        : undefined,
    });
    return {
      pair,
      key: judgeKey(values.judge!, values.model!, prompt, SFS_JUDGE_INSTRUCTIONS),
      prompt,
      estimated_cost_usd: estimateCostUsd(prompt, SFS_JUDGE_INSTRUCTIONS),
    };
  });

  if (recheck) {
    if (truncatedLaw.size)
      console.warn(
        `warning: ${truncatedLaw.size} recheck law sections still truncated: ${[...truncatedLaw].join(', ')}`,
      );
  }

  const cacheDir = resolve(outDir, 'sfs-judge-cache');
  const cache: CoverageCache = {
    has: (k) => existsSync(resolve(cacheDir, `${k}.json`)),
    get: (k) =>
      existsSync(resolve(cacheDir, `${k}.json`))
        ? z
            .object({ coverage: coverageSchema, tokens: z.number() })
            .parse(loadJson(resolve(cacheDir, `${k}.json`)))
        : undefined,
    put: (k, e) => {
      mkdirSync(cacheDir, { recursive: true });
      writeJsonAtomic(resolve(cacheDir, `${k}.json`), e);
    },
  };

  // The cap is overall for a run name: spend of earlier calls is recorded in manifest.json and subtracted.
  const runDir = resolve(outDir, 'sfs-judge-runs', name);
  const manifestPath = resolve(runDir, 'manifest.json');
  const priorSpend = existsSync(manifestPath)
    ? (z.looseObject({ cumulative_cost_usd: z.number().optional() }).parse(loadJson(manifestPath))
        .cumulative_cost_usd ?? 0)
    : 0;
  const remainingCap = maxCost - priorSpend;

  const todo = requests.filter((r) => !cache.has(r.key));
  const cachedCount = requests.length - todo.length;
  const estimate = todo.reduce((a, r) => a + r.estimated_cost_usd, 0);
  console.log(
    `${new Set(pairs.map((p) => p.promise_id)).size} promises, ${pairs.length} pairs (${requests.length} to judge, ${kept.length} kept from the earlier run), ${cachedCount} cached, ` +
      `${todo.length} to send; estimated $${estimate.toFixed(2)} (overall cap for run ${name}: $${maxCost}, already spent $${priorSpend.toFixed(2)}; template ${OUT_VERSION}, model ${values.model})`,
  );
  if (dryRun) {
    // Nothing was sent or billed; a dry run never constructs a judge.
    stepSummary = {
      status: 'complete',
      cost_usd: 0,
      sent: 0,
      cached: cachedCount,
      skipped: 0,
      total: requests.length,
      remaining: todo.length,
    };
    return;
  }
  if (remainingCap <= 0) {
    // This run name has already spent its whole cap in an earlier invocation (manifest.json):
    // genuinely a budget_exceeded outcome, not a bug, so the summary says so before this throws.
    stepSummary = {
      status: 'budget_exceeded',
      cost_usd: 0,
      sent: 0,
      cached: cachedCount,
      skipped: 0,
      total: requests.length,
      remaining: todo.length,
    };
    throw new Error(
      `run ${name} has already spent $${priorSpend.toFixed(2)} of its $${maxCost} cap`,
    );
  }

  const judge = createCoverageJudge(values.judge!, values.model!, process.env, {
    ciApiBilling: values['ci-api-billing']!,
  });
  mkdirSync(runDir, { recursive: true });
  const writeSpend = (callCost: number) =>
    writeJsonAtomic(manifestPath, {
      status: 'running',
      judge_kind: judge.kind,
      max_cost_usd: maxCost,
      cumulative_cost_usd: priorSpend + callCost,
    });
  const summary = await runRequests(requests, {
    judge,
    instructions: SFS_JUDGE_INSTRUCTIONS,
    cache,
    concurrency: Number(values.concurrency),
    maxCostUsd: remainingCap,
    onSpend: writeSpend,
    onProgress: (done, total) => {
      if (done % 10 === 0 || done === total) console.log(`${done}/${total}`);
    },
  });
  stepSummary = {
    status: summary.status,
    cost_usd: summary.cost_usd,
    sent: summary.sent,
    cached: summary.cached,
    skipped: summary.skipped,
    total: summary.total,
    remaining: summary.total - summary.cached - summary.sent,
  };

  // hemsida-hmf2: `stepSummary` above is the OUTCOME of judging, not yet of finalizing — results.json
  // and manifest.json are what a caller (riksdag-incremental.ts) actually reads back right after this
  // step. If collecting or writing either one throws (disk, a bad cached entry), the real judgements
  // this run sent may never reach disk at all; a caller that then treated `summary.status` as still
  // `complete`/`budget_exceeded` would read a missing or stale results file as a usable partial
  // result. Force `failed` in that case, so the run aborts instead of silently losing this work.
  let missing: number;
  let results: ReturnType<typeof collectResults>['results'];
  try {
    const collected = collectResults(requests, cache, sfs.laws, OUT_VERSION);
    missing = collected.missing;
    results = [...kept, ...collected.results].sort((a, b) => (a.id < b.id ? -1 : 1));
    const dir = runDir;
    mkdirSync(dir, { recursive: true });
    writeJsonAtomic(resolve(dir, 'results.json'), {
      term,
      model: values.model,
      template_version: recheck ? 'mixed' : SFS_JUDGE_TEMPLATE_VERSION,
      complete: missing === 0,
      results,
    });
    writeJsonAtomic(resolve(dir, 'manifest.json'), {
      ...summary,
      missing,
      judge_kind: judge.kind,
      max_cost_usd: maxCost,
      cumulative_cost_usd: priorSpend + summary.cost_usd,
    });
  } catch (err) {
    stepSummary = { ...stepSummary, status: 'failed' };
    throw err;
  }
  // hemsida-hmf2: `missing > 0` while `summary.status` is still `complete` is an internal
  // inconsistency (every request should be either cached, skipped, or stopped by the budget guard —
  // `runRequests` is supposed to mark the run `incomplete`/`budget_exceeded` whenever anything is
  // left over) rather than a normal degraded outcome, so `stepSummary` is downgraded to `failed`
  // here too — a caller like `tools/riksdag-incremental.ts` must treat this the same as any other
  // genuine bug, never as a usable partial result, which `status !== 'complete'` alone would not
  // catch.
  if (missing > 0 && stepSummary.status === 'complete') {
    stepSummary = { ...stepSummary, status: 'failed' };
  }
  const counts: Record<string, number> = {};
  for (const r of results) counts[r.label] = (counts[r.label] ?? 0) + 1;
  console.log(
    `${summary.status}: sent ${summary.sent}, cached ${summary.cached}, skipped ${summary.skipped}, ` +
      `missing ${missing}, cost $${summary.cost_usd.toFixed(4)}; labels ${JSON.stringify(counts)}`,
  );
  if (summary.error) console.error(summary.error);
  if (summary.status !== 'complete' || missing > 0) process.exitCode = 1;
}
