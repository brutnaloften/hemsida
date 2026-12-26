/**
 * Contrary-decision check (hemsida-fu6g): test the Riksdag decisions (bet, sfs) that a run linked to
 * a promise against the same parties' other promises on the topic, with a stricter second judge, and
 * set `broken` where the judge finds the party's explicit contrary act and every deterministic check
 * passes.
 *
 *   node --experimental-strip-types tools/judge-contrary.ts [--term 2026-2030]
 *     [--ids-file touched.json | --all] [--base-ref origin/main] [--judge api|fake]
 *     [--model claude-opus-5-5] [--max-cost <usd>] [--ci-api-billing] [--max-targets 25]
 *     [--votes-file f.json | --no-votes] [--today YYYY-MM-DD] [--touched-out f.json]
 *     [--report-out f.json] [--summary-out f.json] [--root <dir>] [--dry-run]
 *
 * Decisions: the bet/sfs entries of the promises in `--ids-file` (default: every promise) that are
 * not on that promise at `--base-ref` (with `--all`, every bet/sfs entry). Candidates and the gate
 * in front of every write are in `tools/lib/contrary/`; the rules in docs/data-model.md ("Rules for
 * setting a verdict from evidence") and docs/riksdag-linking.md ("Contrary decisions and broken
 * promises").
 *
 * Text comes from `tools/out/riksdag-text/<dok_id>.xml` (betänkanden) and
 * `tools/out/sfs-text/<sfs-key>.txt` (laws); a decision without text is skipped and reported. Party
 * votes per committee point come from the Riksdag open data (1 request/s, cached in
 * `tools/out/votes-cache`), or from `--votes-file` (`{ "<dok_id>": [DecisionPoint, ...] }`, for
 * offline runs and tests); `--no-votes` uses only the votes already on the evidence entries.
 * `--dry-run` lists the candidates and sends nothing, writes nothing.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { PromiseRecord } from './lib/schema.ts';
import { promiseSchema } from './lib/schema.ts';
import { gitAt } from './lib/pr.ts';
import { loadJson, writeJson, writeJsonAtomic } from './lib/json.ts';
import { writeStepSummary } from './lib/run-budget.ts';
import type { StepSummary } from './lib/run-budget.ts';
import { loadSourceDates, promiseMadeOn } from './lib/source-dates.ts';
import { createRiksdagClient } from './lib/riksdag.ts';
import { resolvePoint } from './lib/votes.ts';
import { findContraryCandidates, newDecisions } from './lib/contrary/candidates.ts';
import type { ContraryTarget } from './lib/contrary/candidates.ts';
import { betMaterial, lawMaterial } from './lib/contrary/material.ts';
import type { DecisionMaterial, DecisionPoint } from './lib/contrary/material.ts';
import {
  acceptJudgement,
  buildContraryPrompt,
  contraryKey,
  ContraryJudgeError,
  contraryJudgementSchema,
  createContraryJudge,
  DEFAULT_CONTRARY_MODEL,
  estimateContraryCostUsd,
} from './lib/contrary/judge.ts';
import type { ContraryJudgement } from './lib/contrary/judge.ts';
import { applyBroken } from './lib/contrary/apply.ts';
import { isTransientApiError } from './lib/claude.ts';

/** A party's vote backs `broken` only when at least half of its members voted (yes, no, abstain). */
const CONTRARY_MIN_PRESENT_SHARE = 0.5;

const scriptRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: {
    term: { type: 'string', default: '2026-2030' },
    'ids-file': { type: 'string' },
    all: { type: 'boolean', default: false },
    'base-ref': { type: 'string', default: 'origin/main' },
    judge: { type: 'string', default: 'api' },
    model: { type: 'string', default: DEFAULT_CONTRARY_MODEL },
    'max-cost': { type: 'string' },
    'ci-api-billing': { type: 'boolean', default: false },
    'max-targets': { type: 'string', default: '25' },
    'votes-file': { type: 'string' },
    'no-votes': { type: 'boolean', default: false },
    today: { type: 'string' },
    'touched-out': { type: 'string' },
    'report-out': { type: 'string' },
    'summary-out': { type: 'string' },
    root: { type: 'string' },
    'text-dir': { type: 'string' },
    'sfs-text-dir': { type: 'string' },
    'cache-dir': { type: 'string' },
    'votes-cache': { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
  },
});

