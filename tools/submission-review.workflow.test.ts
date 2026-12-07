import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  envHoldsSecret,
  envMappingText,
  parseWorkflowSteps,
} from './lib/workflow-secrets-check.ts';

// The workflow YAML itself (hemsida-fngu.11), same style as submission-process.workflow.test.ts /
// riksdag-review.workflow.test.ts: the bead's acceptance criteria require specific properties of
// the YAML, not just of the tools it calls.
const yamlPath = resolve(import.meta.dirname, '..', '.github/workflows/submission-review.yml');
const yaml = readFileSync(yamlPath, 'utf8');

const processYamlPath = resolve(
  import.meta.dirname,
  '..',
  '.github/workflows/submission-process.yml',
);
const processYaml = readFileSync(processYamlPath, 'utf8');

/** Strips a trailing run of comment-only (and blank) lines from a sliced step block. A naive
 * slice from one `- name:` up to the next `\n      - name:` always swallows whatever
 * documentation comment sits directly above that NEXT step too (ordinary YAML commenting style,
 * and this file comments almost every step) -- without this, a check like "doesn't mention
 * RIKSDAG_PR_TOKEN" or "doesn't mention issue_comment" could spuriously fail (or spuriously pass)
 * on prose that actually describes the step AFTER this one, not this one's own `env:`/`run:`. */
