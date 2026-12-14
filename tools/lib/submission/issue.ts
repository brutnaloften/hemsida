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
 * `parseSubmissionIssue` does no network I/O and resolves nothing against real data — it only
 * classifies each source line as `{ kind: 'riksdag', dokId }` or `{ kind: 'url', url }` by regex.
 * Actually fetching/resolving a `dokId` or `url` is the source-resolution bead's job
 * (hemsida-fngu.4).
 */
import { PARTIES } from '../../../src/schema/promise.ts';
import { MIN_QUOTE_LENGTH } from '../data-review/retry-judge.ts';
import type { ParseSubmissionResult, SourceRef } from './types.ts';
import { MAX_SOURCE_REFS } from './types.ts';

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
 * `notes` is parsed and carried through but MUST NEVER be passed to any model downstream — it is
 * shown to humans only (design S-2).
 */
export function parseSubmissionIssue(body: string): ParseSubmissionResult {
  if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) {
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
