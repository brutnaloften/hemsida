/**
 * Request bodies the Worker accepts, and how they become a `Submission` the shared renderer
 * (`tools/lib/submission/issue.ts`'s `renderSubmissionIssueBody`) turns into an issue body.
 * The API itself is documented in `worker/README.md`.
 *
 * Validation here only removes avoidable rejections before anything reaches GitHub
 * (docs/design/submission-flow.md, section 4.3, "Validation"); the pipeline re-parses and
 * re-checks everything itself and never relies on it.
 */
import { z } from 'zod';
import { PARTIES } from '../../src/schema/promise.ts';
import { classifySourceLine, resolvePromiseId } from '../../tools/lib/submission/issue.ts';
import type { SourceRef, Submission } from '../../tools/lib/submission/types.ts';
import { MAX_SOURCE_REFS } from '../../tools/lib/submission/types.ts';
import { REPLY_TOKEN_RE } from './crypto.ts';
import { MAX_TURNSTILE_TOKEN_LENGTH } from './turnstile.ts';

/** The promise and source ids the site knows, built from `src/data/` at deploy time
 * (`worker/scripts/build-catalog.ts`). */
export interface Catalog {
  promiseIds: ReadonlySet<string>;
  sourceIds: ReadonlySet<string>;
}

const turnstileToken = z.string().min(1).max(MAX_TURNSTILE_TOKEN_LENGTH);
// Generous outer bounds; the renderer applies the real limits and says why in Swedish.
const documents = z.array(z.string().max(500)).min(1).max(MAX_SOURCE_REFS);
const notes = z.string().max(5000).optional();
const replyToken = z.string().regex(REPLY_TOKEN_RE);

export const submitRequestSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('evidence'),
    promiseId: z.string().min(1).max(300),
    documents,
    notes,
    turnstileToken,
  }),
  z.strictObject({
    type: z.literal('promise'),
    party: z.enum(PARTIES),
    sourceId: z.string().min(1).max(100),
    quote: z.string().min(1).max(20_000),
    notes,
    turnstileToken,
  }),
]);
export type SubmitRequest = z.infer<typeof submitRequestSchema>;

export const tokenRequestSchema = z.strictObject({ token: replyToken });

export const replyRequestSchema = z.strictObject({
  token: replyToken,
  documents,
  notes,
  turnstileToken,
});

export const retryRequestSchema = z.strictObject({ token: replyToken, turnstileToken });

export type BuildResult = { ok: true; submission: Submission } | { ok: false; problems: string[] };

/** Turns the visitor's document lines into Riksdag refs, refusing anything else. Duplicates are
 * dropped silently. */
export function documentRefs(
  lines: readonly string[],
): { ok: true; refs: SourceRef[] } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  const refs: SourceRef[] = [];
  const seen = new Set<string>();
  lines.forEach((line, i) => {
    const trimmed = line.trim();
    if (trimmed === '') return;
    const ref = classifySourceLine(trimmed);
    if (ref.kind !== 'riksdag') {
      problems.push(
        `Dokument ${i + 1}: Det är varken en länk till riksdagen.se eller ett dokument-id. Vi kan bara använda riksdagens dokument som belägg.`,
      );
      return;
    }
    if (seen.has(ref.dokId)) return;
    seen.add(ref.dokId);
    refs.push(ref);
  });
  if (problems.length > 0) return { ok: false, problems };
  if (refs.length === 0) return { ok: false, problems: ['Ange minst ett dokument.'] };
  return { ok: true, refs };
}

function blankToUndefined(s: string | undefined): string | undefined {
  return s === undefined || s.trim() === '' ? undefined : s;
}

export function buildEvidenceSubmission(
  input: { promiseId: string; documents: readonly string[]; notes?: string },
  catalog: Catalog,
): BuildResult {
  const promiseId = resolvePromiseId(input.promiseId);
  if (!promiseId || !catalog.promiseIds.has(promiseId)) {
    return { ok: false, problems: ['Löftet finns inte på sajten.'] };
  }
  const refs = documentRefs(input.documents);
  if (!refs.ok) return refs;
  return {
    ok: true,
    submission: {
      type: 'evidence',
      promiseId,
      refs: refs.refs,
      notes: blankToUndefined(input.notes),
    },
  };
}

export function buildPromiseSubmission(
  input: { party: (typeof PARTIES)[number]; sourceId: string; quote: string; notes?: string },
  catalog: Catalog,
): BuildResult {
  if (!catalog.sourceIds.has(input.sourceId)) {
    return { ok: false, problems: ['Källan finns inte bland dem vi tar emot löften ur.'] };
  }
  return {
    ok: true,
    submission: {
      type: 'promise',
      party: input.party,
      refs: [{ kind: 'url', url: input.sourceId }],
      quote: input.quote,
      notes: blankToUndefined(input.notes),
    },
  };
}
