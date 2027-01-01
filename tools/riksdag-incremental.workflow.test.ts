import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The workflow YAML itself, not just the script it calls: the bead's acceptance criteria require
// specific properties of riksdag-incremental.yml (hemsida-4np.21.8).
const yamlPath = resolve(import.meta.dirname, '..', '.github/workflows/riksdag-incremental.yml');
const yaml = readFileSync(yamlPath, 'utf8');

describe('riksdag-incremental.yml', () => {
  it('has both a weekly schedule trigger and workflow_dispatch', () => {
    // hemsida-fzi.2: a weekly cron so the pipeline (and, with vars.DATA_REVIEW_AUTO_MERGE on,
    // autonomous merge via the review job) runs without a human triggering it each time.
    expect(yaml).toMatch(/^\s*schedule:\s*\n\s*- cron:\s*"17 5 \* \* 1"/m);
    expect(yaml).toMatch(/\bworkflow_dispatch:/);
  });

  it('falls back to the 2026-2030 default term everywhere inputs.term is read', () => {
    // The `inputs` context is empty on a schedule-triggered run (it's only populated for
    // workflow_dispatch/workflow_call), so every read of inputs.term needs its own `||` fallback —
    // relying on the workflow_dispatch input's own `default:` alone would silently pass an empty
    // term (`--term ""`) to the pipeline on every scheduled run.
    const termReads = [...yaml.matchAll(/\$\{\{\s*inputs\.term(?:\s*\|\|[^}]*)?\s*\}\}/g)];
    expect(termReads.length).toBeGreaterThan(0);
    for (const [m] of termReads) {
      expect(m, `${m} should fall back to the default term`).toMatch(/\|\|\s*'2026-2030'/);
    }
  });

  it('references secrets.ANTHROPIC_API_KEY, vars.JUDGE_MAX_COST_USD and BRUTNA_CI_API_BILLING', () => {
    expect(yaml).toMatch(/secrets\.ANTHROPIC_API_KEY/);
    expect(yaml).toMatch(/vars\.JUDGE_MAX_COST_USD/);
    expect(yaml).toMatch(/BRUTNA_CI_API_BILLING/);
  });

  it('never persists candidates as an artifact', () => {
    // This used to also ban the word "release" outright; the score-cache delta publish step
    // (hemsida-xkzc, below) legitimately creates a GitHub Release of the *cache* via
    // tools/cache-archive.ts, so that check is gone — the recovery describe block below already
    // asserts riksdag-candidates/ never appears in a cache `path:` block.
    expect(yaml).not.toMatch(/upload-artifact/);
  });

  it('has a timeout and a concurrency group, and never auto-merges', () => {
    expect(yaml).toMatch(/timeout-minutes:/);
    expect(yaml).toMatch(/concurrency:/);
    expect(yaml).not.toMatch(/--admin|gh pr merge|automerge/i);
  });

  it('grants exactly contents: write and pull-requests: write', () => {
    expect(yaml).toMatch(/permissions:\s*\n\s*contents:\s*write\s*\n\s*pull-requests:\s*write/);
  });

  it('passes --max-cost from the resolved cap, never a literal number, to the script', () => {
    expect(yaml).toMatch(/--max-cost "\$\{\{ steps\.cost\.outputs\.max_cost_usd \}\}"/);
  });

  it('passes the separate stale-analysis cap, resolved from vars.ANALYSIS_MAX_COST_USD (hemsida-jpgr)', () => {
    expect(yaml).toMatch(/vars\.ANALYSIS_MAX_COST_USD/);
    expect(yaml).toMatch(/resolveAnalysisMaxCostUsd/);
    expect(yaml).toMatch(
      /--analysis-max-cost "\$\{\{ steps\.cost\.outputs\.analysis_max_cost_usd \}\}"/,
    );
  });

  // hemsida-5l60.12: refused headlines must not be paid for again every week.
  it('keeps the decision text cache between runs, also after a failed one', () => {
    expect(yaml).toMatch(
      /name: Restore decision text cache[\s\S]{0,200}?path: \|\s*\n\s*tools\/out\/decision-text-cache/,
    );
    expect(yaml).toMatch(
      /name: Save decision text cache\s*\n\s*if: always\(\)[\s\S]{0,200}?tools\/out\/decision-text-cache/,
    );
  });

  // hemsida-5l60.6: the scheduled run also refreshes the ended term's decision files.
  it('leaves room in the pipeline step for the ended-term refresh and keeps its SFS caches', () => {
    expect(yaml).toMatch(/timeout-minutes: 85/);
    expect(yaml).toMatch(/tools\/out\/sfsr-cache\s*\n\s*tools\/out\/sfs-store/);
  });

  // hemsida-xuhh: the free-files PR of a failed run still has to be reviewed and merged.
  it('reviews the PR of a failed run too', () => {
    expect(yaml).toMatch(/if: \$\{\{ !cancelled\(\) && needs\.run\.outputs\.pr_number != '' \}\}/);
  });

  // Recovery (hemsida-4np.21.9): an interrupted run (cost cap, timeout, transient API errors) must be
  // picked up by the next run without re-judging. See docs/riksdag-linking.md, "Recovery".
  describe('recovery (hemsida-4np.21.9)', () => {
    const RECOVERY_PATHS = [
      'tools/out/link-cache',
      'tools/out/sfs-judge-cache',
      'tools/out/reasoning-cache',
      'tools/out/score-cache',
      'tools/out/sfsr-cache',
      'tools/out/sfs-store',
      'tools/out/motions',
    ];

    it('has an actions/cache restore step before the pipeline step', () => {
      expect(yaml).toMatch(/uses:\s*actions\/cache\/restore@/);
      const restoreIdx = yaml.indexOf('actions/cache/restore@');
      const pipelineIdx = yaml.indexOf('Run incremental Riksdag pipeline');
      expect(restoreIdx).toBeGreaterThan(-1);
      expect(pipelineIdx).toBeGreaterThan(restoreIdx);
    });

    it('has an actions/cache save step with if: always()', () => {
      const saveStepMatch = yaml.match(
        /- name: Save recovery caches\s*\n\s*if: always\(\)\s*\n\s*uses: actions\/cache\/save@/,
      );
      expect(saveStepMatch).not.toBeNull();
    });

    it('saves and restores every recovery cache path, and none of riksdag-candidates', () => {
      for (const p of RECOVERY_PATHS) {
        // Each path must appear at least twice: once under restore, once under save.
        const occurrences = yaml.split(p).length - 1;
        expect(
          occurrences,
          `${p} should be listed under both restore and save`,
        ).toBeGreaterThanOrEqual(2);
      }
      // The comment prose above may still mention riksdag-candidates/ (why it is excluded); only the
      // actual cache `path:` blocks (the RECOVERY_PATHS list, one path per line) must never list it.
      for (const block of yaml.matchAll(/path: \|\n((?:\s+tools\/out\/\S+\n)+)/g)) {
        expect(block[1]).not.toMatch(/riksdag-candidates/);
      }
    });

    it('the restore/save key does not fold the run id into cache HITS (restore-keys has no run id)', () => {
      // The SAVE key legitimately carries github.run_id (a fresh snapshot per run); restore-keys
      // (the prefix actually used to find a cache HIT) must not, or a new run id would never hit an
      // older run's cache.
      const restoreKeysMatch = yaml.match(/restore-keys:\s*\|\s*\n\s*(\S+)/);
      expect(restoreKeysMatch).not.toBeNull();
      expect(restoreKeysMatch![1]).not.toContain('run_id');
      expect(restoreKeysMatch![1]).not.toContain('run_attempt');
    });

    it('both the restore and save key carry github.run_attempt on top of github.run_id', () => {
      // A GitHub "Re-run jobs" keeps the same run_id but bumps run_attempt. actions/cache keys can
      // never be overwritten (a save to an existing key is a silent no-op warning), so without the
      // attempt suffix a re-run — the documented recovery path — would restore the FIRST attempt's
      // cache, spend more against it, and then fail to save that new work at all.
      const keyLines = [...yaml.matchAll(/^\s+key: (.+)$/gm)].map((m) => m[1]!);
      expect(keyLines.length).toBeGreaterThanOrEqual(2); // restore's key and save's key
      for (const key of keyLines) {
        expect(key).toContain('${{ github.run_id }}');
        expect(key).toContain('${{ github.run_attempt }}');
      }
    });

    it('the pipeline step has a timeout-minutes smaller than the job total', () => {
      const jobTimeout = Number(yaml.match(/\n {4}timeout-minutes:\s*(\d+)/)![1]);
      const stepTimeoutMatch = yaml.match(
        /- name: Run incremental Riksdag pipeline\s*\n(?:.*\n)*?\s*timeout-minutes:\s*(\d+)/,
      );
      expect(stepTimeoutMatch).not.toBeNull();
      const stepTimeout = Number(stepTimeoutMatch![1]);
      expect(stepTimeout).toBeLessThan(jobTimeout);
    });
  });

  // hemsida-xkzc: share this run's new score-cache entries as a GitHub Release delta
  // (docs/cache-sharing.md), so the next run — in CI or locally — doesn't pay to re-score them.
  describe('score-cache delta publish (hemsida-xkzc)', () => {
    // The step is now the LAST step in the job (moved after "Save recovery caches", hemsida-xkzc
    // review round 2), so the lookahead must also stop at a dedent all the way to the next job key
    // (2-space indent, e.g. "  review:") — not just at the next step or a 4-space dedent — or it
    // swallows that job's own leading comment block (which happens to mention "pr_number") into the
    // captured step text.
    const stepMatch = yaml.match(
      /- name: Publish score-cache delta[\s\S]*?(?=\n {6}- name:|\n {1,4}\S)/,
    );

    it('has a Publish score-cache delta step after the pipeline step, gated on its own success', () => {
      expect(stepMatch).not.toBeNull();
      const step = stepMatch![0];
      expect(step).toMatch(/if:\s*steps\.pipeline\.outcome == 'success'/);
      const pipelineIdx = yaml.indexOf('Run incremental Riksdag pipeline');
      const publishIdx = yaml.indexOf('Publish score-cache delta');
      expect(publishIdx).toBeGreaterThan(pipelineIdx);
    });

    it('is also gated on !inputs.dry_run, so a dry-run dispatch never publishes a real release', () => {
      const step = stepMatch![0];
      expect(step).toMatch(/if:\s*steps\.pipeline\.outcome == 'success' && !inputs\.dry_run/);
    });

    it('runs after "Save recovery caches", so a slow/stuck publish can never block it', () => {
      const saveIdx = yaml.indexOf('Save recovery caches');
      const publishIdx = yaml.indexOf('Publish score-cache delta');
      expect(saveIdx).toBeGreaterThan(0);
      expect(publishIdx).toBeGreaterThan(saveIdx);
    });

    it('has its own short timeout-minutes, well under the job total', () => {
      const step = stepMatch![0];
      const stepTimeoutMatch = step.match(/timeout-minutes:\s*(\d+)/);
      expect(stepTimeoutMatch).not.toBeNull();
      const jobTimeout = Number(yaml.match(/\n {4}timeout-minutes:\s*(\d+)/)![1]);
      expect(Number(stepTimeoutMatch![1])).toBeLessThan(jobTimeout);
    });

    it('never fails the job (continue-on-error), so it can never block the review job', () => {
      const step = stepMatch![0];
      expect(step).toMatch(/continue-on-error:\s*true/);
    });

    it('is not gated on a PR having been opened', () => {
      const step = stepMatch![0];
      expect(step).not.toMatch(/pr_number/);
    });

    it('runs tools/cache-archive.ts pack score-cache --delta --publish', () => {
      const step = stepMatch![0];
      expect(step).toMatch(/cache-archive\.ts pack score-cache --delta --publish/);
    });

    it('has a GH_TOKEN so gh can authenticate, following the RIKSDAG_PR_TOKEN fallback convention', () => {
      const step = stepMatch![0];
      expect(step).toMatch(
        /GH_TOKEN:\s*\$\{\{\s*secrets\.RIKSDAG_PR_TOKEN \|\| github\.token\s*\}\}/,
      );
    });

    it('swallows the expected no-op ("nothing new") case instead of failing the step on it', () => {
      const step = stepMatch![0];
      expect(step).toMatch(/nothing new since/);
    });

    it('swallows the expected no-op ("no .json files", e.g. a cache dir that does not exist yet)', () => {
      const step = stepMatch![0];
      expect(step).toMatch(/has no \\\.json files/);
    });
  });
});
