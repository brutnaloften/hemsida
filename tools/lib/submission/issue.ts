/**
 * Pure parser for a confirmed user-submission issue (epic hemsida-fngu, design doc
 * docs/plans/2026-12-06-user-submissions-design.md section 1, architect decisions S-1/S-6/S-7).
 *
 * GitHub renders a GitHub Issue Form's body as a sequence of `### <label>\n\n<value>` blocks (an
 * empty field renders as `_No response_`), one block per field defined in
 * `.github/ISSUE_TEMPLATE/submit-promise-or-evidence.yml`. `FIELD_LABELS` is the ONE table that
 * maps a field id to its exact Swedish label text; `issue.test.ts` checks it against the YAML
 * file itself, so the two can never drift silently. Field ids are stable (also used by the
 * site's prefill links in a later bead) and must not be renamed.
 *
 * `renderSubmissionIssueBody` (bottom of this file) is the inverse, for web submissions: it renders a
 * `Submission` into that same layout and checks the round trip itself (bead hemsida-taop,
 * docs/design/submission-flow.md section 4.2). The module stays free of Node APIs and of the model
 * SDKs (`MIN_QUOTE_LENGTH` comes from the leaf `../quote-length.ts`) so a Cloudflare Worker can
 * import it; `issue.test.ts` checks that.
 *
 * `parseSubmissionIssue` does no network I/O and resolves nothing against real data — it only
 * classifies each source line as `{ kind: 'riksdag', dokId }` or `{ kind: 'url', url }` by regex.
 * Actually fetching/resolving a `dokId` or `url` is the source-resolution bead's job
 * (hemsida-fngu.4).
 */
import { PARTIES } from '../../../src/schema/promise.ts';
import { MIN_QUOTE_LENGTH } from '../quote-length.ts';
import type { ParseSubmissionResult, SourceRef, Submission } from './types.ts';
import { MAX_SOURCE_REFS, submissionSchema } from './types.ts';

type PartyCode = (typeof PARTIES)[number];

/** Stable field ids, matching `.github/ISSUE_TEMPLATE/submit-promise-or-evidence.yml`'s `id:`s.
 * Do not rename — the site's prefill links (a later bead) depend on these exact strings. */
export const FIELD_IDS = [
  'submission_type',
  'promise',
  'party',
  'source_urls',
  'quote',
  'notes',
] as const;
export type FieldId = (typeof FIELD_IDS)[number];

/**
 * Single source of truth for field id -> Swedish label text (mirrors `tools/lib/json.ts`'s
 * Zod-as-single-source pattern: one table, checked by a test instead of hand-kept in sync with
 * the YAML in two places). Every string here must appear verbatim as that field's `label:` in
 * the YAML form.
 */
export const FIELD_LABELS: Record<FieldId, string> = {
  submission_type: 'Typ av inskick',
  promise: 'Löfte (länk till löftessidan eller löftets id)',
  party: 'Parti',
  source_urls: 'Källor (en URL eller ett dok_id per rad, högst 5)',
  quote: 'Citat, kopierat ordagrant ur källan',
  notes: 'Övrigt',
};

/** `submission_type` dropdown option text -> the submission kind it selects. Must match the
 * YAML's `options:` for that field exactly. */
export const SUBMISSION_TYPE_LABELS = {
  evidence: 'Nytt belägg för ett befintligt löfte',
  promise: 'Nytt löfte',
} as const;

/**
 * Swedish party display names, keyed by `PARTIES` (`src/schema/promise.ts`) in that same order —
 * the single source of truth for the `party` dropdown's YAML options (checked by a test).
 *
 * This intentionally does NOT import `src/lib/promise-labels.ts`'s `PARTY_NAMES`, which has the
 * same values: that file imports its own types via the site's `@/` path alias, which
 * `tools/tsconfig.json` has no `paths` entry for (same reason `tools/lib/schema.ts` only
 * re-exports schema files that are themselves free of `@/` imports). Keep these values equal to
 * `PARTY_NAMES` by hand; `issue.test.ts` only has the tools to check internal (YAML <-> this
 * table <-> `PARTIES`) consistency, not cross-package equality with `src/lib/promise-labels.ts`.
 */
