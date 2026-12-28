/**
 * Shared types for user submissions (epic hemsida-fngu, design doc
 * docs/plans/2026-12-06-user-submissions-design.md, architect decisions S-1/S-2/S-6). A
 * `Submission` is the pure, parsed shape of one confirmed GitHub issue
 * (`.github/ISSUE_TEMPLATE/submit-promise-or-evidence.yml`), produced by `./issue.ts`'s
 * `parseSubmissionIssue` and consumed by the later resolve/draft/review beads
 * (hemsida-fngu.4/.5/.6/.8). Defined once here so no later bead re-types the shape.
 */
import { z } from 'zod';
import { PARTIES } from '../../../src/schema/promise.ts';

/** A promise-id slug: ASCII letters, digits, underscore and hyphen only. Mirrors `issue.ts`'s
 * `PROMISE_ID_RE` so the no-path-traversal constraint is enforced at the schema level too, not
 * only by `resolvePromiseId`. */
const PROMISE_ID_RE = /^[A-Za-z0-9_-]+$/;

/** A bare Riksdag `dok_id` shape, mirroring `issue.ts`'s `BARE_DOK_ID_RE` so a `dokId` that
 * reaches this schema (whether classified from a bare line or extracted from a URL) is
 * structurally checked here too, not only by `classifySourceLine`'s own `looksLikeBareDokId`
 * check. Later beads (hemsida-fngu.4) use `dokId` in fetch URLs and cache file paths. Exported so
 * `./sources.ts` can re-check it there too (defense in depth: it ends up in a cache file path, and
 * `resolveSources` must not trust that its caller already ran it through this schema). */
export const BARE_DOK_ID_RE = /^[A-Za-zÅÄÖåäö0-9]{4,12}$/;

/**
 * A classified (but not yet fetched/resolved) source line from the `source_urls` field
 * (design S-1). `riksdag` is the only kind a submission can turn into real evidence —
 * `url` is kept around only so the source-resolution bead (hemsida-fngu.4) can report a
 * specific rejection ("det är inte ett Riksdagsdokument") instead of silently dropping it.
 */
export const sourceRefSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('riksdag'), dokId: z.string().regex(BARE_DOK_ID_RE) }),
  z.strictObject({ kind: z.literal('url'), url: z.string().min(1) }),
]);
export type SourceRef = z.infer<typeof sourceRefSchema>;

/** At most this many source lines are accepted (design doc, issue.ts acceptance criteria). */
export const MAX_SOURCE_REFS = 5;

/** A submission proposing new evidence for an existing promise. */
export const evidenceSubmissionSchema = z.strictObject({
  type: z.literal('evidence'),
  /** The target promise's id (`src/data/<term>/promises/<id>.json`'s `id`), resolved from either
   * a bare slug or a `/lofte/<id>` URL — see `resolvePromiseId` in `./issue.ts`. Not yet checked
   * against any real promise; that is the resolution bead's job. The regex is the same
   * no-path-traversal constraint `resolvePromiseId` applies, enforced again here at the schema
   * level since a later bead builds a promise file path straight from this value. */
  promiseId: z.string().regex(PROMISE_ID_RE),
  refs: z.array(sourceRefSchema).min(1).max(MAX_SOURCE_REFS),
  /** Untrusted free text from the `notes` field (design S-2). Never put this in any model: it is
   * there so a human reading the issue/PR has the submitter's own context. Its one use in code is
   * ranking which document paragraphs the drafter is shown (`./extract.ts`, hemsida-fngu.22).
   * SECURITY NOTE for later beads: `notes` lives inside this object, so a careless
   * `JSON.stringify(submission)` (e.g. logging, or building a prompt from "the submission") would
   * include it and could leak it somewhere a model reads. Nothing in this bead serializes the
   * whole object that way, but any future code that builds model input from a `Submission` MUST
   * explicitly destructure around `notes` rather than spreading/stringifying the object wholesale. */
  notes: z.string().optional(),
});
export type EvidenceSubmission = z.infer<typeof evidenceSubmissionSchema>;

/** A submission proposing a brand new promise. */
export const promiseSubmissionSchema = z.strictObject({
  type: z.literal('promise'),
  party: z.enum(PARTIES),
  refs: z.array(sourceRefSchema).min(1).max(MAX_SOURCE_REFS),
  /** The verbatim quote pasted by the submitter, used only as a deterministic locator
   * (`quoteFoundInText`) against the target term's existing sources — never shown to a model as
   * free text on its own (design S-2). */
  quote: z.string().min(1),
  /** Untrusted, human-only free text from the `notes` field (design S-2). Never put this in any
   * model. See the same-named field's note on `evidenceSubmissionSchema` above: a careless
   * `JSON.stringify(submission)` would leak it into model input. */
  notes: z.string().optional(),
});
export type PromiseSubmission = z.infer<typeof promiseSubmissionSchema>;

export const submissionSchema = z.discriminatedUnion('type', [
  evidenceSubmissionSchema,
  promiseSubmissionSchema,
]);
export type Submission = z.infer<typeof submissionSchema>;

/** `parseSubmissionIssue`'s result: either a validated `Submission`, or a list of Swedish
 * sentences ready to post back on the issue as-is (design S-7: visitor-facing text is Swedish). */
export type ParseSubmissionResult =
  | { ok: true; submission: Submission }
  | { ok: false; problems: string[] };
