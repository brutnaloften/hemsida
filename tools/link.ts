/**
 * Declarative, resumable, budget-guarded linking run (hemsida-4np.5): a judge model reads each candidate
 * promise/document pair and proposes a relevance label and document stage for the evidence step. See
 * docs/link-harness.md.
 *   pnpm link-pairs tools/link-configs/eval-v1.json --dry-run
 *   pnpm link-pairs tools/link-configs/eval-v1.json [--max-cost 2] [--concurrency 2] [--limit 5] [--judge fake]
 *     [--ci-api-billing] [--summary-out <file>] [--promises-root <dir>]
 * --promises-root overrides where `src/data/<term>/promises` and `riksdag-candidates` are read from
 * (default: this repo), for a caller that needs them fully isolated from the real tree (hemsida-4np.21.8).
 * The claude judge uses the local subscription login and refuses to run with ANTHROPIC_API_KEY set; the api
 * judge is billed per token and only runs when tools/lib/api-billing.ts's assertCiApiBilling gate passes
 * (--ci-api-billing, env BRUTNA_CI_API_BILLING=1, env GITHUB_ACTIONS=true and ANTHROPIC_API_KEY all at
 * once — see docs/link-harness.md). --max-cost has NO default when --ci-api-billing is also passed: it
 * must be given explicitly (a shared CI run-budget's remaining(), tools/lib/run-budget.ts), so CI can
 * never silently fall back to the link config's own budget.max_cost_usd. --summary-out <file> writes
 * this invocation's { status, cost_usd, sent, cached, skipped } as JSON (StepSummary), always
 * (try/finally), so that shared budget ledger can read real spend regardless of how the run ended.
 * Nothing here sets evidence or a verdict.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parseLinkConfig } from './lib/link/config.ts';
import { loadLinkInputs } from './lib/link/inputs.ts';
import { judgeFor } from './lib/link/judge.ts';
import { formatAgreementReport } from './lib/link/report.ts';
import { executeLinkRun, LinkWriteError, type LinkOutcome } from './lib/link/run.ts';
import { type StepSummary, writeStepSummary } from './lib/run-budget.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    'dry-run': { type: 'boolean', default: false },
    'max-cost': { type: 'string' },
    concurrency: { type: 'string', default: '2' },
    judge: { type: 'string' },
    'ci-api-billing': { type: 'boolean', default: false },
    limit: { type: 'string' },
    'cache-dir': { type: 'string', default: resolve(root, 'tools/out/link-cache') },
    'runs-dir': { type: 'string', default: resolve(root, 'tools/out/link-runs') },
    'text-dir': { type: 'string', default: resolve(root, 'tools/out/riksdag-text') },
    'promises-root': { type: 'string' },
    'summary-out': { type: 'string' },
  },
});
const configPath = positionals[0];
if (!configPath)
  throw new Error(
    'usage: pnpm link-pairs <config.json> [--dry-run] [--max-cost <usd>] [--limit n] [--ci-api-billing]',
  );
// --max-cost has no default under --ci-api-billing: CI must always pass the shared run-budget's
// remaining() explicitly, never fall back to the link config's own budget.max_cost_usd.
if (values['ci-api-billing'] && values['max-cost'] === undefined) {
  throw new Error(
    'link.ts: --ci-api-billing requires an explicit --max-cost (no default under CI billing)',
  );
}

// --summary-out carries this invocation's own { status, cost_usd, sent, cached, skipped } so a shared
// CI run-budget ledger can read real spend regardless of how the run ended. The try/finally starts
// here, right after argument validation, so EVERY failure past this point (a missing/malformed config
// file, missing cached text, a credential problem, a write failure after real spend) still gets a
// summary written.
let stepSummary: StepSummary = { status: 'failed', cost_usd: 0, sent: 0, cached: 0, skipped: 0 };
try {
  let config = parseLinkConfig(JSON.parse(readFileSync(resolve(configPath), 'utf8')));
  if (values.judge) {
    if (values.judge !== 'fake') throw new Error('--judge only supports "fake" (smoke runs)');
    config = { ...config, name: `${config.name}-fake`, judge: { kind: 'fake', model: 'fake' } };
  }
  const limit = values.limit === undefined ? undefined : Number(values.limit);
  if (limit !== undefined) {
    if (!Number.isInteger(limit) || limit < 1)
      throw new Error('--limit must be a positive integer');
    config = { ...config, name: `${config.name}-limit-${limit}` };
  }
  const maxCost = values['max-cost'] === undefined ? undefined : Number(values['max-cost']);
  if (maxCost !== undefined && !(maxCost > 0))
    throw new Error('--max-cost must be a positive number');
  const concurrency = Number(values.concurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1)
    throw new Error('--concurrency must be a positive integer');

  const inputs = loadLinkInputs(config, root, values['text-dir']!, {
    limit,
    promisesRoot: values['promises-root'],
  });

  let outcome: LinkOutcome;
  try {
    outcome = await executeLinkRun({
      config,
      inputs,
      judge: judgeFor(
        config.judge.kind,
        config.judge.model,
        values['dry-run'] ?? false,
        process.env,
        {
          ciApiBilling: values['ci-api-billing']!,
        },
      ),
      cacheDir: values['cache-dir']!,
      runsDir: values['runs-dir']!,
      dryRun: values['dry-run'],
      maxCostUsd: maxCost,
      concurrency,
      log: (l) => console.error(l),
    });
  } catch (err) {
    // Writing this run's output files failed AFTER real spend: record that spend before rethrowing,
    // rather than reporting cost_usd: 0 for a run that actually cost something. Status is ALWAYS
    // `failed` here (hemsida-hmf2), never the underlying judging status (complete/budget_exceeded/
    // incomplete): the results.json a caller like riksdag-incremental.ts reads back right after this
    // step is exactly the file that failed to write, so it must never be read as a usable partial
    // result — a caller that tried would hit a missing or stale file, not the judgements this run
    // actually sent.
    if (err instanceof LinkWriteError) {
      const s = err.summary;
      stepSummary = {
        status: 'failed',
        cost_usd: s.cost_usd,
        sent: s.sent,
        cached: s.cached,
        skipped: s.skipped,
        total: s.total,
        remaining: s.remaining,
      };
    }
    throw err;
  }

  if (outcome.summary) {
    const s = outcome.summary;
    stepSummary = {
      status: s.status,
      cost_usd: s.cost_usd,
      sent: s.sent,
      cached: s.cached,
      skipped: s.skipped,
      total: s.total,
      remaining: s.remaining,
    };
    console.log(
      `${s.status}: ${s.sent} sent, ${s.cached} cached, ${s.remaining} remaining, ${s.skipped} skipped; ` +
        `${s.tokens} tokens, $${s.cost_usd.toFixed(4)}`,
    );
    if (outcome.report) console.log('\n' + formatAgreementReport(outcome.report));
    if (s.status !== 'complete') {
      console.error(s.error);
      process.exitCode = 1;
    }
  } else {
    // A dry run: nothing was sent or billed.
    stepSummary = { status: 'complete', cost_usd: 0, sent: 0, cached: 0, skipped: 0 };
  }
} finally {
  if (values['summary-out']) writeStepSummary(resolve(values['summary-out']!), stepSummary);
}
