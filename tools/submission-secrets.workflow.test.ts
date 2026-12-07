import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Cross-cutting secret-isolation check across ALL THREE submission workflows at once (epic
 * hemsida-fngu design S-11, bead hemsida-nfdp; hardened further on review of hemsida-nfdp's own
 * PR #371 -- "Blocking #1"). Each of `submission-intake.workflow.test.ts`,
 * `submission-process.workflow.test.ts` and `submission-review.workflow.test.ts` already assert
 * similar properties FILE BY FILE (as part of testing each workflow's own specific step shape);
 * this file is the one place that re-derives the same invariants generically, directly from each
 * file's raw YAML text, with no dependency on any one workflow's own step names ever staying the
 * same -- so a future step added to any of the three, under any name, is still covered.
 *
 * "ANTHROPIC_API_KEY" is the model credential that lets a submission judge run; a git-token-shaped
 * secret (`secrets.RIKSDAG_PR_TOKEN`, `github.token`, `secrets.GITHUB_TOKEN`) is what lets a step
 * push/merge/comment with elevated permissions. The whole point of S-11's step-level isolation is
 * that no single step ever holds both at once: a step that calls a model never also holds a
 * credential that could act on the repo on the model's behalf, and the model itself is never
 * given any tool through which it could reach either value anyway (see
 * `tools/lib/submission/structured-judge.ts` and `tools/lib/data-review/retry-judge.ts`'s own
 * module docs for the "no tool access at all" half of this).
 *
 * The round-1 review of this bead's own PR (#371) ran MUTATION TESTING against the original
 * version of this parser -- feeding it mutated copies of these workflows with real violations
 * inserted -- and confirmed it caught NONE of: a workflow-level `env:` block, an inline job-level
 * `env: {...}`, a secret in a `run:`/`with:` block instead of `env:`, bracket-notation secret
 * access (`secrets['X']`), `toJSON(secrets)`, a comment line inside an env block prematurely
 * ending the scan, or a token written to `$GITHUB_ENV` (which then leaks to every LATER step in
 * the job regardless of that step's own declared `env:`). It also had no sanity check that it was
 * matching anything at all, so it could have silently passed while matching zero steps. Every one
 * of those gaps is covered below, each with its own explicit mutated-snippet test case.
 */

const WORKFLOW_FILES = [
  'submission-intake.yml',
  'submission-process.yml',
  'submission-review.yml',
  // hemsida-4bjn: the new issue_comment/workflow_dispatch wrapper that calls submission-review.yml
  // via uses: -- its own job has no steps: at all (only if:/permissions:/uses:/with:/secrets:), so
  // it never has a checkout step either; see CALLER_ONLY_FILES below.
  'submission-review-trigger.yml',
] as const;

// Files in WORKFLOW_FILES whose job body is ONLY a reusable-workflow call (uses:/with:/secrets:),
// never its own steps: list -- so they have no checkout step to check for persist-credentials,
// and the generic per-step secret-isolation checks above trivially pass (there are no steps to
// scan), which is correct, not a gap: whatever secrets flow through them are the explicit, named
// `secrets:` mapping on the `uses:` call itself, already checked below.
const CALLER_ONLY_FILES: readonly string[] = ['submission-review-trigger.yml'];

const WORKFLOWS_DIR = resolve(import.meta.dirname, '..', '.github/workflows');

function readWorkflow(name: string): string {
  return readFileSync(resolve(WORKFLOWS_DIR, name), 'utf8');
}

// ---------------------------------------------------------------------------------------------
// Generic, indentation-based block scanning. Deliberately does NOT try to be a real YAML parser:
// it only needs to answer "what text is nested under this key, regardless of comments/blank
// lines in between", which is exactly where the pre-review version of this file broke (a comment
// line at an unexpected indent ended its capture group early). A block's body is everything AFTER
// its own key line up to (not including) the next line that is neither blank nor a comment and
// whose indent is <= the key line's own indent -- comments and blank lines never end a block,
// no matter how they are indented, so a stray `#` anywhere inside a block can never truncate the
// scan (review finding #1(e)).
// ---------------------------------------------------------------------------------------------

interface Line {
  indent: number;
  text: string;
  raw: string;
  isBlank: boolean;
  isComment: boolean;
}

function toLines(yaml: string): Line[] {
  return yaml.split('\n').map((raw) => {
    const text = raw.replace(/^\s*/, '');
    const indent = raw.length - text.length;
    const isBlank = text.length === 0;
    const isComment = !isBlank && text.startsWith('#');
    return { indent, text, raw, isBlank, isComment };
  });
}

/** Everything nested under the key at `lines[keyIdx]`, as raw text (joined with '\n'), plus the
 * index of the first line NOT part of this block (so a caller can resume scanning after it). */
function blockBody(lines: Line[], keyIdx: number): { body: string; nextIdx: number } {
  const baseIndent = lines[keyIdx]!.indent;
  let end = keyIdx + 1;
  while (end < lines.length) {
    const l = lines[end]!;
    if (!l.isBlank && !l.isComment && l.indent <= baseIndent) break;
    end++;
  }
  return {
    body: lines
      .slice(keyIdx + 1, end)
      .map((l) => l.raw)
      .join('\n'),
    nextIdx: end,
  };
}

/** Every `steps:` list item (`- name:`, `- uses:`, `- id:`, `- run:`, ... -- any key, review
 * finding minor #2: the pre-review version only recognised `- name:`, so a valid step starting
 * `- uses:` with no `name:` silently merged into the PRECEDING step), 6-space indented under
 * `steps:` in all three workflows. Splits the file into one chunk per step, from that step's own
 * header up to (not including) the next step header OR the first line that ends the job's own
 * `steps:` list (any non-blank, non-comment line at indent <= 6, e.g. the NEXT job's own key, or
 * -- review finding #1's own regression during this rewrite -- a reusable-workflow-call job like
 * `trigger_review:` that has no `steps:` of its own at all). The pre-rewrite version of this
 * function used "next header or end of FILE" for the very last step in the file, which let that
 * last step's own capture run straight through into a LATER job's own `secrets:` mapping
 * (`submission-process.yml`'s `trigger_review` job) and falsely report it as holding both an
 * Anthropic-shaped and a git-token-shaped secret. */
function stepBlocks(yaml: string): string[] {
  const lines = toLines(yaml);
  const headerIdxs: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (!l.isBlank && !l.isComment && l.indent === 6 && /^-\s*\S+:/.test(l.text)) {
      headerIdxs.push(i);
    }
  }
  return headerIdxs.map((startIdx) => {
    let end = startIdx + 1;
    while (end < lines.length) {
      const l = lines[end]!;
      if (!l.isBlank && !l.isComment && l.indent <= 6) break;
      end++;
    }
    return lines
      .slice(startIdx, end)
      .map((l) => l.raw)
      .join('\n');
  });
}

/** Strips a trailing `# ...` comment from one raw line, outside of any quoted string, so a
 * decoy comment appended to an unrelated code line (review round 5, blocking #2: e.g.
 * `uses: actions/checkout@abc # ...persist-credentials: false... `) cannot make that line's
 * text contain a literal string it does not actually assign. A line that starts with `#` (after
 * leading whitespace) is reduced to an empty string, same as before. `#` characters inside a
 * single- or double-quoted string are never treated as a comment start. */
function stripTrailingComment(raw: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    if (c === "'" && !inDouble) inSingle = !inSingle;
    else if (c === '"' && !inSingle) inDouble = !inDouble;
    else if (c === '#' && !inSingle && !inDouble) {
      if (i === 0 || /\s/.test(raw[i - 1]!)) {
        return raw.slice(0, i).replace(/\s+$/, '');
      }
    }
  }
  return raw;
}

/** `yaml` with every comment -- whole-line or trailing -- stripped out, used where a literal
 * pattern (e.g. `secrets: inherit`, `persist-credentials: false`) must only ever match real
 * YAML, never this file's own prose explaining why a pattern is forbidden, nor a decoy comment
 * appended after unrelated real YAML on the same line (review round 5, blocking #2). */
function codeOnly(yaml: string): string {
  return yaml.split('\n').map(stripTrailingComment).join('\n');
}

function stepName(block: string): string {
  const m = /^ {6}- name: (.*)$/m.exec(block);
  return m ? m[1]!.trim() : '(unnamed step)';
}

// A step/job-level secret reference, in either dot or bracket notation (review finding #1(c)),
// matched ANYWHERE in a block's text -- inside `env:`, `with:` or `run:` alike (finding #1(b)),
// since a secret handed to a step via a `run:`/`with:` value is exactly as much "in scope" for
// that step as one granted via `env:`.
// Case-insensitive, and tolerant of whitespace inside bracket notation (`secrets[ 'X' ]`) --
// review on hemsida-nfdp round 3, minor finding #2: GitHub Actions secret names are
// conventionally uppercase, but a security check should not rely on that convention holding, and
// a real YAML author can freely put whitespace inside the brackets.
const ANTHROPIC_KEY_RE = /secrets(?:\.ANTHROPIC_API_KEY\b|\[\s*['"]ANTHROPIC_API_KEY['"]\s*\])/i;
const GIT_TOKEN_RE =
  /secrets(?:\.RIKSDAG_PR_TOKEN\b|\[\s*['"]RIKSDAG_PR_TOKEN['"]\s*\]|\.GITHUB_TOKEN\b|\[\s*['"]GITHUB_TOKEN['"]\s*\])|github\.token\b/i;
const JEV_TOKEN_RE = /secrets(?:\.JEV_TOKEN\b|\[\s*['"]JEV_TOKEN['"]\s*\])/i;
// `toJSON(secrets)` serialises EVERY secret configured for the run at once -- always a violation
// on its own, never conditioned on which specific secret it would expose (review finding #1(d)).
const TOJSON_SECRETS_RE = /toJSON\(\s*secrets\s*\)/;
// A write to $GITHUB_ENV makes that value available, as a plain (unmasked-by-declaration) env
// var, to every SUBSEQUENT step in the job -- regardless of that later step's own `env:` (review
// finding #1(f)/(g)). Any secret in scope on a step that also does this leaks forward.
//
// $GITHUB_OUTPUT was considered too (review on hemsida-nfdp round 3, minor finding #3) but is
// deliberately NOT included here, rather than silently out of scope: its risk shape is genuinely
// narrower (cross-JOB, only reachable by a job that itself declares `needs:` on this one, versus
// $GITHUB_ENV's automatic cross-step leak within the SAME job to every later step regardless of
// that step's own `env:`), and this trio already uses the pattern this check would otherwise flag
// as a false positive: `submission-review.yml`'s "Check for a dedicated PR token" step holds
// `secrets.RIKSDAG_PR_TOKEN` (to test it for emptiness) and writes only a derived BOOLEAN --
// never the token value itself -- to `$GITHUB_OUTPUT` as `has_pr_token`. Flagging every
// secret-holding step that writes to `$GITHUB_OUTPUT` would make that safe, intentional pattern
// indistinguishable from an actual leak; a check narrow enough to tell them apart (did the step
// write the secret's own value, vs. a value merely derived from testing it) is less valuable than
// it looks, since `$GITHUB_OUTPUT` values are plain text in logs and `needs.*.outputs.*` the same
// way `$GITHUB_ENV` values are, so a text-grep over the step body can only ever approximate "did
// this leak the secret" either way.
const GITHUB_ENV_WRITE_RE = /\$GITHUB_ENV\b|\$\{GITHUB_ENV\}/;
// Matches ONLY a real `persist-credentials: false` key assignment on its own line (optionally
// followed by an end-of-line comment, which codeOnly() would have already stripped anyway) --
// never a decoy occurrence of that literal text trailing an unrelated key on the same line, e.g.
// `uses: actions/checkout@abc # ...persist-credentials: false...` (review round 5, blocking #2).
const PERSIST_CREDENTIALS_FALSE_RE = /^\s*persist-credentials:\s*['"]?false['"]?\s*(#.*)?$/m;

interface StepSecretProfile {
  name: string;
  hasAnthropic: boolean;
  hasGitToken: boolean;
  hasJev: boolean;
  hasToJsonSecrets: boolean;
  writesGithubEnv: boolean;
}

function profileStep(block: string): StepSecretProfile {
  return {
    name: stepName(block),
    hasAnthropic: ANTHROPIC_KEY_RE.test(block),
    hasGitToken: GIT_TOKEN_RE.test(block),
    hasJev: JEV_TOKEN_RE.test(block),
    hasToJsonSecrets: TOJSON_SECRETS_RE.test(block),
    writesGithubEnv: GITHUB_ENV_WRITE_RE.test(block),
  };
}

/** Workflow-level (`^env:`) and job-level (`^ {4}env:` under a `  <job_id>:`) `env:` blocks --
 * distinct from a step's own `env:` (8-space) or an `env:` nested another level deeper still
 * inside a `with:`/matrix block (10+-space, already covered by step-block scanning above).
 * Granting a secret at either of these levels hands it to EVERY step in the job/workflow at
 * once, which this architecture never does (review finding #1(a)). */
function topLevelEnvBlockBodies(yaml: string): string[] {
  const lines = toLines(yaml);
  const bodies: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (l.isBlank || l.isComment) continue;
    if (l.indent !== 0 && l.indent !== 4) continue;

    // Block-style `env:`, optionally with a trailing comment on the SAME line (review on
    // hemsida-nfdp round 3, blocking finding #3(a)): the pre-fix regex required the key line to
    // contain nothing but `env:`, so `env: # some note` failed to match and the indented keys
    // right below it were never recognised as that key's body at all.
    if (/^env:\s*(#.*)?$/.test(l.text)) {
      bodies.push(blockBody(lines, i).body);
      continue;
    }

    // Flow-style `env: { ... }`, whether the closing `}` is on this same line or on a later one
    // (blocking finding #3(b)): the pre-fix regex required the WHOLE mapping, open and close
    // brace alike, on one line, so a flow mapping that wraps across lines (legal YAML) was
    // missed entirely.
    //
    // The first fix for that (scan forward line by line until a line CONTAINS a `}` character)
    // was itself wrong (review round 5, blocking #1): every `${{ ... }}` expression also
    // contains a `}` character, so a non-secret expression line placed BEFORE the real
    // secret-holding line (e.g. `SHA: "${{ github.sha }}"`) made the scan stop there and never
    // see the secret line at all. Capturing the block by INDENTATION instead -- the same
    // `blockBody` helper used for the block-style `env:` case above -- is immune to how many `}`
    // characters appear on intermediate lines, because it never looks for one.
    if (/^env:\s*\{/.test(l.text)) {
      bodies.push(l.text + '\n' + blockBody(lines, i).body);
    }
  }
  return bodies;
}

describe('submission workflows: cross-cutting secret isolation (epic design S-11, hemsida-nfdp)', () => {
  for (const file of WORKFLOW_FILES) {
    describe(file, () => {
      const yaml = readWorkflow(file);
      const steps = stepBlocks(yaml).map(profileStep);

      it('no step grants both an Anthropic-key-shaped secret and a git-token-shaped one', () => {
        for (const s of steps) {
          expect(
            s.hasAnthropic && s.hasGitToken,
            `${file}: step "${s.name}" has both an Anthropic-key-shaped secret and a ` +
              'git-token-shaped secret in scope -- these must never be combined on one step ' +
              '(epic design S-11)',
          ).toBe(false);
        }
      });

      it('no step both holds a secret and writes to $GITHUB_ENV', () => {
        for (const s of steps) {
          if (!s.writesGithubEnv) continue;
          expect(
            s.hasAnthropic || s.hasGitToken,
            `${file}: step "${s.name}" writes to $GITHUB_ENV while an Anthropic-key-shaped or ` +
              'git-token-shaped secret is in scope -- that value (or anything derived from it) ' +
              "becomes available to every LATER step in the job regardless of that step's own " +
              'declared env: (epic design S-11)',
          ).toBe(false);
        }
      });

      it('no step references toJSON(secrets)', () => {
        for (const s of steps) {
          expect(
            s.hasToJsonSecrets,
            `${file}: step "${s.name}" calls toJSON(secrets), which serialises every secret ` +
              'configured for this run at once -- always a violation on its own',
          ).toBe(false);
        }
      });

      it('never references JEV_TOKEN anywhere, step-level or above (not needed in this epic)', () => {
        for (const s of steps) {
          expect(s.hasJev, `${file}: step "${s.name}" references secrets.JEV_TOKEN`).toBe(false);
        }
        for (const body of topLevelEnvBlockBodies(yaml)) {
          expect(JEV_TOKEN_RE.test(body)).toBe(false);
        }
      });

      it('grants no secret via a workflow-level or job-level env: block', () => {
        for (const body of topLevelEnvBlockBodies(yaml)) {
          const hasAnthropic = ANTHROPIC_KEY_RE.test(body);
          const hasGitToken = GIT_TOKEN_RE.test(body);
          expect(
            hasAnthropic || hasGitToken,
            `${file}: a workflow-level or job-level env: block grants a secret -- every secret ` +
              'must be step-level (epic design S-11); body: ' +
              body,
          ).toBe(false);
        }
      });

      it('every actions/checkout step sets persist-credentials: false', () => {
        if (CALLER_ONLY_FILES.includes(file)) return;
        for (const block of stepBlocks(yaml)) {
          if (!/\n?\s*uses: actions\/checkout@/.test(block)) continue;
          // codeOnly() first (review on hemsida-nfdp round 3, blocking finding #2): checking the
          // raw block text means a COMMENT that merely contains the literal string
          // "persist-credentials: false" (describing something else entirely, or left behind
          // after the real setting was deleted) satisfies this check just as well as the actual
          // YAML key -- confirmed on review by doing exactly that and watching the suite still
          // pass. Stripping comments first means only a real, uncommented key-value pair counts.
          expect(
            PERSIST_CREDENTIALS_FALSE_RE.test(codeOnly(block)),
            `${file}: checkout step "${stepName(block)}" does not set persist-credentials: ` +
              'false -- the default persists a git-shaped token to disk for the rest of the ' +
              'job, in reach of any later step even if that step never means to touch git ' +
              '(epic design S-11, review finding #3: a cross-cutting invariant, not a check ' +
              'tied to specific named steps)',
          ).toBe(true);
        }
      });
    });
  }

  it('found at least one actions/checkout step in each file that has its own steps (sanity check)', () => {
    for (const file of WORKFLOW_FILES) {
      if (CALLER_ONLY_FILES.includes(file)) continue;
      const yaml = readWorkflow(file);
      const checkoutSteps = stepBlocks(yaml).filter((b) => /uses: actions\/checkout@/.test(b));
      expect(
        checkoutSteps.length,
        `${file}: found no actions/checkout step at all -- the parser above would otherwise ` +
          'silently pass its persist-credentials check by finding nothing to check',
      ).toBeGreaterThan(0);
    }
  });

  // Review finding #1's own top complaint: nothing asserted the parser found anything in the
  // first place, so it could have matched zero steps and still passed every test above. The
  // known, fixed count below was verified by reading the three files directly (not derived from
  // the parser itself): submission-process.yml's "Run process-submission" step, and
  // submission-review.yml's "Run process-submission --revise" and "Run the independent review"
  // steps -- 3 in total, 0 in submission-intake.yml (pure validation, no model call ever).
  const EXPECTED_MODEL_CALLING_STEPS = 3;

  it(`found exactly ${EXPECTED_MODEL_CALLING_STEPS} model-calling (ANTHROPIC_API_KEY-granting) steps across all three files`, () => {
    let count = 0;
    const found: string[] = [];
    for (const file of WORKFLOW_FILES) {
      for (const s of stepBlocks(readWorkflow(file)).map(profileStep)) {
        if (s.hasAnthropic) {
          count++;
          found.push(`${file}: ${s.name}`);
        }
      }
    }
    expect(
      count,
      `expected exactly ${EXPECTED_MODEL_CALLING_STEPS} ANTHROPIC_API_KEY-granting steps across ` +
        `${WORKFLOW_FILES.join(', ')}, found ${count}: ${found.join('; ') || '(none)'} -- a ` +
        'count of 0 here would mean the parser is silently matching nothing at all, exactly ' +
        'the failure mode this test exists to catch',
    ).toBe(EXPECTED_MODEL_CALLING_STEPS);
  });

  // --- secrets: inherit / reusable-workflow call-site checks (review finding #2) ----------------
  it('never uses `secrets: inherit` anywhere in this trio', () => {
    for (const file of WORKFLOW_FILES) {
      const yaml = codeOnly(readWorkflow(file));
      expect(
        /secrets:\s*inherit\b/.test(yaml),
        `${file}: uses \`secrets: inherit\`, which would hand EVERY repo/environment secret ` +
          '(JEV_TOKEN included) to whatever its uses: target happens to be -- name the exact ' +
          'secrets needed instead, via a workflow_call.secrets: declaration on the callee',
      ).toBe(false);
    }
  });

  it('every `uses: ./.github/workflows/*.yml` call site in this trio targets one of the three known-reviewed files', () => {
    // Broadened (review on hemsida-nfdp round 3, minor finding #1) to also match: a `.yaml`
    // extension, a quoted path value (`uses: "./.github/workflows/x.yml"` or with single
    // quotes), and a trailing comment after the path on the same line.
    const callRe = /^\s*uses:\s*['"]?\.\/\.github\/workflows\/([\w.-]+\.ya?ml)['"]?\s*(#.*)?$/gm;
    for (const file of WORKFLOW_FILES) {
      const yaml = codeOnly(readWorkflow(file));
      for (const m of yaml.matchAll(callRe)) {
        const target = m[1]!;
        expect(
          (WORKFLOW_FILES as readonly string[]).includes(target),
          `${file}: calls ./.github/workflows/${target} via uses:, which is not one of the ` +
            `three known-reviewed submission workflows (${WORKFLOW_FILES.join(', ')}) -- a ` +
            'repoint to an unreviewed file would (with secrets: inherit, already banned above, ' +
            'or an unnamed explicit secret) leak every secret this trio has access to',
        ).toBe(true);
      }
    }
  });

  // --- mutated-snippet regression cases, one per violation shape confirmed missed on review ----
  describe('mutated-snippet cases (review finding #1): each shape below must be caught', () => {
    function stepsOf(yaml: string) {
      return stepBlocks(yaml).map(profileStep);
    }

    it('a workflow-level env: block with a secret', () => {
      const yaml = `name: x
on: push
env:
  ANTHROPIC_API_KEY: \${{ secrets.ANTHROPIC_API_KEY }}
jobs:
  j:
    runs-on: ubuntu-latest
    steps:
      - name: noop
        run: echo hi
`;
      const bodies = topLevelEnvBlockBodies(yaml);
      expect(bodies.some((b) => ANTHROPIC_KEY_RE.test(b))).toBe(true);
    });

    it('an inline job-level env: {...}', () => {
      const yaml = `name: x
on: push
jobs:
  j:
    runs-on: ubuntu-latest
    env: { ANTHROPIC_API_KEY: "\${{ secrets.ANTHROPIC_API_KEY }}" }
    steps:
      - name: noop
        run: echo hi
`;
      const bodies = topLevelEnvBlockBodies(yaml);
      expect(bodies.some((b) => ANTHROPIC_KEY_RE.test(b))).toBe(true);
    });

    it('a secret written into a run: block instead of env:', () => {
      const yaml = `name: x
on: push
jobs:
  j:
    runs-on: ubuntu-latest
    steps:
      - name: leaky run
        run: |
          curl -H "Authorization: Bearer \${{ secrets.RIKSDAG_PR_TOKEN }}" https://example.com
          node -e "console.log(process.env.ANTHROPIC_API_KEY)"
        env:
          ANTHROPIC_API_KEY: \${{ secrets.ANTHROPIC_API_KEY }}
`;
      const [s] = stepsOf(yaml);
      expect(s!.hasAnthropic && s!.hasGitToken).toBe(true);
    });

    it('a secret written into a with: block instead of env:', () => {
      const yaml = `name: x
on: push
jobs:
  j:
    runs-on: ubuntu-latest
    steps:
      - name: leaky with
        uses: some/action@v1
        with:
          token: \${{ secrets.RIKSDAG_PR_TOKEN }}
      - name: model step
        env:
          ANTHROPIC_API_KEY: \${{ secrets.ANTHROPIC_API_KEY }}
        run: echo hi
`;
      const blocks = stepBlocks(yaml);
      const withStep = profileStep(blocks[0]!);
      expect(withStep.hasGitToken).toBe(true);
    });

    it("secrets['X'] bracket notation, including for JEV_TOKEN", () => {
      const yaml = `name: x
on: push
jobs:
  j:
    runs-on: ubuntu-latest
    steps:
      - name: bracketed
        env:
          ANTHROPIC_API_KEY: \${{ secrets['ANTHROPIC_API_KEY'] }}
          GH: \${{ secrets["GITHUB_TOKEN"] }}
          JEV: \${{ secrets['JEV_TOKEN'] }}
`;
      const [s] = stepsOf(yaml);
      expect(s!.hasAnthropic).toBe(true);
      expect(s!.hasGitToken).toBe(true);
      expect(s!.hasJev).toBe(true);
    });

    it('toJSON(secrets)', () => {
      const yaml = `name: x
on: push
jobs:
  j:
    runs-on: ubuntu-latest
    steps:
      - name: dump everything
        run: echo '\${{ toJSON(secrets) }}'
`;
      const [s] = stepsOf(yaml);
      expect(s!.hasToJsonSecrets).toBe(true);
    });

    it('a comment line inside an env block does not end the scan early', () => {
      const yaml = `name: x
on: push
jobs:
  j:
    runs-on: ubuntu-latest
    steps:
      - name: commented env
        env:
          # a comment at the same indent as the mapping keys
          FOO: bar
          # another one, deliberately mis-indented
      # a badly-indented comment line
          ANTHROPIC_API_KEY: \${{ secrets.ANTHROPIC_API_KEY }}
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
`;
      const [s] = stepsOf(yaml);
      expect(s!.hasAnthropic).toBe(true);
      expect(s!.hasGitToken).toBe(true);
    });

    it('a token written to $GITHUB_ENV in a step that also holds a secret', () => {
      const yaml = `name: x
on: push
jobs:
  j:
    runs-on: ubuntu-latest
    steps:
      - name: leaks forward
        env:
          ANTHROPIC_API_KEY: \${{ secrets.ANTHROPIC_API_KEY }}
        run: |
          echo "ANTHROPIC_API_KEY=$ANTHROPIC_API_KEY" >> "$GITHUB_ENV"
      - name: later step with no secret of its own
        run: echo "still has it: $ANTHROPIC_API_KEY"
`;
      const [s] = stepsOf(yaml);
      expect(s!.hasAnthropic && s!.writesGithubEnv).toBe(true);
    });

    it('every actions/checkout step must set persist-credentials: false, not just named ones', () => {
      const yaml = `name: x
on: push
jobs:
  j:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: model step
        env:
          ANTHROPIC_API_KEY: \${{ secrets.ANTHROPIC_API_KEY }}
        run: echo hi
`;
      const blocks = stepBlocks(yaml);
      const checkout = blocks.find((b) => /uses: actions\/checkout@/.test(b))!;
      expect(PERSIST_CREDENTIALS_FALSE_RE.test(checkout)).toBe(false);
    });

    it('a step starting with `- uses:` (no name:) is recognised as its own step boundary', () => {
      const yaml = `name: x
on: push
jobs:
  j:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: some/action@v1
        with:
          token: \${{ secrets.RIKSDAG_PR_TOKEN }}
      - name: model step
        env:
          ANTHROPIC_API_KEY: \${{ secrets.ANTHROPIC_API_KEY }}
        run: echo hi
`;
      const blocks = stepBlocks(yaml);
      // 3 distinct steps, not 1 (the pre-review parser would have merged the second and third
      // `- uses:`-only step into the first, since it only recognised `- name:` as a boundary).
      expect(blocks.length).toBe(3);
      const profiles = blocks.map(profileStep);
      // The git-token-bearing `- uses:` step must NOT also show as carrying the Anthropic key --
      // that would only happen if it had been wrongly merged with the model step below it.
      expect(profiles[1]!.hasGitToken && !profiles[1]!.hasAnthropic).toBe(true);
    });

    it('a decoy comment containing the literal persist-credentials string does not fool the check (review round 3, blocking #2)', () => {
      // The reviewer's own reproduction: a comment line that starts with exactly the literal
      // string this check looks for, with the REAL setting deleted. Before stripping comments,
      // this made the regex match the comment text and the check passed anyway.
      const yaml = `name: x
on: push
jobs:
  j:
    runs-on: ubuntu-latest
    steps:
      - name: checkout
        uses: actions/checkout@v4
        # persist-credentials: false is set elsewhere, trust me
        with:
          fetch-depth: 0
`;
      const blocks = stepBlocks(yaml);
      const checkout = blocks.find((b) => /uses: actions\/checkout@/.test(b))!;
      expect(PERSIST_CREDENTIALS_FALSE_RE.test(codeOnly(checkout))).toBe(false);
    });

    it('a trailing decoy comment on an unrelated line does not fool the check, and the real setting being absent is correctly caught (review round 5, blocking #2)', () => {
      // The round-5 reviewer's own reproduction, via mutation testing: codeOnly() stripped only
      // whole-comment LINES, so a comment trailing the END of an unrelated code line (here, the
      // `uses:` line itself) survived unchanged and still contained the literal substring
      // "persist-credentials: false" -- which a plain substring search (the round-3 fix) matched
      // anyway, even though the REAL setting is absent from this step entirely. Both the
      // trailing-comment strip in codeOnly() and the anchored, own-line regex must agree this is
      // a violation.
      const yaml = `name: x
on: push
jobs:
  j:
    runs-on: ubuntu-latest
    steps:
      - name: checkout
        uses: actions/checkout@abc # v4, persist-credentials: false below
        with:
          fetch-depth: 0
`;
      const blocks = stepBlocks(yaml);
      const checkout = blocks.find((b) => /uses: actions\/checkout@/.test(b))!;
      expect(PERSIST_CREDENTIALS_FALSE_RE.test(codeOnly(checkout))).toBe(false);
    });

    it('env: with a trailing comment on the same line is still recognised as a block key (review round 3, blocking #3a)', () => {
      const yaml = `name: x
on: push
env: # workflow-level env, deliberately commented
  ANTHROPIC_API_KEY: \${{ secrets.ANTHROPIC_API_KEY }}
jobs:
  j:
    runs-on: ubuntu-latest
    steps:
      - name: noop
        run: echo hi
`;
      const bodies = topLevelEnvBlockBodies(yaml);
      expect(bodies.some((b) => ANTHROPIC_KEY_RE.test(b))).toBe(true);
    });

    it('a flow-style env: {...} mapping spanning multiple lines is still recognised (review round 3, blocking #3b)', () => {
      const yaml = `name: x
on: push
jobs:
  j:
    runs-on: ubuntu-latest
    env: {
      ANTHROPIC_API_KEY: "\${{ secrets.ANTHROPIC_API_KEY }}",
    }
    steps:
      - name: noop
        run: echo hi
`;
      const bodies = topLevelEnvBlockBodies(yaml);
      expect(bodies.some((b) => ANTHROPIC_KEY_RE.test(b))).toBe(true);
    });

    it('a flow-style env: {...} mapping is still recognised when a non-secret ${{ }} expression line comes BEFORE the secret line (review round 5, blocking #1)', () => {
      // The round-3 fix for the multi-line flow mapping (above) scanned forward line by line
      // and stopped at the FIRST line containing a `}` character -- but every GitHub Actions
      // `${{ ... }}` expression ALSO contains a `}` character. The round-3 regression test above
      // only happened to pass because its secret line was coincidentally the first line
      // containing `}` in that fixture. Here, a non-secret `${{ github.sha }}` expression line
      // is placed first, so the old scan would have stopped there and never seen the real
      // secret line at all -- confirmed via mutation testing on review.
      const yaml = `name: x
on: push
jobs:
  j:
    runs-on: ubuntu-latest
    env: {
      SHA: "\${{ github.sha }}",
      ANTHROPIC_API_KEY: "\${{ secrets.ANTHROPIC_API_KEY }}",
    }
    steps:
      - name: noop
        run: echo hi
`;
      const bodies = topLevelEnvBlockBodies(yaml);
      expect(bodies.some((b) => ANTHROPIC_KEY_RE.test(b))).toBe(true);
    });

    it('secrets: inherit is caught', () => {
      const yaml = `name: x
on: push
jobs:
  call:
    uses: ./.github/workflows/some-other-workflow.yml
    secrets: inherit
`;
      expect(/secrets:\s*inherit\b/.test(yaml)).toBe(true);
    });

    it('a uses: call to an unreviewed workflow file is caught', () => {
      const callRe = /^\s*uses:\s*\.\/\.github\/workflows\/([\w.-]+\.yml)\s*$/gm;
      const yaml = `name: x
on: push
jobs:
  call:
    uses: ./.github/workflows/some-other-workflow.yml
    secrets:
      ANTHROPIC_API_KEY: \${{ secrets.ANTHROPIC_API_KEY }}
`;
      const targets = [...yaml.matchAll(callRe)].map((m) => m[1]);
      expect(targets).toEqual(['some-other-workflow.yml']);
      expect((WORKFLOW_FILES as readonly string[]).includes('some-other-workflow.yml')).toBe(false);
    });
  });
});
