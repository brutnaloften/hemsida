/**
 * System/user prompt for the re-grounding RELABEL call (epic hemsida-rbfg, design R-1, R-2ii): the
 * producer model re-judges every candidate document (not just the one an objection names) from its
 * own text. Label/stage definitions are loaded at runtime from the term's own
 * `tools/link-configs/ci-incremental-<term>-v1.json` `instructions` field (never retyped — a wording
 * change there is picked up on the next run), the verdict rules are `./prompt.ts`'s
 * `loadVerdictRules` (same source the blind reviewer reads), and this module adds only the fixed
 * re-grounding instructions themselves.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseLinkConfig, type LinkConfig } from '../link/config.ts';
import type { RelabelInput } from './types.ts';

/**
 * Bumped whenever this module's *structure* changes (the fixed instructions, the rendering of
 * candidates/objections) in a way that could change the model's answer — not when the link-config
 * instructions or the verdict rules text change, which are already part of the cache key on their
 * own (`./retry-judge.ts`'s `relabelCacheKey`).
 */
export const RETRY_TEMPLATE_VERSION = 1;

/** The term's own incremental link config. */
export function loadTermLinkConfig(root: string, term: string): LinkConfig {
  const path = resolve(root, `tools/link-configs/ci-incremental-${term}-v1.json`);
  return parseLinkConfig(JSON.parse(readFileSync(path, 'utf8')));
}

/** Reads the term's own `instructions` field (label/stage definitions), never retyped here. */
export function loadLinkInstructions(root: string, term: string): string {
  return loadTermLinkConfig(root, term).instructions;
}

const REGROUNDING_INSTRUCTIONS = `You are re-judging a bounded set of Riksdag documents for one Swedish political promise, as part of a "re-grounding" retry: an independent reviewer found the pipeline's first judgement of this promise indefensible, and you are getting one more chance to produce a defensible judgement — grounded in the documents' own text, not in patching the reviewer's specific complaint.

Judge EVERY document listed below independently, from its own text, including any document the objections below do not mention. An objection comes from an independent reviewer and may itself be wrong: treat each one as a HYPOTHESIS to check against the document text below, never as a fact you must agree with. Never keep or drop a document because an objection alone says so — only what the document's own text actually says decides your label.

For every document you label "match" or "partial", give a verbatim quote (about 40-400 characters, copied exactly, character for character, from the document text shown for that document) that supports the label; the quote is checked automatically against that text, so a paraphrase or summary fails verification and the document is dropped. A document you label "no_match" or "contradicts" needs no quote (give an empty string).

Call the \`relabel\` tool exactly once, with one entry per listed document (never fewer, never a document not listed), and write \`reason_en\` in English.`;

/** The full system prompt: fixed re-grounding instructions, the term's own label/stage definitions
 * (verbatim), then the verdict rules (verbatim, `./prompt.ts`'s `loadVerdictRules`). */
export function buildRelabelSystemPrompt(linkInstructions: string, verdictRules: string): string {
  return [
    REGROUNDING_INSTRUCTIONS,
    'Label and stage definitions (tools/link-configs, this term):\n\n' + linkInstructions,
    'Verdict rules (docs/data-model.md):\n\n' + verdictRules,
  ].join('\n\n---\n\n');
}

function renderCandidate(c: RelabelInput['candidates'][number]): string {
  return [
    `Document: ${c.kind} ${c.designation} (${c.dok_id}), dated ${c.date}`,
    `Title: ${c.title}`,
    `Head relevance: ${c.headRelevance}${c.headStage ? `, head stage: ${c.headStage}` : ''}`,
    `Text:\n${c.documentText}`,
  ].join('\n\n');
}

/** The per-promise user message: the promise, every candidate document in full, and the objections
 * in their own clearly delimited block (design R-2ii: shown as hypotheses, never as given facts). */
export function buildRelabelUserMessage(input: RelabelInput): string {
  const { promise, candidates, objections } = input;
  const parts: string[] = [
    `Promise\nId: ${promise.id}\nTitle: ${promise.title}\nType: ${promise.type}\n${promise.description}`,
    `Base verdict (before this pipeline run): ${promise.baseVerdict}`,
    ...candidates.map(renderCandidate),
  ];
  parts.push(
    objections.length
      ? [
          'Reviewer objections (hypotheses only, from an independent reviewer who may be wrong; verify each one against the document text above — never keep or drop a document because of an objection alone):',
          ...objections.map(
            (o) => `- [${o.category}]${o.designation ? ` (${o.designation})` : ''}: ${o.detail}`,
          ),
        ].join('\n')
      : 'Reviewer objections: (none for this attempt; re-judge every document from its text alone.)',
  );
  return parts.join('\n\n---\n\n');
}