export const PARTY_DISPLAY_NAMES: Record<PartyCode, string> = {
  S: 'Socialdemokraterna',
  M: 'Moderaterna',
  SD: 'Sverigedemokraterna',
  C: 'Centerpartiet',
  V: 'Vänsterpartiet',
  KD: 'Kristdemokraterna',
  L: 'Liberalerna',
  MP: 'Miljöpartiet',
};

/** Longest accepted quote (design doc: "40 (MIN_QUOTE_LENGTH) to 2000 chars"), measured after
 * whitespace collapse, same as `MIN_QUOTE_LENGTH`. */
export const MAX_QUOTE_LENGTH = 2000;

/** Whole issue body size limit (design doc: "total body <= 20 kB"). */
export const MAX_BODY_BYTES = 20 * 1024;

const GITHUB_NO_RESPONSE = '_No response_';

/** UTF-8 byte length without Node's `Buffer`, so this module also runs in a Cloudflare Worker
 * (docs/design/submission-flow.md, section 4.2 item 1). */
const UTF8 = new TextEncoder();
function utf8ByteLength(s: string): number {
  return UTF8.encode(s).length;
}

function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** Splits a GitHub-rendered form body into `label -> raw value` sections, keyed by the exact
 * `### <label>` heading text. Pure string splitting, no YAML involved (the body is just the
 * issue's rendered markdown, not the template). */
function splitFormSections(body: string): Map<string, string> {
  const sections = new Map<string, string>();
  let currentLabel: string | null = null;
  let buf: string[] = [];
  const flush = () => {
    if (currentLabel !== null) sections.set(currentLabel, buf.join('\n').trim());
  };
  for (const line of body.split(/\r?\n/)) {
    const heading = /^###\s+(.+?)\s*$/.exec(line);
    if (heading) {
      flush();
      currentLabel = heading[1]!;
      buf = [];
    } else {
      buf.push(line);
    }
  }
  flush();
  return sections;
}

function normalizeFieldValue(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed === '' || trimmed === GITHUB_NO_RESPONSE ? undefined : trimmed;
}

function readFields(body: string): Record<FieldId, string | undefined> {
  const sections = splitFormSections(body);
  const fields = {} as Record<FieldId, string | undefined>;
  for (const id of FIELD_IDS) {
    fields[id] = normalizeFieldValue(sections.get(FIELD_LABELS[id]));
  }
  return fields;
}

/** A promise-id slug (`src/data/<term>/promises/<id>.json`'s `id`): ASCII letters, digits,
 * underscore and hyphen only. Enforced on EVERY candidate id, whether it came in bare or was
 * decoded out of a URL path segment — `decodeURIComponent` can turn `..%2F..%2F..%2Fpackage`
 * (or a raw newline) into something this regex would otherwise let through, and later beads
 * (.5/.6) build `src/data/<term>/promises/<id>.json` paths straight from this value, so a decoded
 * id is only as trustworthy as a bare one once it has passed this same check. Mirrored in
 * `./types.ts`'s `promiseId` schema so the constraint is enforced at the type level too. */
const PROMISE_ID_RE = /^[A-Za-z0-9_-]+$/;

/** Accepts a bare promise-id slug (`src/data/<term>/promises/<id>.json`'s `id`, e.g.
 * `kd-miljardinvesteringar-infrastruktur`) or any URL whose path ends `/lofte/<id>` or
 * `/lofte/<id>/` (`src/pages/lofte/[id].astro`'s route). Returns `null` if neither matches. */
export function resolvePromiseId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      return null;
    }
    const m = /\/lofte\/([^/]+)\/?$/.exec(url.pathname);
    if (!m) return null;
    let id: string;
    try {
      id = decodeURIComponent(m[1]!);
    } catch {
      return null;
    }
    return PROMISE_ID_RE.test(id) ? id : null;
  }
  return PROMISE_ID_RE.test(trimmed) ? trimmed : null;
}

