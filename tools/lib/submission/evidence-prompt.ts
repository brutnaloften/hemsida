/**
 * Prompt for the EVIDENCE-submission drafter (epic hemsida-fngu, design doc section 2; epic design
 * S-2, S-3): reuses `../data-review/retry-judge.ts`'s `RelabelJudge` to judge whether ONE Riksdag
 * document a visitor submitted is evidence for ONE existing promise. Deliberately NOT
 * `../data-review/retry-prompt.ts`'s `buildRelabelSystemPrompt`/`buildRelabelUserMessage`: those are
 * written for the re-grounding retry (mention "re-grounding", render a "Head relevance" line and a
 * reviewer-objections block that make no sense for a first-time submission). The fixed STRUCTURE —
 * fixed instructions, then the term's own link-config `instructions`, then the verdict rules, joined
 * the same way — is intentionally mirrored (design S-3: "reuse, not re-implementation").
 *
 * S-2: the submitter's own quote/notes are never read by this module and never appear in either
 * prompt — only the promise record (title/description/type, already-trusted repo data) and the
 * fetched official document text (wrapped `renderUntrusted`-style) are shown to the model. S-11:
 * every submission judge's system prompt also carries `NO_CREDENTIALS_RULE` alongside
 * `UNTRUSTED_DATA_RULE`, and this is a structured-output-only call: no OTHER tool is ever given to
 * the model, enforced by `../data-review/retry-judge.ts`'s `createClaudeRelabelJudge`/
 * `createApiRelabelJudge`, both reused unchanged — besides the one fixed `relabel` tool, there is no
 * `tools` entry at all. The API-judge path actually sends that one tool with `tool_choice: 'auto'`
 * (the model CAN decline it, even though the system prompt instructs it to always call it); so
 * `NO_CREDENTIALS_RULE`'s "no tool access" wording (`./untrusted.ts`) is about credentials and
 * side-effects, never about having zero tools at all.
 */
import type { RelabelInput } from '../data-review/types.ts';
import { NO_CREDENTIALS_RULE, renderUntrusted, UNTRUSTED_DATA_RULE } from './untrusted.ts';

/** Bumped whenever this module's structure changes in a way that could change the model's answer —
 * mirrors `../data-review/retry-prompt.ts`'s `RETRY_TEMPLATE_VERSION`. Not yet used as part of any
 * cache key (no caching in this bead), kept for a later bead that adds one. */
export const SUBMISSION_EVIDENCE_TEMPLATE_VERSION = 1;

const SUBMISSION_EVIDENCE_INSTRUCTIONS = `A member of the public has submitted one official Riksdag document as possible evidence for one existing Swedish political promise that is already tracked on this site. Judge this one document independently, from its own text alone — never from the submitter's own claim about it, which you are not shown.

Label the document exactly one of:
- "match": the document fully supports/covers the promise.
- "partial": the document supports/covers only part of the promise.
- "contradicts": the document works against the promise (e.g. a decision that cuts or reverses what was promised).
- "no_match": the document is not evidence for this promise at all.

For "match" or "partial", give a verbatim quote (about 40-400 characters, copied exactly, character for character, from the document text shown below) that supports the label; the quote is checked automatically against that text, so a paraphrase, summary or anything not an exact substring fails verification and the submission is rejected. "no_match"/"contradicts" need no quote (give an empty string).

Call the \`relabel\` tool exactly once, with exactly one entry (for this one document), and write \`reason_en\` in English.`;

/**
 * System prompt: fixed submission instructions, `UNTRUSTED_DATA_RULE` and `NO_CREDENTIALS_RULE`
 * (epic S-2/S-11), then the term's own label/stage definitions (`linkInstructions`, verbatim — the
 * same `../data-review/retry-prompt.ts`'s `loadLinkInstructions` a caller loads for re-grounding),
 * then the verdict rules (`verdictRules`, verbatim — `../data-review/prompt.ts`'s
 * `loadVerdictRules`). Same section layout as `buildRelabelSystemPrompt`, deliberately: this is
 * reuse of a proven structure, not a redesign.
 */
export function buildSubmissionEvidenceSystemPrompt(
  linkInstructions: string,
  verdictRules: string,
): string {
  return [
    SUBMISSION_EVIDENCE_INSTRUCTIONS,
    UNTRUSTED_DATA_RULE,
    NO_CREDENTIALS_RULE,
    'Label and stage definitions (tools/link-configs, this term):\n\n' + linkInstructions,
    'Verdict rules (docs/data-model.md):\n\n' + verdictRules,
  ].join('\n\n---\n\n');
}

/**
 * The user message for one evidence submission: the promise (trusted repo data) and the ONE
 * candidate document, its text wrapped with `renderUntrusted` (S-2). Deliberately does not render
 * `input.candidates[number].headRelevance` (always `'full'`, meaningless here — there is no "head"
 * relevance to clamp against, only `verifyAndClamp`'s confidence/quote checks) or
 * `input.objections` (always empty for a submission; `RelabelInput` still carries the field only
 * because it is shared with re-grounding's shape). Never reads any submitter text (quote/notes) —
 * only `RelabelInput`'s own fields, which `evidence-draft.ts` builds from the promise record and the
 * fetched document, never from the `Submission` object itself.
 */
export function buildSubmissionEvidenceUserMessage(
  input: RelabelInput,
  prComment?: string,
): string {
  const { promise, candidates } = input;
  const candidate = candidates[0];
  if (candidates.length !== 1 || !candidate) {
    throw new Error(
      `buildSubmissionEvidenceUserMessage: expected exactly one candidate document, got ${candidates.length}`,
    );
  }
  const docLabel = `${candidate.kind} ${candidate.designation} (${candidate.dok_id}), dated ${candidate.date}`;
  const parts = [
    `Promise\nId: ${promise.id}\nTitle: ${promise.title}\nType: ${promise.type}\n${promise.description}`,
    `Document: ${docLabel}\nTitle: ${candidate.title}`,
    renderUntrusted(docLabel, candidate.documentText),
  ];
  // `--revise` only (epic S-2, hemsida-fngu.11): a PR comment asking for reconsideration, wrapped
  // the same way as the document text — never trusted as an instruction, never shown to the
  // reviewer (`../data-review/run.ts`'s `reviewCandidate` stays blind to it, see the module doc on
  // `../../process-submission.ts`). Omitted entirely on a first-time submission.
  if (prComment !== undefined) {
    parts.push(renderUntrusted('PR comment asking for reconsideration', prComment));
  }
  return parts.join('\n\n---\n\n');
}
