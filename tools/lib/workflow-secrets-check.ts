/**
 * Real-YAML-parser-based secret-isolation checks for GitHub Actions workflow files (epic
 * hemsida-fngu, bead hemsida-fngu.16's red-team pass).
 *
 * `submission-process.workflow.test.ts` / `submission-review.workflow.test.ts` originally checked
 * step-level secret isolation (epic design S-11) with hand-rolled regexes over the raw YAML text
 * (`stepBlock`/`allStepBlocks`/`stepEnvMapping`). That approach has three known, real gaps a
 * red-team pass against the TEST SUITE ITSELF (not the model-facing pipeline — the workflow file
 * is not attacker-reachable through a submission; this is about whether a future, possibly
 * careless, PR editing the workflow YAML would actually be caught):
 *
 *  1. A quoted `"env":` key (valid YAML, semantically identical to bare `env:`) is invisible to a
 *     regex anchored on the literal text `env:` with no quotes.
 *  2. A flow-style or anchored/tagged mapping -- `env: &shared {A: 1, B: 2}` or
 *     `env: !!map {A: 1, B: 2}` -- never matches the block-style-only regex
 *     `/\n {8}env:\n((?:(?: {10,}.*)?\n)*)/`, which requires `env:` to be followed by a newline
 *     and indented `key: value` lines underneath it. The check silently sees an EMPTY env mapping
 *     for such a step (no match -> `''`), not an error — a step granting two secrets together this
 *     way passes undetected.
 *  3. `persist-credentials:\s*false` is matched ANYWHERE in a step's sliced text, including inside
 *     an unrelated comment line or outside the step's own `with:` block, so a step that merely
 *     *mentions* `persist-credentials: false` in a comment (while the real `with:` block omits it,
 *     leaving the GitHub Actions default `true` in effect) would pass the check while actually
 *     persisting a credential to disk.
 *
 * This module instead parses the workflow with a real YAML parser (`yaml`), so every one of the
 * above is structurally correct by construction: a quoted key is the same JS property as a bare
 * one, an anchor/tag resolves to the same plain object a block mapping would, and
 * `step.with?.['persist-credentials']` is read from the actual parsed `with:` object of the actual
 * step, never from surrounding prose.
 *
 * **Two further gaps, found in `hemsida-fngu.16`'s own PR review and fixed here (not left for a
 * follow-up):**
 *
 *  4. An earlier version of this module exposed only `envMappingText`, and the callers checked for
 *     a secret by the LITERAL env key name (e.g. `'ANTHROPIC_API_KEY' in step.env`). A step that
 *     renamed that key to anything else (`API_KEY`, `MY_SECRET`, ...) while still threading the
 *     exact same `${{ secrets.ANTHROPIC_API_KEY }}` reference as its value slipped past that check
 *     undetected. `envHoldsSecret` below checks the env mapping's VALUES for a reference to the
 *     named secret (`secrets.<name>` or `${{ secrets.<name> }}`, any surrounding whitespace),
 *     under any key name, closing this.
 *  5. The same earlier version only ever looked at a STEP's own `env:` block, never a JOB-level
 *     `env:` block (which GitHub Actions merges into every step in that job the same way a
 *     step-level one does). A secret granted at the job level, visible to a step whose own `env:`
 *     block never mentions it, was invisible to every check here. `parseWorkflowSteps` now also
 *     captures each job's own `env:` mapping on every one of its steps (`jobEnv`), and
 *     `envHoldsSecret` checks both the step-level and job-level mappings.
 */
import { parse as parseYaml } from 'yaml';

/** One step of one job, with its `env:`/`with:` mappings resolved to plain JS values (string keys,
 * values coerced to string via YAML's own scalar resolution -- e.g. `persist-credentials: false`
 * parses to the boolean `false`, not the string `"false"`). `jobEnv` is the JOB-level `env:`
 * mapping (identical across every step of the same job), kept separate from the step's own `env`
 * so a caller can tell which level actually granted a secret, but checked together by
 * `envHoldsSecret` since GitHub Actions merges both into the step's real environment. */
export interface WorkflowStep {
  jobId: string;
  name: string;
  env: Record<string, unknown>;
  jobEnv: Record<string, unknown>;
  with: Record<string, unknown>;
}

interface RawStep {
  name?: unknown;
  env?: unknown;
  with?: unknown;
}

interface RawJob {
  env?: unknown;
  steps?: unknown;
}

interface RawWorkflow {
  jobs?: Record<string, RawJob>;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Parses every job's `steps:` list from `yamlText` into flat `WorkflowStep`s. Throws if the text
 * is not valid YAML or has no `jobs:` mapping -- callers want a loud failure, not a silently empty
 * result, if the workflow file itself is malformed (the whole point of this module is to never
 * silently see "no env" the way the regex approach did).
 */
export function parseWorkflowSteps(yamlText: string): WorkflowStep[] {
  const doc = parseYaml(yamlText) as RawWorkflow;
  if (!doc || typeof doc !== 'object' || !doc.jobs) {
    throw new Error('parseWorkflowSteps: no top-level `jobs:` mapping found');
  }
  const out: WorkflowStep[] = [];
  for (const [jobId, job] of Object.entries(doc.jobs)) {
    const jobEnv = asRecord(job?.env);
    const steps = Array.isArray(job?.steps) ? (job.steps as RawStep[]) : [];
    for (const step of steps) {
      out.push({
        jobId,
        name: typeof step.name === 'string' ? step.name : '',
        env: asRecord(step.env),
        jobEnv,
        with: asRecord(step.with),
      });
    }
  }
  return out;
}

/** A step's `env:` mapping, serialized to one string so an existing secret-name regex (e.g.
 * `/ANTHROPIC_API_KEY/`) can be matched against real parsed VALUES (never prose) the same way the
 * old text-based `stepEnvMapping` was used -- but now fed from a real parse, so none of the three
 * original gaps above apply. Includes the job-level `env:` mapping too (gap 5), merged with the
 * step's own (step wins on key collision, matching GitHub Actions' own merge order). Kept for
 * callers that want the raw text for their own regex; new callers should prefer `envHoldsSecret`,
 * which checks by VALUE rather than by key name (gap 4). */
export function envMappingText(step: WorkflowStep): string {
  const merged = { ...step.jobEnv, ...step.env };
  return Object.entries(merged)
    .map(([k, v]) => `${k}: ${String(v)}`)
    .join('\n');
}

/**
 * Does this step's real environment (job-level `env:` merged with its own step-level `env:`, step
 * winning) hold a reference to the GitHub Actions secret `secretName` -- `secrets.<secretName>`,
 * with or without the `${{ ... }}` wrapper and any surrounding whitespace -- under ANY key name?
 *
 * This checks VALUES, not key names, specifically to close gap 4 above: a step that renamed the
 * env key holding `${{ secrets.ANTHROPIC_API_KEY }}` to something else is still caught, because
 * the secret reference itself (the actual thing that grants access to the secret) is unchanged.
 * `secretName` is escaped as a literal, not interpreted as a regex fragment, so a name containing
 * regex metacharacters cannot cause a false negative or a ReDoS.
 */
export function envHoldsSecret(step: WorkflowStep, secretName: string): boolean {
  const escaped = secretName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`secrets\\s*\\.\\s*${escaped}\\b`);
  const merged = { ...step.jobEnv, ...step.env };
  return Object.values(merged).some((v) => typeof v === 'string' && re.test(v));
}