/** A bare Riksdag `dok_id` (e.g. `HB03167`, `HD01SoU1`, `HD01FöU1`): letters (incl. å/ä/ö) and
 * digits only, 4-12 characters, with at least one of each (docs/riksdag-api.md: "treat ids as
 * opaque", so this is a shape heuristic, not a real validator). */
const BARE_DOK_ID_RE = /^[A-Za-zÅÄÖåäö0-9]{4,12}$/;

function looksLikeBareDokId(s: string): boolean {
  return BARE_DOK_ID_RE.test(s) && /\d/.test(s) && /[A-Za-zÅÄÖåäö]/.test(s);
}

/**
 * Classifies one source line as a Riksdag `dok_id` or an opaque URL, by regex only — no fetch.
 * Recognises: a bare `dok_id`; `data.riksdagen.se/dokument(status)?/<dok_id>.<ext>`; and the
 * public `(www.)riksdagen.se/.../dokument-lagar/dokument/<typ>/<slug>_<dok_id>` page shape.
 * Everything else (including an unparseable string) is kept as `{ kind: 'url', url }` for the
 * source-resolution bead to match against `src/data/sources/` or reject.
 */
export function classifySourceLine(raw: string): SourceRef {
  const line = raw.trim();
  if (looksLikeBareDokId(line)) return { kind: 'riksdag', dokId: line };
  try {
    const url = new URL(line);
    const host = url.hostname.toLowerCase();
    if (host === 'data.riksdagen.se') {
      const m = /^\/dokument(?:status)?\/([^./]+)\./.exec(url.pathname);
      // A dokId pulled out of a URL path is held to the SAME shape check as a bare dok_id
      // (`looksLikeBareDokId`) before it is trusted: percent-decoded path segments can contain
      // `..`, `/` and other characters a careless caller would later use to build a cache file
      // path or fetch URL (hemsida-fngu.4) — if it doesn't look like a real dok_id, keep the
      // whole line as an opaque `url` instead of a trusted `riksdag` ref.
      if (m && looksLikeBareDokId(m[1]!)) return { kind: 'riksdag', dokId: m[1]! };
    } else if (host === 'riksdagen.se' || host === 'www.riksdagen.se') {
      const m = /\/dokument-lagar\/dokument\/[^/]+\/[^/]*_([^/_?#]+)\/?$/.exec(url.pathname);
      if (m && looksLikeBareDokId(m[1]!)) return { kind: 'riksdag', dokId: m[1]! };
    }
  } catch {
    // Not a parseable URL at all; fall through to the `url` kind below with the raw text.
  }
  return { kind: 'url', url: line };
}

function splitSourceLines(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}

function checkSourceLines(lines: string[], problems: string[]): void {
  if (lines.length === 0) {
    problems.push('Ange minst en källa.');
  } else if (lines.length > MAX_SOURCE_REFS) {
    problems.push(`Ange högst ${MAX_SOURCE_REFS} källor.`);
  }
}

function resolveSubmissionType(
  raw: string | undefined,
  problems: string[],
): 'evidence' | 'promise' | null {
  if (raw === SUBMISSION_TYPE_LABELS.evidence) return 'evidence';
  if (raw === SUBMISSION_TYPE_LABELS.promise) return 'promise';
  problems.push(
    `Ange en giltig typ av inskick ("${SUBMISSION_TYPE_LABELS.evidence}" eller "${SUBMISSION_TYPE_LABELS.promise}").`,
  );
  return null;
}

function resolvePromiseField(raw: string | undefined, problems: string[]): string | null {
  if (!raw) {
    problems.push('Ange vilket löfte belägget gäller (länk till löftessidan eller löftets id).');
    return null;
  }
  const id = resolvePromiseId(raw);
  if (!id) {
    problems.push(
      'Löftet kunde inte tolkas. Ange löftets id eller en länk till löftessidan (t.ex. https://.../lofte/<id>).',
    );
  }
  return id;
}

function resolvePartyField(raw: string | undefined, problems: string[]): PartyCode | null {
  if (!raw) {
    problems.push('Ange vilket parti löftet gäller.');
    return null;
  }
  const match = PARTIES.find((code) => PARTY_DISPLAY_NAMES[code] === raw);
  if (!match) {
    problems.push('Partiet kunde inte tolkas.');
    return null;
  }
  return match;
}

function resolveQuoteField(raw: string | undefined, problems: string[]): string | null {
  if (!raw) {
    problems.push('Ange ett citat ur källan.');
    return null;
  }
  const collapsedLength = collapseWhitespace(raw).length;
  if (collapsedLength < MIN_QUOTE_LENGTH) {
    problems.push(`Citatet är för kort (minst ${MIN_QUOTE_LENGTH} tecken, är ${collapsedLength}).`);
    return null;
  }
  if (collapsedLength > MAX_QUOTE_LENGTH) {
    problems.push(`Citatet är för långt (högst ${MAX_QUOTE_LENGTH} tecken).`);
    return null;
  }
  return raw.trim();
}

/**
 * Parses a confirmed submission issue's rendered body into a `Submission` (`./types.ts`), or a
 * list of ready-to-post Swedish problem sentences. Pure and total: never throws, never does I/O.
 * `notes` is parsed and carried through but MUST NEVER be passed to any model downstream (design
 * S-2): it is for humans, and for ranking document paragraphs by word match (`./extract.ts`).
 */
export function parseSubmissionIssue(body: string): ParseSubmissionResult {
  if (utf8ByteLength(body) > MAX_BODY_BYTES) {
    return { ok: false, problems: ['Inskicket är för stort (max 20 kB).'] };
  }

  const problems: string[] = [];
  const fields = readFields(body);

  const type = resolveSubmissionType(fields.submission_type, problems);

  const sourceLines = splitSourceLines(fields.source_urls);
  checkSourceLines(sourceLines, problems);
  const refs = sourceLines.slice(0, MAX_SOURCE_REFS).map(classifySourceLine);

  const notes = fields.notes;

  if (type === 'evidence') {
    const promiseId = resolvePromiseField(fields.promise, problems);
    if (problems.length > 0) return { ok: false, problems };
    return { ok: true, submission: { type: 'evidence', promiseId: promiseId!, refs, notes } };
  }

  if (type === 'promise') {
    const party = resolvePartyField(fields.party, problems);
    const quote = resolveQuoteField(fields.quote, problems);
    if (problems.length > 0) return { ok: false, problems };
    return { ok: true, submission: { type: 'promise', party: party!, refs, quote: quote!, notes } };
  }

  return { ok: false, problems };
}

// ---------------------------------------------------------------------------
// Renderer: the issue body a web submission is filed with (bead hemsida-taop)
// ---------------------------------------------------------------------------

/** Longest "Övrigt" text the web form accepts (docs/design/submission-flow.md, section 4.1). The
 * GitHub Issue Form has no such limit; only the renderer enforces it. */
export const MAX_WEB_NOTES_LENGTH = 500;

/**
 * Characters a rendered value may never contain: C0/C1 control characters other than tab and
 * newline, Unicode bidi controls (which make text read differently from how it parses; the same
 * set `./untrusted.ts`'s `escapeHtml` strips, plus U+061C), zero-width and other invisible format
 * characters, and the line/paragraph separators, which JavaScript's `\s` treats as whitespace but
 * the parser's line split does not.
 */
const FORBIDDEN_CHARS_RE =
  /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/;

/** The fullwidth form of a printable ASCII character (U+FF01-FF5E); NFKC folds it back. */
function fullwidth(c: string): string {
  return String.fromCharCode(c.charCodeAt(0) + 0xfee0);
}

/**
 * Neutralises what lets a value change what GitHub renders or does, by swapping characters for
 * their fullwidth forms, which Unicode NFKC folds back to ASCII, so the quote locator
 * (`./promise-draft.ts`'s `locateQuote`, which compares after `normalizeText`'s NFKC step) still
 * finds the quote in the source:
 *  - `#` (a `###` line would start a new field for the parser, `#123` links another issue), `@`
 *    (mentions notify people), `<`/`>` (raw HTML, including `<!-- ... -->` comments that could
 *    imitate the pipeline's hidden markers);
 *  - `[`/`]` (Markdown links and images, including reference-style ones) and `&` (an HTML entity
 *    such as `&#64;` would render as `@` or `#` again) (hemsida-aco0);
 *  - the colon of `://` and the dot of `www.`, so no URL is autolinked, and a link to another
 *    GitHub issue or PR cannot add a cross-reference to its timeline (hemsida-aco0);
 *  - the letters of `GH-<digits>`, GitHub's other way of referring to an issue (hemsida-aco0).
 * Idempotent: the output contains none of the patterns it replaces.
 */
function neutralizeMarkup(s: string): string {
  return s
    .replace(/[#@<>[\]&]/g, fullwidth)
    .replace(/:\/\//g, `${fullwidth(':')}//`)
    .replace(/\b(www)\./gi, (_m, w: string) => `${w}${fullwidth('.')}`)
    .replace(/\b(gh)-(?=\d)/gi, (_m, gh: string) => `${[...gh].map(fullwidth).join('')}-`);
}

/** A source line the renderer accepts as a `url` ref: an http(s) URL without whitespace, `@`,
 * `<` or `>`, or a source id slug (`src/data/sources/<id>.json`). Anything else could not have
 * been typed into the web form's controls. */
function isRenderableUrlRef(value: string): boolean {
  if (/^[a-z0-9][a-z0-9-]{0,99}$/.test(value)) return true;
  if (/[\s@<>]/.test(value)) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return url.protocol === 'https:' || url.protocol === 'http:';
}

export type RenderSubmissionResult =
  | {
      ok: true;
      /** The issue body to file, in the Issue Form's own `### <label>` layout. */
      body: string;
      /** The submission as the pipeline will parse it back from `body` (the quote collapsed to one
       * line, markup characters swapped for their fullwidth forms). Show THIS to the visitor as
       * "what will be published". */
      submission: Submission;
    }
  | { ok: false; problems: string[] };

function sameSubmission(a: Submission, b: Submission): boolean {
  if (a.type !== b.type) return false;
  const refsEqual =
    a.refs.length === b.refs.length &&
    a.refs.every((r, i) => {
      const o = b.refs[i]!;
      if (r.kind === 'riksdag') return o.kind === 'riksdag' && o.dokId === r.dokId;
      return o.kind === 'url' && o.url === r.url;
    });
  if (!refsEqual || a.notes !== b.notes) return false;
  if (a.type === 'evidence') return b.type === 'evidence' && a.promiseId === b.promiseId;
  return b.type === 'promise' && a.party === b.party && a.quote === b.quote;
}

function field(id: FieldId, value: string | undefined): string {
  return `### ${FIELD_LABELS[id]}\n\n${value ?? GITHUB_NO_RESPONSE}`;
}

/**
 * Renders a submission into the exact issue body a GitHub Issue Form would produce, for the web
 * submission Worker to file through its GitHub App (docs/design/submission-flow.md, section 4.2
 * items 1-2). This is the contract between Worker and pipeline: `parseSubmissionIssue(body)`
 * always yields `submission` again, which the renderer verifies itself before returning, so a
 * value that would parse differently (a field-injection attempt, a `_No response_` notes text, a
 * URL the parser would reclassify) is refused rather than filed.
 *
 * Hardening, field by field (tests in `issue.test.ts`):
 *  - every value: control, bidi and invisible characters are refused (`FORBIDDEN_CHARS_RE`);
 *  - quote: collapsed to one line (the locator and both length checks are whitespace-insensitive),
 *    then neutralised (`neutralizeMarkup`), so it can never start a field heading, mention anyone,
 *    link or cross-reference an issue, render a link or image, or carry an HTML comment;
 *  - notes (Övrigt): line breaks kept, neutralised the same way on every line, at most
 *    `MAX_WEB_NOTES_LENGTH` characters;
 *  - source lines: a `riksdag` ref renders as its bare `dok_id`; a `url` ref must be a plain
 *    http(s) URL or a source id slug (`isRenderableUrlRef`);
 *  - the whole body: at most `MAX_BODY_BYTES`, like the parser.
 *
 * Pure and total: never throws, never does I/O. Problems are Swedish sentences, like the parser's.
 */
export function renderSubmissionIssueBody(input: Submission): RenderSubmissionResult {
  const shape = submissionSchema.safeParse(input);
  if (!shape.success) {
    return { ok: false, problems: ['Inskicket har inte rätt form.'] };
  }
  const submission = shape.data;
  const problems: string[] = [];

  const notesRaw = submission.notes?.replace(/\r\n?/g, '\n').trim();
  const quoteRaw = submission.type === 'promise' ? submission.quote : undefined;

  const invisible = (label: string) =>
    `Fältet "${label}" innehåller tecken som inte syns, ofta från en kopierad text. Skriv in texten på nytt och försök igen.`;
  if (quoteRaw !== undefined && FORBIDDEN_CHARS_RE.test(quoteRaw)) {
    problems.push(invisible(FIELD_LABELS.quote));
  }
  if (notesRaw !== undefined && FORBIDDEN_CHARS_RE.test(notesRaw)) {
    problems.push(invisible(FIELD_LABELS.notes));
  }
  if (notesRaw !== undefined && notesRaw.length > MAX_WEB_NOTES_LENGTH) {
    problems.push(`Fältet "${FIELD_LABELS.notes}" får vara högst ${MAX_WEB_NOTES_LENGTH} tecken.`);
  }
  submission.refs.forEach((ref, i) => {
    if (ref.kind === 'url' && (FORBIDDEN_CHARS_RE.test(ref.url) || !isRenderableUrlRef(ref.url))) {
      problems.push(
        `Källa ${i + 1} är varken en länk eller id:t för en källa som finns på sajten.`,
      );
    }
  });
  if (problems.length > 0) return { ok: false, problems };

  const notes =
    notesRaw === undefined || notesRaw === ''
      ? undefined
      : notesRaw
          .split('\n')
          .map((line) => neutralizeMarkup(line.trimEnd()))
          .join('\n');
  const refs = submission.refs;
  const sourceLines = refs.map((r) => (r.kind === 'riksdag' ? r.dokId : r.url)).join('\n');

  let expected: Submission;
  let body: string;
  if (submission.type === 'evidence') {
    expected = { type: 'evidence', promiseId: submission.promiseId, refs, notes };
    body = [
      field('submission_type', SUBMISSION_TYPE_LABELS.evidence),
      field('promise', submission.promiseId),
      field('party', undefined),
      field('source_urls', sourceLines),
      field('quote', undefined),
      field('notes', notes),
    ].join('\n\n');
  } else {
    const quote = neutralizeMarkup(collapseWhitespace(submission.quote));
    expected = { type: 'promise', party: submission.party, refs, quote, notes };
    body = [
      field('submission_type', SUBMISSION_TYPE_LABELS.promise),
      field('promise', undefined),
      field('party', PARTY_DISPLAY_NAMES[submission.party]),
      field('source_urls', sourceLines),
      field('quote', quote),
      field('notes', notes),
    ].join('\n\n');
  }

  if (utf8ByteLength(body) > MAX_BODY_BYTES) {
    return { ok: false, problems: ['Inskicket är för stort (max 20 kB).'] };
  }

  // The contract itself: the pipeline must read back exactly what the visitor was shown.
  const parsed = parseSubmissionIssue(body);
  if (!parsed.ok) return { ok: false, problems: parsed.problems };
  if (!sameSubmission(parsed.submission, expected)) {
    return {
      ok: false,
      problems: [
        'Vi hade publicerat inskicket med ett annat innehåll än det du skrev. Kontrollera fälten och försök igen.',
      ],
    };
  }
  return { ok: true, body, submission: expected };
}
