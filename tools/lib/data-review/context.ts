/**
 * Layer (b)'s context builder (epic hemsida-bss6, design D-1b, D-12): pure, given its inputs, so it
 * needs no network or filesystem access and runs entirely from fixtures in tests. Builds the
 * per-promise-file context that the billed judge (`./judge.ts`) sees: the promise, base vs head
 * verdict/reasoning, the evidence diff, and for every NEW Riksdag evidence document a header with
 * live status plus its tier-1 extract (`extractTier1`) AND extra passages from the document's FULL
 * text chosen by stems taken from the head reasoning.
 *
 * The extra passages are the point, not a nice-to-have: the link judge (`tools/lib/link/judge.ts`)
 * that set the original evidence label only ever saw the tier-1 extract, so a reviewer limited to
 * the same extract shares its blind spots. PR #326's human-dispatched reviewer caught several
 * findings only by grepping the full text and checking live document status — this builder gives
 * the billed judge the same reach, deterministically, with no extra model call.
 */
import type { DocMeta } from './checks.ts';
import { pickPassages, cleanStems, type Passage } from '../absence-audit.ts';
import { extractTier1 } from '../riksdag-tier1.ts';
import { renderEvidence } from '../link/inputs.ts';
import { parseRiksdagText } from '../riksdag-text.ts';
import { absenceSentences } from '../write-reasoning.ts';
import {
  isRiksdagEvidence,
  type Evidence,
  type PromiseRecord,
  type RiksdagEvidence,
} from '../schema.ts';
import type { Finding } from './types.ts';

/** Per-document text budget (tier-1 extract), same scale as the link judge's `evidence.max_tokens`. */
export const DEFAULT_MAX_CHARS_PER_DOC = 12_000;
/** Full-text passages kept per document / across all documents (same defaults as `pickPassages`). */
export const DEFAULT_PASSAGES_PER_DOC = 5;
export const DEFAULT_TOTAL_PASSAGES = 12;
/** Full-text paragraphs shorter than this are noise (page numbers, running headers); same threshold
 * `tools/audit-absence-claims.ts` uses. */
const MIN_PARAGRAPH_LENGTH = 40;

/**
 * Broader than `./checks.ts`'s private `DECISION_CLAIM` (which only needs the narrow "fattade
 * beslut" / "sagt ja" wording for its own false-positive-averse hard check): this one also has to
 * catch the most common real decision wording so its SENTENCE still gets searched for full-text
 * passages, even when the decision claim itself is not false. "riksdagen biföll" alone is the most
 * common decision phrasing in real reasoning (code review round 1 on this bead: ~240 occurrences
 * across 2022-2026/2026-2030); "godkände", "antog" and "har beslutat" are common variants, and
 * "avslog" is the negative case (a rejected proposal, still a real decision to check). */
const DECISION_CLAIM =
  /riksdagen\s+(?:fattade|har\s+fattat)\s+(?:ett\s+)?beslut|riksdagen\s+(?:har\s+)?beslutade|riksdagen\s+har\s+sagt\s+ja|riksdagen\s+(?:har\s+)?(?:biföll|bifallit|godkände|godkänt|antog|antagit|avslog|avslagit|har\s+beslutat)\b/i;

/** A number or Swedish-notation amount, e.g. "250" or "1,445" (comma as decimal separator) — the
 * `unit_error` check's own false positives are exactly this shape (PR #326 C3), so a sentence that
 * makes a claim AND carries a number like this must turn the number itself into a stem, or the
 * full-text search never has a chance of finding the paragraph with the real figure. */
const NUMBER_STEM = /\d[\d\s.,]*\d/g;

function sentencesOf(text: string): string[] {
  return text.split(/(?<=[.!?])\s+/).filter((s) => s.trim() !== '');
}

/**
 * Search stems for `pickPassages`, deterministic (no model call): the words (4+ letters) and
 * numbers/amounts found in the reasoning's absence-claim sentences (`absenceSentences`) and
 * decision-claim sentences (`DECISION_CLAIM` above) — the two claim categories the full text must
 * confirm or refute. Exported for the judge's tests.
 */
