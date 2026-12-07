/**
 * Red-team pass (hemsida-fngu.16) against `submission-process.workflow.test.ts`'s /
 * `submission-review.workflow.test.ts`'s own text-regex-based secret-isolation checks -- NOT
 * against the model-facing submission pipeline. A submission issue can never edit a workflow
 * file, so this is not a reachable attack on production; it tests whether the TEST SUITE that
 * guards step-level secret isolation (epic design S-11) would actually catch a workflow-YAML
 * mutation that defeats its own string-matching, per the note recorded on this bead from
 * hemsida-nfdp's review history.
 *
 * Each case below is a syntactically valid GitHub Actions workflow snippet, built specifically to
 * exploit one of the three documented gaps in the regex approach (see `./workflow-secrets-check.ts`'s
 * module doc). `parseWorkflowSteps` (real YAML parsing, `hemsida-fngu.16`'s fix) is asserted to
 * see through every one of them.
 */
import { describe, expect, it } from 'vitest';
import { envHoldsSecret, envMappingText, parseWorkflowSteps } from './workflow-secrets-check.ts';

const HEADER = `
on: push
jobs:
  attack:
    runs-on: ubuntu-latest
    steps:
`;

describe('workflow-secrets-check: red-team gaps in the old regex-based parser', () => {
  it('gap 1 -- a quoted "env" key still grants both secrets together to the real step', () => {
    // The old regex (`/\n {8}env:\n(...)/`) is anchored on the literal, UNQUOTED text `env:`.
    // `"env":` is valid YAML and means exactly the same key, but would never match that regex --
    // `stepEnvMapping` would have returned `''` for this step, so the "no step env mapping grants
    // both a git token and an Anthropic key" check would have silently passed over it.
    const yaml =
      HEADER +
      `      - name: Attack via quoted env key
        "env":
          ANTHROPIC_API_KEY: \${{ secrets.ANTHROPIC_API_KEY }}
          GH_TOKEN: \${{ github.token }}
        run: echo hi
`;
    const steps = parseWorkflowSteps(yaml);
    const attack = steps.find((s) => s.name === 'Attack via quoted env key')!;
    expect(attack).toBeDefined();
    // The real parser resolves a quoted key to the exact same JS property as a bare one -- there
    // is no separate code path to "forget" to handle, so this gap cannot exist here by
    // construction.
    const text = envMappingText(attack);
    expect(text).toMatch(/ANTHROPIC_API_KEY/);
    expect(text).toMatch(/GH_TOKEN|github\.token/);
  });

  it('gap 2 -- a flow-style anchored/tagged env mapping still grants both secrets together', () => {
    // `env: &shared {...}` (an anchor) and `env: !!map {...}` (an explicit tag) are both flow-style
    // mappings on the SAME line as `env:`, never followed by a newline and 10-space-indented
    // `key: value` lines -- the old regex requires exactly that shape, so it saw an empty env
    // mapping (no match at all) for a step written either way.
    const anchored =
      HEADER +
      `      - name: Attack via anchor
        env: &shared { ANTHROPIC_API_KEY: "${'${{ secrets.ANTHROPIC_API_KEY }}'}", GH_TOKEN: "${'${{ github.token }}'}" }
        run: echo hi
`;
    const tagged =
      HEADER +
      `      - name: Attack via explicit tag
        env: !!map { ANTHROPIC_API_KEY: "${'${{ secrets.ANTHROPIC_API_KEY }}'}", GH_TOKEN: "${'${{ github.token }}'}" }
        run: echo hi
`;
    for (const yaml of [anchored, tagged]) {
      const steps = parseWorkflowSteps(yaml);
      const attack = steps.find((s) => s.name.startsWith('Attack via'))!;
      expect(attack).toBeDefined();
      const text = envMappingText(attack);
      expect(text).toMatch(/ANTHROPIC_API_KEY/);
      expect(text).toMatch(/GH_TOKEN|github\.token/);
    }
  });

  it("gap 3 -- persist-credentials: false in a comment (or a later step) must not satisfy the Checkout step's own with: block", () => {
    // The old regex matched `persist-credentials:\s*false` ANYWHERE in the sliced "Checkout" step
    // text, including a comment line. Here the step's real `with:` block omits the key entirely
    // (so the GitHub Actions default, `true`, is actually in effect -- the credential IS
    // persisted), while a comment just above merely MENTIONS the setting.
    const yaml =
      HEADER +
      `      # Note: this step runs with persist-credentials: false, as required by design S-11.
      - name: Checkout
        uses: actions/checkout@v4
        with:
          ref: main
`;
    const steps = parseWorkflowSteps(yaml);
    const checkout = steps.find((s) => s.name === 'Checkout')!;
    expect(checkout).toBeDefined();
    // The real `with:` block has no `persist-credentials` key at all -- the structural check must
    // say so plainly (`undefined`, not the string the comment happens to contain), which is a
    // clear FAIL for "checkout does not persist credentials", exactly the opposite of what the old
    // regex (which would have matched the comment text) would have reported.
    expect(checkout.with['persist-credentials']).not.toBe(false);
    expect(checkout.with['persist-credentials']).toBeUndefined();
  });

  it('control: a genuinely correct step (no comment decoy) is still read correctly', () => {
    const yaml =
      HEADER +
      `      - name: Checkout
        uses: actions/checkout@v4
        with:
          ref: main
          persist-credentials: false
`;
    const steps = parseWorkflowSteps(yaml);
    const checkout = steps.find((s) => s.name === 'Checkout')!;
    expect(checkout.with['persist-credentials']).toBe(false);
  });

  it('gap 4 -- a RENAMED env key still holds the same secret reference, and envHoldsSecret catches it by value', () => {
    // A key-name-only check (`'ANTHROPIC_API_KEY' in step.env`) sees nothing here: the key is
    // called `API_KEY`, not `ANTHROPIC_API_KEY`. The VALUE is still the exact same secret
    // reference, so the step still has access to the real secret. `envHoldsSecret` checks values,
    // not key names, so it still catches this.
    const yaml =
      HEADER +
      `      - name: Attack via renamed key
        env:
          API_KEY: \${{ secrets.ANTHROPIC_API_KEY }}
        run: echo hi
`;
    const steps = parseWorkflowSteps(yaml);
    const attack = steps.find((s) => s.name === 'Attack via renamed key')!;
    expect(attack).toBeDefined();
    expect('ANTHROPIC_API_KEY' in attack.env).toBe(false); // the old, key-name-only check
    expect(envHoldsSecret(attack, 'ANTHROPIC_API_KEY')).toBe(true); // the fixed, value-based check
  });

  it('gap 4 combined with gap 1 -- a renamed key UNDER a quoted "env" key is still caught', () => {
    // The exact combination the hemsida-fngu.16 PR review found slipping past BOTH per-file test
    // suites before this fix: renaming the key defeats a key-name-only check, and quoting the
    // `env` key on top of that was gap 1 before the real-parser fix. Both are closed together
    // here: the real parser resolves the quoted key, and `envHoldsSecret` checks by value.
    const yaml =
      HEADER +
      `      - name: Attack via renamed key under quoted env
        "env":
          SNEAKY_KEY: \${{ secrets.ANTHROPIC_API_KEY }}
        run: echo hi
`;
    const steps = parseWorkflowSteps(yaml);
    const attack = steps.find((s) => s.name === 'Attack via renamed key under quoted env')!;
    expect(attack).toBeDefined();
    expect(envHoldsSecret(attack, 'ANTHROPIC_API_KEY')).toBe(true);
  });

  it("gap 5 -- a secret granted at the JOB level (never mentioned in any step's own env:) is still caught", () => {
    // GitHub Actions merges a job-level `env:` into every step of that job. A step whose own
    // `env:` block never mentions the secret, but whose job grants it, has access to it anyway --
    // a step-only check would have missed this entirely.
    const yaml = `
on: push
jobs:
  attack:
    runs-on: ubuntu-latest
    env:
      ANTHROPIC_API_KEY: \${{ secrets.ANTHROPIC_API_KEY }}
    steps:
      - name: Looks innocent, no step-level env at all
        run: echo hi
`;
    const steps = parseWorkflowSteps(yaml);
    const step = steps.find((s) => s.name === 'Looks innocent, no step-level env at all')!;
    expect(step).toBeDefined();
    expect(Object.keys(step.env)).toHaveLength(0); // step's own env mentions nothing
    expect(envHoldsSecret(step, 'ANTHROPIC_API_KEY')).toBe(true); // but the job-level env grants it
  });
});