const root = values.root ? resolve(values.root) : scriptRoot;
const term = values.term!;
const today = values.today ?? new Date().toISOString().slice(0, 10);
const dryRun = values['dry-run']!;
const judgeKind = values.judge!;
const model = judgeKind === 'fake' ? 'fake' : values.model!;
const outDir = resolve(root, 'tools/out');
const textDir = resolve(values['text-dir'] ?? join(outDir, 'riksdag-text'));
const sfsTextDir = resolve(values['sfs-text-dir'] ?? join(outDir, 'sfs-text'));
const cacheDir = resolve(values['cache-dir'] ?? join(outDir, 'contrary-judge-cache'));
const votesCache = resolve(values['votes-cache'] ?? join(outDir, 'votes-cache'));
const maxTargets = Number(values['max-targets']);
const promisesDir = resolve(root, 'src/data', term, 'promises');

let summary: StepSummary = { status: 'failed', cost_usd: 0, sent: 0, cached: 0, skipped: 0 };
const finish = () => {
  if (values['summary-out']) writeStepSummary(resolve(values['summary-out']), summary);
};

try {
  if (!dryRun && judgeKind !== 'fake' && values['max-cost'] === undefined) {
    throw new Error('--max-cost is required for a billed judge');
  }
  const maxCost = values['max-cost'] === undefined ? Infinity : Number(values['max-cost']);
  if (!(maxCost > 0))
    throw new Error(`--max-cost must be a positive number, got ${values['max-cost']}`);

  // ---- promises, base, decisions ----
  const files = readdirSync(promisesDir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  const raw = new Map<string, Record<string, unknown>>();
  const promises: PromiseRecord[] = [];
  for (const f of files) {
    const r = loadJson(join(promisesDir, f)) as Record<string, unknown>;
    const parsed = promiseSchema.safeParse(r);
    if (!parsed.success) {
      // Not this step's job to police the schema (the quality gates do); it only skips the file.
      console.error(`WARNING ${f}: does not pass the promise schema; skipped`);
      continue;
    }
    raw.set(parsed.data.id, r);
    promises.push(parsed.data);
  }
  const ids = values['ids-file']
    ? new Set(JSON.parse(readFileSync(resolve(values['ids-file']), 'utf8')) as string[])
    : undefined;
  const sources = promises.filter((p) => !ids || ids.has(p.id));
  let base: Map<string, PromiseRecord | undefined> | undefined;
  if (!values.all) {
    base = new Map();
    for (const p of sources) {
      try {
        const text = gitAt(
          root,
          'show',
          `${values['base-ref']}:src/data/${term}/promises/${p.id}.json`,
        );
        const parsed = promiseSchema.safeParse(JSON.parse(text));
        base.set(p.id, parsed.success ? parsed.data : undefined);
      } catch {
        base.set(p.id, undefined);
      }
    }
  }
  const decisions = newDecisions(sources, base);
  const allTargets = findContraryCandidates(promises, decisions);
  const targets = allTargets.slice(0, maxTargets);
  console.error(
    `${decisions.length} decision(s), ${allTargets.length} candidate target(s)` +
      (allTargets.length > targets.length ? `, judging the first ${targets.length}` : '') +
      '.',
  );
  for (const t of allTargets) {
    console.error(
      `  ${t.promise.id}: ${t.decisions.map((d) => `${d.entry.designation} [${d.overlap.join('; ')}]`).join(', ')}`,
    );
  }
  if (dryRun) {
    summary = {
      status: 'complete',
      cost_usd: 0,
      sent: 0,
      cached: 0,
      skipped: 0,
      total: allTargets.length,
    };
    process.exitCode = 0;
  } else {
    await judgeAll(targets, allTargets.length - targets.length, maxCost, raw);
  }
} catch (err) {
  console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  summary = { ...summary, status: 'failed' };
  process.exitCode = 1;
} finally {
  finish();
}

// ---- votes ----

async function pointsFetcher(): Promise<(dokId: string) => Promise<DecisionPoint[]>> {
  if (values['votes-file']) {
    const file = JSON.parse(readFileSync(resolve(values['votes-file']), 'utf8')) as Record<
      string,
      DecisionPoint[]
    >;
    return async (dokId) => file[dokId] ?? [];
  }
  if (values['no-votes'] || judgeKind === 'fake') return async () => [];
  mkdirSync(votesCache, { recursive: true });
  let last = Number.NEGATIVE_INFINITY;
  const cachedFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const file = join(votesCache, `${createHash('sha1').update(url).digest('hex')}.json`);
    if (existsSync(file)) return new Response(readFileSync(file, 'utf-8'), { status: 200 });
    const wait = last + 1000 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    last = Date.now();
    const res = await fetch(input, init);
    const body = await res.text();
    if (res.ok) writeFileSync(file, body);
    return new Response(body, { status: res.status });
  };
  const client = createRiksdagClient({ fetch: cachedFetch, minIntervalMs: 0 });
  return async (dokId) => {
    const { committeeProposals } = await client.getDocumentStatus(dokId);
    const out: DecisionPoint[] = [];
    for (const p of committeeProposals) {
      const point: DecisionPoint = {
        punkt: p.punkt,
        rubrik: p.rubrik,
        forslag: p.forslag
          .replace(/<br\s*\/?>/gi, ' ')
          .replace(/\s+/g, ' ')
          .trim(),
        votering_id: p.votering_id,
      };
      if (p.votering_id) {
        const r = await resolvePoint(
          committeeProposals,
          { rm: '', bet: dokId, punkt: p.punkt },
          (id) => client.getVoteMembers(id),
          { minPresentShare: CONTRARY_MIN_PRESENT_SHARE },
        );
        if (r.status === 'ok') {
          point.votes = r.votes;
          point.kind = r.kind;
        }
      }
      out.push(point);
    }
    return out;
  };
}