export function reasoningStems(reasoning: string): string[] {
  const flagged = [
    ...absenceSentences(reasoning),
    ...sentencesOf(reasoning).filter((s) => DECISION_CLAIM.test(s)),
  ];
  const words = flagged.flatMap((s) => s.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []);
  const numbers = flagged.flatMap((s) => s.match(NUMBER_STEM) ?? []).map((n) => n.trim());
  return cleanStems([...new Set([...words, ...numbers])]);
}

/** Live-status summary of one document for the header line, or 'unknown' when no `docMeta` entry. */
export interface DocumentLiveStatus {
  decided: boolean;
  /**
   * Deliberately NEVER set today (`liveStatusOf` below never produces one): `dokumentstatus` has
   * no single field that is the decision date. `./checks.ts`'s `isDecided` comment on why no
   * other signal (`beslutdatumtid`, a `BES` dokaktivitet) is trusted applies just as much here —
   * inventing a `decisionDate` from an untrusted signal would hand the judge a wrong fact dressed
   * as a right one, which is worse than no date at all. The field stays on the type so a future
   * bead can fill it once a trustworthy date source exists (e.g. the `rdbeslut` note itself
   * gaining a date in a future API version), without another interface change.
   */
  decisionDate?: string;
}

/** Context for one NEW Riksdag evidence document: header, tier-1 extract, and full-text passages. */
export interface ReviewDocument {
  dok_id: string;
  doktyp: string;
  designation: string;
  title: string;
  date: string;
  /** `undefined` when `docMeta` had no entry for this document (unknown live status). */
  live: DocumentLiveStatus | undefined;
  /** Tier-1 extract (`extractTier1`, rendered like `renderEvidence`), cut to `maxCharsPerDoc`. */
  tier1Text: string;
  /** Best full-text passages for the reasoning's absence/decision claim stems; empty if no raw text
   * was given for this document or no stem matched. */
  passages: Passage[];
}

/** One evidence entry changed between base and head (same kind/key, different content). */
export interface ChangedEvidence {
  before: Evidence;
  after: Evidence;
}

/** New vs base evidence, split the way the prompt renders them (design D-1b: full JSON of new
 * entries, base entries as a one-line list). */
export interface EvidenceDiff {
  added: Evidence[];
  removed: Evidence[];
  changed: ChangedEvidence[];
  /** Entries present on both sides, unchanged, rendered as one line each. */
  unchanged: Evidence[];
}

export interface ReviewContext {
  path: string;
  promise: {
    title: string;
    description: string;
    type: string;
    parties: readonly string[];
    roles: Readonly<Record<string, string>>;
  };
  base: { verdict: string; reasoning: string } | undefined;
  head: { verdict: string; reasoning: string };
  evidenceDiff: EvidenceDiff;
  documents: ReviewDocument[];
  preflightFindings: readonly Finding[];
}

/** A stable identity for one evidence entry, so the diff can tell "same entry, changed" from
 * "removed + added". Riksdag evidence keys on `dok_id` (unique by design); the other three kinds key
 * on their own stable reference (agreement source, anslag code+release, statistic series id). */
export function evidenceKey(e: Evidence): string {
  if (isRiksdagEvidence(e)) return `riksdag:${e.dok_id}`;
  if (e.kind === 'agreement') return `agreement:${e.source}`;
  if (e.kind === 'budget') return `budget:${e.anslag.kod}:${e.anslag.release}`;
  return `statistic:${e.series}`;
}

/** The evidence diff between `base` and `head` (design D-1b), keyed by `evidenceKey`. Pure. */
export function diffEvidence(
  base: readonly Evidence[] | undefined,
  head: readonly Evidence[],
): EvidenceDiff {
  const baseByKey = new Map((base ?? []).map((e) => [evidenceKey(e), e]));
  const headByKey = new Map(head.map((e) => [evidenceKey(e), e]));
  const added: Evidence[] = [];
  const changed: ChangedEvidence[] = [];
  const unchanged: Evidence[] = [];
  for (const [key, after] of headByKey) {
    const before = baseByKey.get(key);
    if (before === undefined) added.push(after);
    else if (JSON.stringify(before) !== JSON.stringify(after)) changed.push({ before, after });
    else unchanged.push(after);
  }
  const removed = [...baseByKey.entries()].filter(([key]) => !headByKey.has(key)).map(([, e]) => e);
  return { added, removed, changed, unchanged };
}