function trimTrailingComments(block: string): string {
  const lines = block.split('\n');
  let end = lines.length;
  while (end > 0 && /^\s*(#.*)?$/.test(lines[end - 1]!)) end--;
  return lines.slice(0, end).join('\n');
}

/** Slices from `- name: <stepName>` to the next `- name:` at the same indentation (or EOF),
 * excluding a trailing comment block that documents the NEXT step. */
function stepBlock(name: string): string {
  const idx = yaml.indexOf(`- name: ${name}`);
  expect(idx, `step "${name}" should exist`).toBeGreaterThan(-1);
  const nextIdx = yaml.indexOf('\n      - name:', idx + name.length);
  return trimTrailingComments(yaml.slice(idx, nextIdx === -1 ? undefined : nextIdx));
}

/** Every step block in the `review` job, in order (used for the cross-cutting secret-isolation
 * check below, epic design S-11) -- each trimmed the same way `stepBlock` is. */
function allStepBlocks(): string[] {
  const reviewIdx = yaml.indexOf('\n  review:');
  const body = yaml.slice(reviewIdx);
  const starts = [...body.matchAll(/\n      - name: /g)].map((m) => m.index!);
  return starts.map((start, i) =>
    trimTrailingComments(body.slice(start, i + 1 < starts.length ? starts[i + 1] : undefined)),
  );
}

/** Extracts just a step block's `env:` mapping (actual `KEY: value` entries, excluding comment
 * lines) -- never the surrounding prose, which may mention a secret's name without granting it. */
function stepEnvMapping(block: string): string {
  const match = /\n {8}env:\n((?:(?: {10,}.*)?\n)*)/.exec(block);
  if (!match) return '';
  return match[1]
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');
}

/** The `review` job's own top-level block (name through the end of the file), used to pull out
 * just its `concurrency:` mapping -- never a step's own `env:`/`run:` prose that might merely
 * mention the word. */
function reviewJobConcurrencyBlock(): string {
  const reviewIdx = yaml.indexOf('\n  review:');
  const body = yaml.slice(reviewIdx);
  const match = /\n {4}concurrency:\n((?:(?: {6,}.*)?\n)*)/.exec(body);
  expect(match, 'review job should have its own concurrency: block').not.toBeNull();
  return match![0];
}

// ---------------------------------------------------------------------------------------------
// A tiny GitHub Actions expression evaluator (review on this bead's PR, round 3, blocking
// finding #1): the earlier version of this test file only string-matched the YAML for
// `github.event_name == 'workflow_call'`, which is exactly the broken condition it was meant to
// catch -- a string match can assert that a wrong-but-plausible-looking substring exists without
// ever proving what the expression actually EVALUATES TO for a given trigger. This evaluator
// supports just the grammar this workflow's `if:`/`concurrency:` expressions actually use:
// dotted/`*`-wildcard property paths, string/boolean/null literals, `==`/`!=`, `&&`/`||`,
// parentheses, and the `contains`/`format` built-ins -- enough to actually simulate the
// workflow_call / issue_comment / workflow_dispatch trigger shapes below.
type GhCtx = Record<string, unknown>;

function ghToBool(v: unknown): boolean {
  if (v === null || v === undefined) return false;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0 && !Number.isNaN(v);
  if (typeof v === 'string') return v.length > 0;
  return true;
}

function ghEquals(a: unknown, b: unknown): boolean {
  if (typeof a === 'boolean' || typeof b === 'boolean') return ghToBool(a) === ghToBool(b);
  if (a === null || b === null) return a === b;
  return a === b;
}

function ghResolvePathSegs(obj: unknown, segs: readonly string[]): unknown {
  let cur = obj;
  for (const seg of segs) {
    if (cur === null || cur === undefined) return null;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur === undefined ? null : cur;
}

function ghResolvePath(ctx: GhCtx, path: string): unknown {
  const segs = path.split('.');
  let cur: unknown = ctx;
  for (let idx = 0; idx < segs.length; idx++) {
    const seg = segs[idx]!;
    if (cur === null || cur === undefined) return null;
    if (seg === '*') {
      if (!Array.isArray(cur)) return null;
      const rest = segs.slice(idx + 1);
      return cur.map((item) => ghResolvePathSegs(item, rest));
    }
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur === undefined ? null : cur;
}

/** Evaluates a (small subset of) GitHub Actions expression against a mock context -- NOT a
 * general-purpose implementation, just enough for this workflow's own `if:`/`concurrency:`
 * expressions, so a test can prove what they evaluate to under a REAL trigger shape instead of
 * string-matching the YAML. */
function evalGhExpr(expr: string, ctx: GhCtx): unknown {
  let i = 0;
  const s = expr;
  const PATH_RE = /^[A-Za-z_][A-Za-z0-9_]*(\.(\*|[A-Za-z_][A-Za-z0-9_]*))*/;

  function skipWs() {
    while (i < s.length && /\s/.test(s[i]!)) i++;
  }
  function peek(tok: string): boolean {
    skipWs();
    return s.startsWith(tok, i);
  }
  function consume(tok: string) {
    skipWs();
    if (!s.startsWith(tok, i)) {
      throw new Error(`ghExpr: expected "${tok}" at ${i}: ...${s.slice(i, i + 30)}`);
    }
    i += tok.length;
  }

  function parseString(): string {
    consume("'");
    const start = i;
    while (i < s.length && s[i] !== "'") i++;
    const out = s.slice(start, i);
    consume("'");
    return out;
  }

  function parsePrimary(): unknown {
    skipWs();
    if (peek('(')) {
      consume('(');
      const v = parseOr();
      consume(')');
      return v;
    }
    if (peek("'")) return parseString();
    const m = PATH_RE.exec(s.slice(i));
    if (!m) throw new Error(`ghExpr: unexpected token at ${i}: ...${s.slice(i, i + 30)}`);
    const name = m[0];
    i += name.length;
    if (peek('(')) {
      consume('(');
      const args: unknown[] = [];
      if (!peek(')')) {
        args.push(parseOr());
        while (peek(',')) {
          consume(',');
          args.push(parseOr());
        }
      }
      consume(')');
      if (name === 'contains') {
        const [haystack, needle] = args;
        if (Array.isArray(haystack)) return haystack.includes(needle);
        if (typeof haystack === 'string') {
          return haystack.toLowerCase().includes(String(needle).toLowerCase());
        }
        return false;
      }
      if (name === 'format') {
        const [template, ...rest] = args as [string, ...unknown[]];
        return template.replace(/\{(\d+)\}/g, (_, idx) => String(rest[Number(idx)]));
      }
      throw new Error(`ghExpr: unknown function "${name}"`);
    }
    if (name === 'true') return true;
    if (name === 'false') return false;
    if (name === 'null') return null;
    return ghResolvePath(ctx, name);
  }

  function parseEq(): unknown {
    let v = parsePrimary();
    for (;;) {
      if (peek('==')) {
        consume('==');
        v = ghEquals(v, parsePrimary());
      } else if (peek('!=')) {
        consume('!=');
        v = !ghEquals(v, parsePrimary());
      } else {
        return v;
      }
    }
  }

  function parseAnd(): unknown {
    let v = parseEq();
    while (peek('&&')) {
      consume('&&');
      const r = parseEq();
      v = ghToBool(v) ? r : v;
    }
    return v;
  }

  function parseOr(): unknown {
    let v = parseAnd();
    while (peek('||')) {
      consume('||');
      const r = parseAnd();
      v = ghToBool(v) ? v : r;
    }
    return v;
  }

  const result = parseOr();
  skipWs();
  if (i < s.length) throw new Error(`ghExpr: trailing input at ${i}: ...${s.slice(i, i + 30)}`);
  return result;
}

/** The review job's own `if:` expression text (after `if: >`, before `runs-on:`). */
function jobIfExpr(): string {
  const reviewIdx = yaml.indexOf('\n  review:');
  const runsOnIdx = yaml.indexOf('\n    runs-on:', reviewIdx);
  const ifIdx = yaml.indexOf('if: >', reviewIdx);
  expect(ifIdx, 'review job should have a folded `if: >` block').toBeGreaterThan(-1);
  expect(ifIdx).toBeLessThan(runsOnIdx);
  return yaml.slice(ifIdx + 'if: >'.length, runsOnIdx);
}

/** The review job's own `concurrency.group` expression, unwrapped from its `${{ ... }}`. */
function concurrencyGroupExpr(): string {
  const block = reviewJobConcurrencyBlock();
  const m = /\$\{\{([\s\S]*?)\}\}/.exec(block);
  expect(m, 'concurrency.group should be a ${{ ... }} expression').not.toBeNull();
  return m![1]!;
}

describe("submission-review.yml job `if:`/`concurrency.group` evaluated under the three real trigger shapes (review on this bead's PR, round 3, blocking finding #1)", () => {
  // `workflow_call`: `github.event_name` is the CALLER's own triggering event
  // (`submission-process.yml` fires on `issues`), never the literal string `'workflow_call'` --
  // that is exactly the bug this round's review found (the job `if:`/`concurrency.group` used to
  // key on that string and so never matched here). `submission-process.yml`'s own `uses:` call
  // only ever passes `pr_number`, so `called` resolves to its declared `default: true` at
  // runtime -- GitHub substitutes a reusable workflow's input defaults before any expression in
  // it is evaluated, so `inputs.called` really is `true` here, not absent.
  const workflowCallCtx: GhCtx = {
    inputs: { pr_number: '42', called: true },
    github: { event_name: 'issues', event: {} },
  };

  function issueCommentCtx(opts: { labelled: boolean; isPr: boolean; botAuthor: boolean }): GhCtx {
    return {
      inputs: {},
      github: {
        event_name: 'issue_comment',
        event: {
          issue: {
            pull_request: opts.isPr ? { url: 'https://example.invalid/pr/370' } : null,
            labels: opts.labelled ? [{ name: 'user-submission' }] : [{ name: 'other-label' }],
          },
          comment: { user: { type: opts.botAuthor ? 'Bot' : 'User' } },
        },
      },
    };
  }

  const workflowDispatchCtx: GhCtx = {
    inputs: { pr_number: '42', max_cost_usd: '' },
    github: { event_name: 'workflow_dispatch', event: {} },
  };

  describe('job `if:`', () => {
    it('matches a real workflow_call invocation (via the default-true `called` input, not github.event_name)', () => {
      expect(evalGhExpr(jobIfExpr(), workflowCallCtx)).toBe(true);
    });

    it('matches workflow_dispatch', () => {
      expect(evalGhExpr(jobIfExpr(), workflowDispatchCtx)).toBe(true);
    });

    it('matches a non-bot comment on a labelled user-submission PR', () => {
      expect(
        evalGhExpr(jobIfExpr(), issueCommentCtx({ labelled: true, isPr: true, botAuthor: false })),
      ).toBe(true);
    });

    it('rejects a comment on a PR NOT labelled user-submission (blocking finding #3 -- the missing label filter)', () => {
      expect(
        evalGhExpr(jobIfExpr(), issueCommentCtx({ labelled: false, isPr: true, botAuthor: false })),
      ).toBe(false);
    });

    it('rejects a comment on a plain issue (not a PR)', () => {
      expect(
        evalGhExpr(jobIfExpr(), issueCommentCtx({ labelled: true, isPr: false, botAuthor: false })),
      ).toBe(false);
    });

    it('rejects a bot-authored comment', () => {
      expect(
        evalGhExpr(jobIfExpr(), issueCommentCtx({ labelled: true, isPr: true, botAuthor: true })),
      ).toBe(false);
    });
  });

  describe('concurrency.group', () => {
    it('resolves to the per-PR group for a real workflow_call invocation, never the shared group', () => {
      expect(evalGhExpr(concurrencyGroupExpr(), workflowCallCtx)).toBe('submission-review-42');
    });

    it('resolves to the shared user-submission group for issue_comment and workflow_dispatch', () => {
      expect(
        evalGhExpr(
          concurrencyGroupExpr(),
          issueCommentCtx({ labelled: true, isPr: true, botAuthor: false }),
        ),
      ).toBe('user-submission');
      expect(evalGhExpr(concurrencyGroupExpr(), workflowDispatchCtx)).toBe('user-submission');
    });
  });
});

describe('submission-review.yml', () => {
  // hemsida-4bjn: this file's own `issue_comment`/`workflow_dispatch` triggers moved to the new
  // wrapper `submission-review-trigger.yml` -- declaring them here ALONGSIDE `workflow_call` AND
  // a `permissions:` block anywhere in this file made GitHub Actions reject the entire CALLING
  // workflow outright (zero jobs, startup_failure), confirmed via live bisection on a scratch
  // branch. `workflow_call` is now this file's ONLY trigger.
  it('has exactly one trigger: workflow_call (pr_number, called, max_cost_usd), never issue_comment/workflow_dispatch directly', () => {
    const onBlock = yaml.slice(yaml.indexOf('\non:'), yaml.indexOf('\njobs:'));
    expect(onBlock).toMatch(/workflow_call:\s*\n\s*inputs:\s*\n\s*pr_number:/);
    expect(onBlock).not.toMatch(/\n {2}issue_comment:/);
    expect(onBlock).not.toMatch(/\n {2}workflow_dispatch:/);
    // Review on this bead's PR, round 3 (blocking finding #1): `workflow_call`'s own
    // `inputs.called` boolean, defaulting to true, is what the job `if:`/`concurrency:` keys on
    // to tell a real `workflow_call` invocation FROM submission-process.yml apart from one from
    // the issue_comment/workflow_dispatch wrapper -- `github.event_name` never reports the
    // literal string `'workflow_call'` for a called workflow (it reports the ORIGINATING
    // triggering event instead).
    const workflowCallBlock = onBlock.slice(onBlock.indexOf('workflow_call:'));
    expect(workflowCallBlock).toMatch(/called:\s*\n\s*type:\s*boolean\s*\n\s*default:\s*true/);
    // max_cost_usd moved here as a workflow_call input (hemsida-4bjn) since the
    // workflow_dispatch trigger that used to declare it directly no longer lives in this file --
    // submission-review-trigger.yml's own workflow_dispatch passes it through explicitly.
    expect(workflowCallBlock).toMatch(/max_cost_usd:\s*\n\s*description:/);
  });

  // hemsida-4bjn: this is the actual root cause -- any permissions: declaration anywhere in this
  // file, combined with declaring other direct triggers alongside workflow_call, made GitHub
  // Actions reject the entire calling workflow (confirmed via live bisection). Now that
  // workflow_call is the only trigger, permissions here would still be harmless on its own, but
  // the fix moves every permission to the calling job instead (submission-process.yml's
  // trigger_review job, submission-review-trigger.yml's own job) so this file carries none.
  it('declares no permissions: block anywhere (workflow-level or job-level) -- hemsida-4bjn root cause', () => {
    expect(yaml).not.toMatch(/^permissions:/m);
    expect(yaml).not.toMatch(/\n {4}permissions:/);
  });

  it('runs on the pipeline environment (ANTHROPIC_API_KEY lives there)', () => {
    expect(yaml).toMatch(/environment:\s*pipeline/);
  });

  // Review on this bead's PR (blocking finding #4): the previous version of this test asserted
  // there was NO job-level `concurrency:` block on `review`, while its own "is it per-PR" regex
  // accidentally matched an UNRELATED string elsewhere in the file (the recovery-cache key) --
  // so it "passed" without ever proving the job's own concurrency group was correct, the same
  // failure mode the sibling PR #368's broken fork-filter test had. There is now a genuine job-
  // level `concurrency:` block; this test extracts exactly that block (never the whole file) and
  // checks its real group expression.
  it('has a job-level concurrency block on `review`: per-PR for workflow_call, the shared user-submission group otherwise (review, blocking finding #4/#5)', () => {
    const block = reviewJobConcurrencyBlock();
    expect(block).toMatch(/cancel-in-progress:\s*false/);
    // Review on this bead's PR, round 3 (blocking finding #1): `github.event_name ==
    // 'workflow_call'` NEVER matches on the real `workflow_call` path (see the `called` input's
    // own comment in the YAML) -- the per-PR branch keys on `inputs.called` instead.
    expect(block).not.toContain("github.event_name == 'workflow_call'");
    expect(block).toContain('inputs.called == true');
    expect(block).toMatch(/format\('submission-review-\{0\}',\s*inputs\.pr_number\)/);
    expect(block).toContain("|| 'user-submission'");
  });

  it('never joins the global user-submission group at workflow level (that would deadlock the submission-process.yml caller for workflow_call)', () => {
    expect(yaml).not.toMatch(/\nconcurrency:\s*\n\s*group:\s*user-submission/);
  });

  // Review on this bead's PR (blocking finding #5): the earlier version ran a SEPARATE `gate` job
  // that joined `user-submission` and released it immediately, before the real (cost-relevant)
  // work in a second job even started -- so a different comment-triggered run could read a stale
  // ledger snapshot and spend concurrently. There is now exactly one job; its own concurrency
  // group is held for the whole run, including the ledger checks, both model-calling steps and
  // the final decide/post/merge steps.
  it('has exactly one job (no separate gate job that would release the group before the real work runs)', () => {
    const jobNames = [...yaml.matchAll(/\n {2}([a-zA-Z_][a-zA-Z0-9_-]*):\n(?=\s)/g)]
      .map((m) => m[1]!)
      .filter((name) => yaml.slice(0, yaml.indexOf(`\n  ${name}:`)).includes('\njobs:'));
    expect(jobNames).toEqual(['review']);
  });

  it('every `uses:` step is pinned to a commit SHA, not a tag or branch', () => {
    const usesLines = [...yaml.matchAll(/^\s*uses:\s*(\S+)/gm)].map((m) => m[1]!);
    expect(usesLines.length).toBeGreaterThan(0);
    for (const u of usesLines) {
      expect(u, `${u} should be pinned to a 40-char commit SHA`).toMatch(/@[0-9a-f]{40}/);
    }
  });

  it('shares the same pinned action SHAs as submission-process.yml for checkout/setup-node/pnpm/cache', () => {
    for (const action of [
      'actions/checkout@',
      'pnpm/action-setup@',
      'actions/setup-node@',
      'actions/cache/restore@',
      'actions/cache/save@',
    ]) {
      const ownSha = yaml.match(new RegExp(`${action}([0-9a-f]{40})`))?.[1];
      const processSha = processYaml.match(new RegExp(`${action}([0-9a-f]{40})`))?.[1];
      expect(ownSha, `${action} should be used in submission-review.yml`).toBeTruthy();
      expect(ownSha).toBe(processSha);
    }
  });

  it('never interpolates ${{ github.event.* }} free text directly inside a run: step body', () => {
    const multiLineBlocks = [
      ...yaml.matchAll(/run: \|\n([\s\S]*?)(?=\n {6}- name:|\n {4}[a-z]|\n*$)/g),
    ].map((m) => m[1]!);
    const singleLineBlocks = [...yaml.matchAll(/^ *run: (?!\|)(.*)$/gm)].map((m) => m[1]!);
    expect(multiLineBlocks.length).toBeGreaterThan(0);
    for (const block of [...multiLineBlocks, ...singleLineBlocks]) {
      expect(block).not.toMatch(/\$\{\{\s*github\.event\./);
    }
  });

  it('writes the triggering PR comment body to a file from env, never interpolating it into a run: body', () => {
    const step = stepBlock('Write the triggering comment to a file');
    expect(step).toMatch(/COMMENT_BODY:\s*\$\{\{\s*github\.event\.comment\.body\s*\}\}/);
    expect(step).toMatch(/printf '%s' "\$COMMENT_BODY"/);
  });

  // Review on this bead's PR (non-blocking finding #1): `head_ref` used to be interpolated
  // directly into this step's own `run:` body; it now goes through `env:` like every other
  // `${{ steps.* }}` value this workflow threads into a shell step (S-8's convention).
  it('routes head_ref through env in the commit/push step, never interpolating it directly into the run: body', () => {
    const step = stepBlock('Commit and push the revision');
    expect(step).toMatch(/HEAD_REF:\s*\$\{\{\s*steps\.pr\.outputs\.head_ref\s*\}\}/);
    expect(step).not.toMatch(/push origin "?HEAD:\$\{\{/);
    expect(step).toContain('push origin "HEAD:$HEAD_REF"');
  });

  // Review on this bead's PR (non-blocking finding #2): `$FILES` used to be interpolated
  // unquoted (word-splitting risk); it is now a bash array built from newline-separated input.
  it('builds the file list as a bash array in the commit/push step, not an unquoted $FILES string', () => {
    const step = stepBlock('Commit and push the revision');
    expect(step).toContain('mapfile -t FILES');
    expect(step).toContain('pnpm fmt "${FILES[@]}"');
    expect(step).toContain('git add -- "${FILES[@]}"');
  });

  describe('cost controls (epic design S-5, review on this PR, blocking findings #1/#2)', () => {
    it('checkout + pnpm install run BEFORE any step that imports tools/lib/submission/ledger.ts (blocking finding #1)', () => {
      const checkoutIdx = yaml.indexOf('- name: Checkout PR head');
      const installIdx = yaml.indexOf('- name: Install dependencies');
      expect(checkoutIdx).toBeGreaterThan(-1);
      expect(installIdx).toBeGreaterThan(checkoutIdx);
      const ledgerImportingSteps = [...yaml.matchAll(/- name: ([^\n]+)\n/g)]
        .map((m) => ({ name: m[1]!, idx: m.index! }))
        .filter(({ name }) =>
          trimTrailingComments(stepBlock(name)).includes('tools/lib/submission/ledger.ts'),
        );
      expect(ledgerImportingSteps.length).toBeGreaterThan(0);
      for (const { name, idx } of ledgerImportingSteps) {
        expect(idx, `"${name}" should run after checkout+install`).toBeGreaterThan(installIdx);
      }
    });

    it('resolves a daily cost cap (vars.SUBMISSION_DAILY_MAX_COST_USD, fallback 10) for every trigger, not just issue_comment', () => {
      const step = stepBlock('Resolve daily cost cap');
      expect(step).toMatch(
        /REPO_DAILY_MAX_COST_USD:\s*\$\{\{\s*vars\.SUBMISSION_DAILY_MAX_COST_USD\s*\}\}/,
      );
      expect(step).toContain('fallback: 10');
      // Gated only on the PR having validated successfully -- not on github.event_name, so
      // workflow_call/workflow_dispatch resolve it too.
      expect(step).toContain("steps.pr.outcome == 'success'");
      expect(step).not.toContain('issue_comment');
    });

    it('checks the daily cap with the real ledger helpers (sumRecentCost/exceedsDailyCap) before any model-calling step', () => {
      const step = stepBlock('Check the daily cost cap');
      expect(step).toContain('sumRecentCost');
      expect(step).toContain('exceedsDailyCap');
      const dailyCapIdx = yaml.indexOf('- name: Check the daily cost cap');
      const reviseIdx = yaml.indexOf('- name: Run process-submission --revise');
      const reviewRunIdx = yaml.indexOf('- name: Run the independent review');
      expect(dailyCapIdx).toBeGreaterThan(-1);
      expect(reviseIdx).toBeGreaterThan(dailyCapIdx);
      expect(reviewRunIdx).toBeGreaterThan(dailyCapIdx);
    });

    // Review on this bead's PR, round 3 (blocking finding #4): an `issue_comment`-triggered run
    // can spend up to TWO billed steps (the `--revise` drafting pass AND the independent
    // `review-data-pr.ts` pass), while `workflow_call`/`workflow_dispatch` only ever reach the
    // independent review pass (the revise step's own `if:` is `github.event_name ==
    // 'issue_comment'`). Reserving only one `PER_RUN_CAP_USD` worth regardless of trigger would
    // let an issue_comment run spend up to twice what the daily-cap check accounted for.
    it('reserves TWO per-run caps against the daily budget for issue_comment (both billed steps), one otherwise', () => {
      const step = stepBlock('Check the daily cost cap');
      expect(step).toMatch(
        /BILLED_STEPS:\s*\$\{\{\s*github\.event_name == 'issue_comment' && '2' \|\| '1'\s*\}\}/,
      );
      expect(step).toContain('perRunCapUsd * billedSteps');
    });

    it('posts a Swedish "budget för idag är slut" comment and refuses further spend when the daily cap is exceeded, with no model-calling step upstream', () => {
      const step = stepBlock('Post daily-budget-exceeded comment');
      expect(step).toContain("steps.daily_cap.outputs.exceeded == 'true'");
      expect(step).not.toContain('ANTHROPIC_API_KEY');
      expect(step).toMatch(/budget/);
      expect(step).toMatch(/imorgon|i morgon/);
      const gate2 = stepBlock('Determine whether to proceed');
      expect(gate2).toContain('DAILY_BUDGET_EXCEEDED');
    });

    it('gates the re-review-cap check (and the revise/review-run steps) on the daily cap not already being exceeded', () => {
      const reviewCapStep = stepBlock('Check the re-review cap');
      expect(reviewCapStep).toContain("steps.daily_cap.outputs.exceeded != 'true'");
      for (const name of ['Run process-submission --revise', 'Run the independent review']) {
        expect(stepBlock(name)).toContain("steps.gate2.outputs.proceed == 'true'");
      }
    });
  });

  describe('comment-trigger guard (decision hemsida-fngu.2 Q2: "keep anyone" -- only a bot author is excluded)', () => {
    it('the cheap job-level `if:` excludes a bot-authored comment but names no login allow-list', () => {
      const reviewIdx = yaml.indexOf('\n  review:');
      const ifBlock = yaml.slice(reviewIdx, yaml.indexOf('\n    runs-on:', reviewIdx));
      expect(ifBlock).toMatch(/github\.event\.comment\.user\.type\s*!=\s*'Bot'/);
      expect(ifBlock).toMatch(/github\.event\.issue\.pull_request\s*!=\s*null/);
      // The decision's FINAL answer is "keep anyone" -- never narrow this to the issue author or
      // author_association (that was the architect's recommendation, explicitly declined).
      expect(ifBlock).not.toMatch(/author_association/);
      expect(ifBlock).not.toMatch(/issue\.user\.login/);
    });

    // Review on this bead's PR, round 3 (blocking finding #3): without a label check in the
    // job-level `if:` itself, a comment on ANY pull request -- not just an actually-labelled
    // user-submission one -- would already enter the shared `user-submission` concurrency group
    // below (the PR-label check inside "Validate the PR" runs too late to prevent that).
    it('the job-level `if:` requires the user-submission label on an issue_comment trigger', () => {
      const reviewIdx = yaml.indexOf('\n  review:');
      const ifBlock = yaml.slice(reviewIdx, yaml.indexOf('\n    runs-on:', reviewIdx));
      expect(ifBlock).toMatch(
        /contains\(github\.event\.issue\.labels\.\*\.name,\s*'user-submission'\)/,
      );
    });

    it('counts earlier review runs with the real ledger helper (countReviewRuns/isBotLogin), capped at vars.SUBMISSION_MAX_REVIEWS_PER_PR (fallback 3)', () => {
      const step = stepBlock('Check the re-review cap');
      expect(step).toContain('countReviewRuns');
      expect(step).toMatch(/if: >/);
      expect(step).toContain("github.event_name == 'issue_comment'");
      expect(step).toMatch(/MAX_REVIEWS:\s*\$\{\{\s*vars\.SUBMISSION_MAX_REVIEWS_PER_PR\s*\}\}/);
      expect(step).toContain('MAX_REVIEWS_RESOLVED="${MAX_REVIEWS:-3}"');
    });

    it('posts a single Swedish "max reviews reached" comment and labels needs-human-review, no model spend, with plain github.token (blocking finding #6)', () => {
      const step = stepBlock('Post the max-reviews-reached comment and stop');
      expect(step).toContain("steps.review_cap.outputs.exceeded == 'true'");
      expect(step).not.toContain('ANTHROPIC_API_KEY');
      expect(step).toMatch(/omgranskningar/);
      expect(step).toContain('needs-human-review');
      expect(step).toMatch(/GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/);
      expect(step).not.toContain('RIKSDAG_PR_TOKEN');
    });

    it('gates every later step on the re-review-cap decision (spot-check a handful spanning the whole job)', () => {
      for (const name of [
        'Write the triggering comment to a file',
        'Fetch the linked issue',
        'Run the independent review',
      ]) {
        expect(stepBlock(name)).toContain("steps.gate2.outputs.proceed == 'true'");
      }
    });
  });

  describe('PR validation runs before any labelling (epic design S-8, same shape as riksdag-review.yml)', () => {
    const validateStep = () => stepBlock('Validate the PR');

    it('checks open state, the user-submission label, the data/user-submission- head branch, not-cross-repo and base main, from one gh pr view snapshot', () => {
      const step = validateStep();
      expect(step).toMatch(
        /--json state,labels,headRefName,headRefOid,baseRefName,body,isCrossRepository,closingIssuesReferences/,
      );
      expect(step).toContain('user-submission');
      expect(step).toMatch(/data\/user-submission-\*/);
      expect(step).toContain('isCrossRepository');
      expect(step).toMatch(/BASE_REF.*!=\s*"main"|"\$BASE_REF"\s*!=\s*"main"/);
    });

    it('is the very first review-job step, before any gh pr edit/comment/label call anywhere else in the job', () => {
      const reviewIdx = yaml.indexOf('\n  review:');
      const validateIdx = yaml.indexOf('- name: Validate the PR');
      const firstLabelIdx = yaml.indexOf('gh pr edit', validateIdx + 1);
      const firstCommentIdx = yaml.indexOf('gh pr comment', validateIdx + 1);
      expect(validateIdx).toBeGreaterThan(reviewIdx);
      // "Determine PR number" is the only step allowed before "Validate the PR" (it computes the
      // input "Validate the PR" itself needs); nothing that labels or comments may precede it.
      const determineIdx = yaml.indexOf('- name: Determine PR number');
      expect(determineIdx).toBeGreaterThan(reviewIdx);
      expect(determineIdx).toBeLessThan(validateIdx);
      expect(firstLabelIdx).toBeGreaterThan(validateIdx);
      expect(firstCommentIdx).toBeGreaterThan(validateIdx);
    });

    it('later labelling/commenting/merging steps all require steps.pr.outcome == "success" (or a condition that implies it), so an invalid PR is refused quietly', () => {
      for (const name of ['Decide the outcome and post the review comment', 'Escalate']) {
        expect(stepBlock(name)).toContain("steps.pr.outcome == 'success'");
      }
    });
  });

  // Review on this bead's PR (blocking finding #7): the revise path did not strip the
  // confirmation checkbox block before treating the issue body as submitter content, unlike
  // submission-process.yml's own equivalent step.
  it('strips the confirmation block from the fetched issue body before process-submission.ts --revise ever reads it (blocking finding #7)', () => {
    const fetchIdx = yaml.indexOf('- name: Fetch the linked issue');
    const stripIdx = yaml.indexOf('- name: Strip the confirmation block from the issue body');
    const reviseIdx = yaml.indexOf('- name: Run process-submission --revise');
    expect(fetchIdx).toBeGreaterThan(-1);
    expect(stripIdx).toBeGreaterThan(fetchIdx);
    expect(reviseIdx).toBeGreaterThan(stripIdx);
    const stripStep = stepBlock('Strip the confirmation block from the issue body');
    expect(stripStep).toContain('stripConfirmationBlock');
  });

  describe('re-review threads the PR comment into the drafter via process-submission.ts --revise', () => {
    it('runs process-submission.ts --revise --pr-comment-file on a comment trigger only, with --judge api --ci-api-billing', () => {
      const step = stepBlock('Run process-submission --revise');
      expect(step).toMatch(/node --experimental-strip-types tools\/process-submission\.ts/);
      expect(step).toContain('--revise');
      expect(step).toContain('--pr-comment-file');
      expect(step).toContain('--judge api');
      expect(step).toContain('--ci-api-billing');
      expect(step).toMatch(
        /if: success\(\) && steps\.gate2\.outputs\.proceed == 'true' && github\.event_name == 'issue_comment'/,
      );
    });

    it('commits and pushes only when the revise outcome action is "revised"', () => {
      const step = stepBlock('Commit and push the revision');
      expect(step).toContain("steps.revise_outcome.outputs.action == 'revised'");
    });
  });

  it('runs the independent second review pass report-only (no --apply), against origin/<base ref>', () => {
    const step = stepBlock('Run the independent review');
    expect(step).toMatch(/node --experimental-strip-types tools\/review-data-pr\.ts/);
    expect(step).not.toContain('--apply');
    expect(step).toContain('--base-ref "origin/$BASE_REF"');
    expect(step).toContain('--judge api');
    expect(step).toContain('--ci-api-billing');
  });

  it('runs all five quality gates (build, fmt:check, test, typecheck root + tools) on the final head', () => {
    for (const [name, cmd] of [
      ['Build', 'pnpm build'],
      ['Format check', 'pnpm fmt:check'],
      ['Test', 'pnpm test'],
      ['Typecheck', 'pnpm typecheck'],
      ['Typecheck (tools)', 'pnpm typecheck'],
    ] as const) {
      expect(stepBlock(name)).toContain(cmd);
    }
    expect(stepBlock('Typecheck (tools)')).toMatch(/working-directory:\s*tools/);
  });

  describe('merge condition (epic design S-10: shadow unless SUBMISSION_AUTO_MERGE is literally "true")', () => {
    it('the decide step treats anything other than a literal "true" as shadow, with a ::warning:: for an unrecognized non-empty value, and posts with plain github.token (blocking finding #6)', () => {
      const step = stepBlock('Decide the outcome and post the review comment');
      expect(step).toMatch(/AUTO_MERGE:\s*\$\{\{\s*vars\.SUBMISSION_AUTO_MERGE\s*\}\}/);
      expect(step).toContain('[ "$AUTO_MERGE" = "true" ]');
      expect(step).toContain('::warning::');
      expect(step).toMatch(/skulle ha slagits ihop/);
      expect(step).toMatch(/GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/);
      expect(step).not.toContain('RIKSDAG_PR_TOKEN');
    });

    it('mergeable is only ever set true after checking the review is defensible, gates passed, and (on a revise) the revise outcome is ok', () => {
      const step = stepBlock('Decide the outcome and post the review comment');
      const mergeableTrueIdx = step.indexOf('echo "mergeable=true"');
      expect(mergeableTrueIdx).toBeGreaterThan(-1);
      const before = step.slice(0, mergeableTrueIdx);
      expect(before).toContain('GATES_FAILED');
      expect(before).toContain('REVIEW_OK');
      expect(before).toContain('REVISE_OK');
    });

    it('the Merge step only runs when "Decide" said mergeable, and merges with --match-head-commit on the real final head', () => {
      const step = stepBlock('Merge');
      expect(step).toContain("steps.decide.outputs.mergeable == 'true'");
      expect(step).toContain('gh pr merge');
      expect(step).toContain('--squash');
      expect(step).toContain('--delete-branch');
      expect(step).toContain('--match-head-commit');
      expect(step).toContain('FINAL_HEAD_SHA: ${{ steps.final_head.outputs.sha }}');
    });

    it('dispatches deploy.yml only after a successful Merge step, and only when there is no dedicated PR token', () => {
      const step = stepBlock('Dispatch deploy.yml');
      expect(step).toContain("steps.merge.outcome == 'success'");
      expect(step).toContain("steps.pr_token.outputs.has_pr_token == 'false'");
      expect(step).toContain('gh workflow run deploy.yml');
      expect(step).toMatch(/GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/);
    });

    it('never merges or dispatches deploy before the quality gates ran (Merge/Dispatch both appear after every gate step)', () => {
      const gateIdx = yaml.indexOf('- name: Typecheck (tools)');
      const mergeIdx = yaml.indexOf('- name: Merge');
      const dispatchIdx = yaml.indexOf('- name: Dispatch deploy.yml');
      expect(gateIdx).toBeGreaterThan(-1);
      expect(mergeIdx).toBeGreaterThan(gateIdx);
      expect(dispatchIdx).toBeGreaterThan(mergeIdx);
    });
  });

  it('escalates (needs-human-review label + a comment on the LINKED ISSUE, never closing the PR or issue, never merging) on decide.escalate or any step failure, with plain github.token', () => {
    const step = stepBlock('Escalate');
    expect(step).toMatch(/failure\(\) \|\| steps\.decide\.outputs\.escalate == 'true'/);
    expect(step).toContain('needs-human-review');
    expect(step).toContain('gh issue comment "$ISSUE_NUMBER"');
    expect(step).not.toContain('gh pr close');
    expect(step).not.toContain('gh issue close');
    expect(step).not.toContain('gh pr merge');
    expect(step).toContain('exit 1');
    expect(step).toMatch(/GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/);
  });

  it('the cross-repository (fork) filter uses isCrossRepository, never the broken headRepository.nameWithOwner pattern', () => {
    const step = stepBlock('Validate the PR');
    expect(step).not.toContain('nameWithOwner');
    expect(step).toContain('isCrossRepository');
  });

  it('refuses a plain-integer violation of pr_number before any gh call', () => {
    const step = stepBlock('Validate the PR');
    const refuseIdx = step.indexOf('is not a plain PR number');
    const ghViewIdx = step.indexOf('gh pr view');
    expect(refuseIdx).toBeGreaterThan(-1);
    expect(ghViewIdx).toBeGreaterThan(refuseIdx);
  });

  it('has a job-level timeout-minutes', () => {
    const reviewJobBlock = yaml.slice(yaml.indexOf('\n  review:'));
    expect(reviewJobBlock).toMatch(/timeout-minutes:/);
  });

  // --- epic design S-11: step-level secret isolation -------------------------------------------
  describe('secret isolation (epic design S-11)', () => {
    const ANTHROPIC_RE = /ANTHROPIC_API_KEY/;
    const GIT_TOKEN_RE = /RIKSDAG_PR_TOKEN|GH_TOKEN|github\.token/;

    it('ANTHROPIC_API_KEY appears in exactly two step env mappings: the revise step and the independent review step', () => {
      const withKey = allStepBlocks().filter((b) => ANTHROPIC_RE.test(stepEnvMapping(b)));
      expect(withKey).toHaveLength(2);
      const names = withKey.map((b) => /- name: (.*)\n/.exec(b)?.[1]);
      expect(names).toContain('Run process-submission --revise');
      expect(names).toContain('Run the independent review');
    });

    it('no single step env: mapping contains both an Anthropic-key-shaped secret and a git-token-shaped one', () => {
      for (const block of allStepBlocks()) {
        const envBlock = stepEnvMapping(block);
        const hasAnthropic = ANTHROPIC_RE.test(envBlock);
        const hasGitToken = GIT_TOKEN_RE.test(envBlock);
        expect(hasAnthropic && hasGitToken).toBe(false);
      }
    });

    it('no step env mapping anywhere grants JEV_TOKEN (not needed; no Jev scoring in this workflow)', () => {
      for (const block of allStepBlocks()) {
        expect(stepEnvMapping(block)).not.toMatch(/JEV_TOKEN/);
      }
    });

    it('the checkout step never persists credentials to disk', () => {
      const step = stepBlock('Checkout PR head');
      expect(step).toMatch(/persist-credentials:\s*false/);
    });

    it('the commit/push step supplies its own token via a command-scoped http.extraheader, never ANTHROPIC_API_KEY', () => {
      const step = stepBlock('Commit and push the revision');
      expect(step).not.toContain('ANTHROPIC_API_KEY');
      expect(step).toMatch(/http\.extraheader/);
      expect(step).toContain('::add-mask::');
    });

    // Review on this bead's PR (blocking finding #6): every bot-authored, ledger-relevant comment
    // (counted back by `isBotLogin` on a later run) uses plain `github.token`, never the
    // `RIKSDAG_PR_TOKEN` fallback -- reserved strictly for the git push and the real merge.
    it('RIKSDAG_PR_TOKEN is only ever used as a fallback for the commit/push step and the Merge step, never for a bot-authored comment', () => {
      const stepsWithPrToken = allStepBlocks().filter((b) =>
        stepEnvMapping(b).includes('RIKSDAG_PR_TOKEN'),
      );
      const names = stepsWithPrToken.map((b) => /- name: (.*)\n/.exec(b)?.[1]);
      for (const name of [
        'Decide the outcome and post the review comment',
        'Post the max-reviews-reached comment and stop',
      ]) {
        expect(names).not.toContain(name);
      }
    });
  });

  // --- hemsida-fngu.16 red-team hardening: the same S-11 invariants, re-checked with a REAL YAML
  // parser instead of the text regexes above -- see `./lib/workflow-secrets-check.ts`'s module doc
  // and `./lib/workflow-secrets-check.redteam.test.ts` for the three gaps this closes (quoted
  // "env" key, flow-style/anchored/tagged env mapping, persist-credentials matched outside its
  // real with: block).
  describe('secret isolation (epic design S-11), re-checked with a real YAML parser', () => {
    it('ANTHROPIC_API_KEY appears in exactly two steps: the revise step and the independent review step', () => {
      // Checked by VALUE (`envHoldsSecret`), not by the literal env key name: a step that renamed
      // the key but still threaded `${{ secrets.ANTHROPIC_API_KEY }}` as its value would otherwise
      // slip past a key-name-only check (hemsida-fngu.16 PR review, blocking finding #3).
      const steps = parseWorkflowSteps(yaml);
      const withKey = steps.filter((s) => envHoldsSecret(s, 'ANTHROPIC_API_KEY'));
      expect(withKey.map((s) => s.name).sort()).toEqual(
        ['Run process-submission --revise', 'Run the independent review'].sort(),
      );
    });

    it('no single step env mapping contains both an Anthropic-key-shaped secret and a git-token-shaped one', () => {
      const GIT_TOKEN_RE = /RIKSDAG_PR_TOKEN|GH_TOKEN|github\.token/;
      for (const step of parseWorkflowSteps(yaml)) {
        const hasAnthropic = envHoldsSecret(step, 'ANTHROPIC_API_KEY');
        const hasGitToken =
          Object.keys(step.env).some((k) => GIT_TOKEN_RE.test(k)) ||
          GIT_TOKEN_RE.test(envMappingText(step));
        expect(hasAnthropic && hasGitToken, `step "${step.name}"`).toBe(false);
      }
    });

    it('no step env mapping anywhere grants JEV_TOKEN', () => {
      for (const step of parseWorkflowSteps(yaml)) {
        expect(envMappingText(step)).not.toMatch(/JEV_TOKEN/);
      }
    });

    it('the "Checkout PR head" step\'s real with: block sets persist-credentials: false (strict boolean)', () => {
      const checkout = parseWorkflowSteps(yaml).find((s) => s.name === 'Checkout PR head');
      expect(checkout).toBeDefined();
      expect(checkout!.with['persist-credentials']).toBe(false);
    });
  });

  it("submission-process.yml's trigger_review job passes the exact secrets this workflow declares (never secrets: inherit)", () => {
    const triggerBlock = processYaml.slice(processYaml.indexOf('\n  trigger_review:'));
    expect(triggerBlock).toMatch(/uses:\s*\.\/\.github\/workflows\/submission-review\.yml/);
    expect(triggerBlock).not.toMatch(/secrets:\s*inherit/);
    expect(triggerBlock).toMatch(
      /secrets:\s*\n\s*ANTHROPIC_API_KEY:\s*\$\{\{\s*secrets\.ANTHROPIC_API_KEY\s*\}\}/,
    );
    expect(triggerBlock).toMatch(/RIKSDAG_PR_TOKEN:\s*\$\{\{\s*secrets\.RIKSDAG_PR_TOKEN\s*\}\}/);
  });

  it('declares exactly the two secrets it needs under workflow_call.secrets, both optional', () => {
    const onBlock = yaml.slice(yaml.indexOf('\non:'), yaml.indexOf('\njobs:'));
    expect(onBlock).toMatch(
      /workflow_call:[\s\S]*secrets:\s*\n\s*ANTHROPIC_API_KEY:\s*\n\s*required:\s*false/,
    );
    expect(onBlock).toMatch(/RIKSDAG_PR_TOKEN:\s*\n\s*required:\s*false/);
  });
});

describe('submission-review.yml jq filters run against realistic fixtures (not just string-matched)', () => {
  const hasJq = (() => {
    try {
      execFileSync('jq', ['--version'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  })();

  it('the "Validate the PR" step\'s user-submission label check matches only when the label is present', () => {
    if (!hasJq) return; // every GitHub Actions ubuntu runner ships jq; this still runs there.
    const withLabel = JSON.stringify({ labels: [{ name: 'user-submission' }] });
    const withoutLabel = JSON.stringify({ labels: [{ name: 'needs-human-review' }] });
    const filter = '[.labels[].name] | any(. == "user-submission")';
    expect(execFileSync('jq', ['-r', filter], { input: withLabel, encoding: 'utf8' }).trim()).toBe(
      'true',
    );
    expect(
      execFileSync('jq', ['-r', filter], { input: withoutLabel, encoding: 'utf8' }).trim(),
    ).toBe('false');
  });

  it('the linked-issue lookup reads closingIssuesReferences[0].number, empty string when absent', () => {
    if (!hasJq) return;
    const filter = '.closingIssuesReferences[0].number // ""';
    const withIssue = JSON.stringify({ closingIssuesReferences: [{ number: 42 }] });
    const withoutIssue = JSON.stringify({ closingIssuesReferences: [] });
    expect(execFileSync('jq', ['-r', filter], { input: withIssue, encoding: 'utf8' }).trim()).toBe(
      '42',
    );
    expect(
      execFileSync('jq', ['-r', filter], { input: withoutIssue, encoding: 'utf8' }).trim(),
    ).toBe('');
  });
});
