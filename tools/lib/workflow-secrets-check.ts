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
 */
import { parse as parseYaml } from 'yaml';

/** One step of one job, with its `env:`/`with:` mappings resolved to plain JS values (string keys,
 * values coerced to string via YAML's own scalar resolution -- e.g. `persist-credentials: false`
 * parses to the boolean `false`, not the string `"false"`). */
export interface WorkflowStep {
  jobId: string;
  name: string;
  env: Record<string, unknown>;
  with: Record<string, unknown>;
}

interface RawStep {
  name?: unknown;
  env?: unknown;
  with?: unknown;
}

interface RawJob {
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
    const steps = Array.isArray(job?.steps) ? (job.steps as RawStep[]) : [];
    for (const step of steps) {
      out.push({
        jobId,
        name: typeof step.name === 'string' ? step.name : '',
        env: asRecord(step.env),
        with: asRecord(step.with),
      });
    }
  }
  return out;
}

/** A step's `env:` mapping, serialized to one string so an existing secret-name regex (e.g.
 * `/ANTHROPIC_API_KEY/`) can be matched against real parsed VALUES (never prose) the same way the
 * old text-based `stepEnvMapping` was used -- but now fed from a real parse, so none of the three
 * gaps above apply. */
export function envMappingText(step: WorkflowStep): string {
  return Object.entries(step.env)
    .map(([k, v]) => `${k}: ${String(v)}`)
    .join('\n');
}