/** The riksdag evidence entries that are new on `head` (not present, by `dok_id`, on `base`). */
function newRiksdagEvidence(diff: EvidenceDiff): RiksdagEvidence[] {
  return diff.added.filter(isRiksdagEvidence);
}

function liveStatusOf(meta: DocMeta[string] | undefined): DocumentLiveStatus | undefined {
  if (meta === undefined) return undefined;
  const decision = meta.notes.find((n) => n.kod === 'rdbeslut' && n.text.trim() !== '');
  return decision ? { decided: true } : { decided: false };
}

export interface BuildReviewContextInput {
  /** Repo-relative path, e.g. `src/data/2026-2030/promises/<id>.json`; carried through for findings/report. */
  path: string;
  base: PromiseRecord | undefined;
  head: PromiseRecord;
  /** Live document status for every riksdag dok_id cited as NEW evidence on `head` (same shape `./checks.ts` uses). */
  docMeta: DocMeta;
  /** Raw cached text (`tools/out/riksdag-text/<dok_id>.xml`) of every NEW riksdag evidence document,
   * keyed by `dok_id`; a missing key means the text could not be fetched (noted, not thrown). */
  rawTextByDokId: Readonly<Record<string, string>>;
  /** Preflight findings already found for this file (`./checks.ts`'s `runPreflight`); listed as
   * items the judge must explicitly confirm or dismiss. */
  preflightFindings: readonly Finding[];
  maxCharsPerDoc?: number;
  passagesPerDoc?: number;
  totalPassages?: number;
}

/**
 * Builds the per-promise review context (design D-1b). Pure: every input is given, nothing is
 * fetched here. `rawTextByDokId` entries missing for a NEW document simply get no passages (the
 * tier-1 extract alone is still useful, and a missing-text case is rare enough not to fail the
 * whole file over).
 */
export function buildReviewContext(input: BuildReviewContextInput): ReviewContext {
  const {
    path,
    base,
    head,
    docMeta,
    rawTextByDokId,
    preflightFindings,
    maxCharsPerDoc = DEFAULT_MAX_CHARS_PER_DOC,
    passagesPerDoc = DEFAULT_PASSAGES_PER_DOC,
    totalPassages = DEFAULT_TOTAL_PASSAGES,
  } = input;

  const evidenceDiff = diffEvidence(base?.evidence, head.evidence);
  const newDocs = newRiksdagEvidence(evidenceDiff);
  const stems = reasoningStems(head.verdict.reasoning);

  // Passages are picked once across all new documents (pickPassages caps per-doc and overall), so a
  // stem that matches several documents does not starve the others.
  const paragraphsByDokId = new Map<string, string[]>();
  for (const doc of newDocs) {
    const raw = rawTextByDokId[doc.dok_id];
    paragraphsByDokId.set(
      doc.dok_id,
      raw
        ? parseRiksdagText(raw)
            .map((p) => p.text)
            .filter((t) => t.length > MIN_PARAGRAPH_LENGTH)
        : [],
    );
  }
  const allPassages =
    stems.length > 0
      ? pickPassages(
          newDocs.map((d) => ({
            designation: d.designation,
            paragraphs: paragraphsByDokId.get(d.dok_id) ?? [],
          })),
          stems,
          passagesPerDoc,
          totalPassages,
        )
      : [];

  const documents: ReviewDocument[] = newDocs.map((doc) => {
    const raw = rawTextByDokId[doc.dok_id];
    const tier1Text = raw
      ? renderEvidence(extractTier1(doc.dok_id, doc.kind, raw), doc.title, maxCharsPerDoc)
      : `Typ: ${doc.kind}\nTitel: ${doc.title}\nDokument-id: ${doc.dok_id}\n\n(ingen cachad text tillgänglig för dokumentet)`;
    return {
      dok_id: doc.dok_id,
      doktyp: doc.kind,
      designation: doc.designation,
      title: doc.title,
      date: doc.date,
      live: liveStatusOf(docMeta[doc.dok_id]),
      tier1Text,
      passages: allPassages.filter((p) => p.designation === doc.designation),
    };
  });

  return {
    path,
    promise: {
      title: head.title,
      description: head.description,
      type: head.type,
      parties: head.parties,
      roles: head.roles as Readonly<Record<string, string>>,
    },
    base: base ? { verdict: base.verdict.value, reasoning: base.verdict.reasoning } : undefined,
    head: { verdict: head.verdict.value, reasoning: head.verdict.reasoning },
    evidenceDiff,
    documents,
    preflightFindings,
  };
}