// ---- judge and write ----

async function judgeAll(
  targets: ContraryTarget[],
  notJudged: number,
  maxCost: number,
  raw: ReadonlyMap<string, Record<string, unknown>>,
) {
  const judge = createContraryJudge(judgeKind, model, { ciApiBilling: values['ci-api-billing'] });
  const getPoints = await pointsFetcher();
  const sourceDates = loadSourceDates(root);
  mkdirSync(cacheDir, { recursive: true });
  const touched: string[] = [];
  const report: Record<string, unknown>[] = [];
  let spent = 0;
  let sent = 0;
  let cached = 0;
  let skipped = notJudged;
  let capped = false;
  // Targets beyond --max-targets were never judged: the run is not complete.
  let incomplete = notJudged > 0;

  // Writes the outputs and the summary as they stand; called after every target, so an error that
  // still escapes keeps what was spent and written.
  const record = (final: boolean) => {
    if (values['touched-out']) writeJson(resolve(values['touched-out']), [...touched].sort());
    if (values['report-out']) writeJson(resolve(values['report-out']), report);
    summary = {
      status: final
        ? capped
          ? 'budget_exceeded'
          : incomplete
            ? 'incomplete'
            : 'complete'
        : 'failed',
      cost_usd: spent,
      sent,
      cached,
      skipped,
      total: targets.length + notJudged,
      remaining: skipped,
    };
  };

  for (const t of targets) {
    const p = t.promise;
    const row: Record<string, unknown> = {
      id: p.id,
      decisions: t.decisions.map((d) => ({
        designation: d.entry.designation,
        overlap: d.overlap,
        sources: d.sourceIds,
      })),
    };
    report.push(row);
    try {
      await judgeOne(t, row);
    } catch (err) {
      // One target's error (a votes fetch, an answer that does not parse, a model that stopped
      // early) never loses the run: the target is skipped and the step ends incomplete.
      if (err instanceof ContraryJudgeError) {
        spent += err.cost_usd;
        sent++;
      }
      console.error(
        `ERROR on ${p.id}, skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
      row.outcome = 'skipped: error';
      row.error = err instanceof Error ? err.message : String(err);
      incomplete = true;
      skipped++;
    }
    record(false);
  }

  async function judgeOne(t: ContraryTarget, row: Record<string, unknown>) {
    const p = t.promise;
    const materials: DecisionMaterial[] = [];
    const missing: string[] = [];
    for (const d of t.decisions) {
      const e = d.entry;
      if (e.kind === 'sfs') {
        const file = join(sfsTextDir, `${e.dok_id}.txt`);
        if (!existsSync(file)) {
          missing.push(e.designation);
          continue;
        }
        materials.push(lawMaterial(e, d.sourceIds, readFileSync(file, 'utf8'), p.keywords));
      } else {
        const file = join(textDir, `${e.dok_id}.xml`);
        if (!existsSync(file)) {
          missing.push(e.designation);
          continue;
        }
        let points = await getPoints(e.dok_id);
        if (points.length === 0 && e.votes && e.vote_point) {
          points = [{ ...e.vote_point, forslag: '', votes: e.votes, kind: 'decision' }];
        }
        materials.push(betMaterial(e, d.sourceIds, readFileSync(file, 'utf8'), p.keywords, points));
      }
    }
    if (missing.length > 0) row.no_text = missing;
    if (materials.length === 0) {
      row.outcome = 'skipped: no document text';
      skipped++;
      return;
    }
    const madeOn = promiseMadeOn(p, sourceDates);
    const prompt = buildContraryPrompt(p, materials, madeOn, today);
    const key = contraryKey(judge.kind, model, prompt);
    const cacheFile = join(cacheDir, `${key}.json`);
    let judgement: ContraryJudgement;
    if (existsSync(cacheFile)) {
      judgement = contraryJudgementSchema.parse(JSON.parse(readFileSync(cacheFile, 'utf8')));
      cached++;
    } else {
      const estimate = judge.kind === 'fake' ? 0 : estimateContraryCostUsd(prompt, model);
      if (spent + estimate > maxCost) {
        row.outcome = 'skipped: budget';
        capped = true;
        skipped++;
        return;
      }
      let r;
      try {
        r = await judge.judge(prompt);
      } catch (err) {
        if (!isTransientApiError(err)) throw err;
        console.error(`transient API error on ${p.id}, skipped: ${String(err)}`);
        row.outcome = 'skipped: transient API error';
        incomplete = true;
        skipped++;
        return;
      }
      spent += r.cost_usd;
      sent++;
      judgement = r.judgement;
      writeJsonAtomic(cacheFile, judgement);
    }
    row.judgement = judgement;
    const acceptance = acceptJudgement(p, materials, judgement, madeOn);
    if (!acceptance.accepted) {
      row.outcome = 'kept';
      row.why = acceptance.why;
      return;
    }
    const result = applyBroken(p, acceptance, today);
    if (!result.ok) {
      row.outcome = 'rejected by the schema';
      row.why = result.issues;
      return;
    }
    row.outcome = 'broken';
    touched.push(p.id);
    // Write over the raw file so its key order and any field outside the schema's defaults stays.
    const original = raw.get(p.id)!;
    const written = {
      ...original,
      evidence: result.promise.evidence,
      verdict: result.promise.verdict,
    };
    delete (written as { progress?: unknown }).progress;
    writeJson(join(promisesDir, `${p.id}.json`), written);
    console.error(`BROKEN ${p.id}: ${acceptance.reasoning}`);
  }

  record(true);
  console.error(
    `${summary.status}: ${touched.length} broken, sent ${sent}, cached ${cached}, skipped ${skipped}, $${spent.toFixed(4)}`,
  );
}