/** One-line summary of an evidence entry for the base-entries list and the changed/removed sections. */
function oneLine(e: Evidence): string {
  if (isRiksdagEvidence(e))
    return `${e.kind} ${e.designation} (${e.dok_id}), relevance ${e.relevance}`;
  if (e.kind === 'agreement') return `agreement ${e.source}, outcome ${e.outcome}`;
  if (e.kind === 'budget') return `budget ${e.anslag.namn} (${e.anslag.kod})`;
  return `statistic ${e.series}`;
}

/**
 * Deterministic rendering of a `ReviewContext` into the text the judge reads (everything except the
 * verdict rules and checklist, which `./prompt.ts` adds). New evidence gets its full JSON (the judge
 * needs the exact fields to check, e.g. `relevance`, `figures`); base/unchanged/removed entries are a
 * one-line list, per design D-1b.
 */
export function renderReviewContext(ctx: ReviewContext): string {
  const parts: string[] = [];
  parts.push(
    `Promise\nPath: ${ctx.path}\nTitle: ${ctx.promise.title}\nType: ${ctx.promise.type}\nParties: ${ctx.promise.parties.join(', ')}\n${ctx.promise.description}`,
  );
  parts.push(
    `Verdict\nBase: ${ctx.base ? ctx.base.verdict : '(new promise file)'}\nHead: ${ctx.head.verdict}`,
  );
  if (ctx.base) parts.push(`Base reasoning:\n${ctx.base.reasoning}`);
  parts.push(`Head reasoning:\n${ctx.head.reasoning}`);

  const { added, removed, changed, unchanged } = ctx.evidenceDiff;
  parts.push(
    [
      'Evidence diff',
      `New entries (full):\n${added.length ? JSON.stringify(added, null, 2) : '(none)'}`,
      `Changed entries (before -> after):\n${
        changed.length
          ? changed.map((c) => `- ${oneLine(c.before)} -> ${oneLine(c.after)}`).join('\n')
          : '(none)'
      }`,
      `Removed entries:\n${
        removed.length
          ? removed
              .map(oneLine)
              .map((s) => `- ${s}`)
              .join('\n')
          : '(none)'
      }`,
      `Unchanged base entries:\n${
        unchanged.length
          ? unchanged
              .map(oneLine)
              .map((s) => `- ${s}`)
              .join('\n')
          : '(none)'
      }`,
    ].join('\n\n'),
  );

  if (ctx.documents.length) {
    for (const doc of ctx.documents) {
      const liveLine =
        doc.live === undefined
          ? 'Live status: unknown (no dokumentstatus given)'
          : `Live status: ${doc.live.decided ? 'decided (rdbeslut note present)' : 'NOT decided yet (planerat)'}`;
      const passagesText = doc.passages.length
        ? doc.passages.map((p) => `- ${p.text}`).join('\n')
        : '(no full-text passage matched the reasoning’s claim stems)';
      parts.push(
        [
          `New document: ${doc.doktyp} ${doc.designation} (${doc.dok_id}), dated ${doc.date}`,
          liveLine,
          `Tier-1 extract:\n${doc.tier1Text}`,
          `Full-text passages near the reasoning's claims:\n${passagesText}`,
        ].join('\n\n'),
      );
    }
  }

  if (ctx.preflightFindings.length) {
    parts.push(
      [
        'Preflight findings (confirm or dismiss each one explicitly):',
        ...ctx.preflightFindings.map(
          (f) =>
            `- [${f.severity}] ${f.category}${f.designation ? ` (${f.designation})` : ''}: ${f.detail}`,
        ),
      ].join('\n'),
    );
  }

  return parts.join('\n\n---\n\n');
}
