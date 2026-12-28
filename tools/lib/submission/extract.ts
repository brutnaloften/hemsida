/**
 * The extract of a submitted document that the drafter reads (hemsida-fngu.22). All of it is the
 * document's own text, verbatim, under the term's link-config size limit:
 *  1. title, the start of the tier-1 sections (summary, decision) and their proposals, always;
 *  2. paragraphs from anywhere in the document that match the promise's words;
 *  3. paragraphs that match the submitter's note, the smallest share.
 * Word matching only, no model. The note is untrusted: it only ranks paragraphs and its text is
 * never put in the output. What (1) and (2) pick does not depend on it.
 */
import { pickRanked, searchTerms } from '../analysis/material.ts';
import { evidenceHeader } from '../link/inputs.ts';
import type { LinkConfig } from '../link/config.ts';
import {
  BET_SPEAKERS,
  DISSENT_HEADING,
  bodyStartPage,
  extractTier1,
  htmlOf,
  pagesOf,
  type Tier1Section,
} from '../riksdag-tier1.ts';
import { annotateParagraphs, parseRiksdagText, type Paragraph } from '../riksdag-text.ts';
import type { PromiseRecord } from '../schema.ts';

export interface SubmissionExtract {
  /** What the drafter is shown: the pipeline's header lines and headings plus `quotable`. */
  text: string;
  /** The stretches of `text` that are the document's own text; a quote must lie within one. */
  quotable: string[];
  /** The paragraphs of (2) and (3), in document order; the reviewer is shown them too. */
  passages: string[];
}

/** Share of the budget for passages when the tier-1 sections alone would fill it. */
const PASSAGE_SHARE = 0.45;
/** Of the passages' room, the promise's words get this much and the note the rest. */
const PROMISE_PART = 2 / 3;
/** Share of the head taken from the very start before the proposals further down. */
const START_SHARE = 0.6;
const MIN_PASSAGE_CHARS = 80;
const MAX_PASSAGE_CHARS = 1500;
const MAX_NOTE_CHARS = 2000;
const MAX_NOTE_TERMS = 40;

const PROPOSAL = /föresl|förslag till riksdagsbeslut/i;
const GAP = '[...]';
const PASSAGES_HEADING = '## Passager ur andra delar av dokumentet';
/** A line's line break and, at worst, a gap mark before it. */
const LINE_COST = GAP.length + 2;

interface Line {
  section: number;
  text: string;
  proposal: boolean;
}

function linesOf(sections: readonly Tier1Section[]): Line[] {
  return sections.flatMap((s, section) =>
    s.text
      .split('\n')
      .filter((t) => t.trim())
      .map((text) => ({
        section,
        text,
        proposal: PROPOSAL.test(text) || PROPOSAL.test(s.heading),
      })),
  );
}

/** Indices (with possibly shortened text) of the lines that fit: the start, then the proposals. */
function selectHead(lines: readonly Line[], budget: number): Map<number, string> {
  const chosen = new Map<number, string>();
  let used = 0;
  const take = (i: number, limit: number): boolean => {
    if (chosen.has(i)) return true;
    const { text } = lines[i]!;
    if (used + text.length + LINE_COST > limit) return false;
    chosen.set(i, text);
    used += text.length + LINE_COST;
    return true;
  };
  for (let i = 0; i < lines.length && take(i, budget * START_SHARE); i++);
  lines.forEach((l, i) => {
    if (l.proposal) take(i, budget);
  });
  for (let i = 0; i < lines.length && take(i, budget); i++);
  if (chosen.size === 0 && lines[0] && budget > 0) {
    chosen.set(0, lines[0].text.slice(0, Math.max(0, Math.floor(budget) - LINE_COST)));
  }
  return chosen;
}

/**
 * The paragraphs passages may come from: the whole document without its table of contents. A
 * betänkande keeps to the committee's and the government's text, as tier-1 does (a reservation is
 * not a decision); other documents drop dissenting statements.
 */
function documentParagraphs(doktyp: string, raw: string): Paragraph[] {
  let paragraphs: Paragraph[];
  if (doktyp === 'bet') {
    const all = annotateParagraphs(parseRiksdagText(raw), doktyp);
    const cut = all.findIndex((p) => p.heading && DISSENT_HEADING.test(p.text));
    paragraphs = (cut >= 0 ? all.slice(0, cut) : all).filter(
      (p) => p.speaker.label !== 'Bilaga' && BET_SPEAKERS.has(p.speaker.kind),
    );
  } else {
    const html = htmlOf(raw);
    const pages = pagesOf(html);
    const start = bodyStartPage(pages);
    const body = pages.size
      ? [...pages]
          .filter(([n]) => n >= start)
          .map(([, h]) => h)
          .join('\n')
      : html;
    paragraphs = annotateParagraphs(parseRiksdagText(body), doktyp).filter(
      (p) => !['reservation', 'special_statement', 'motion'].includes(p.speaker.kind),
    );
  }
  return paragraphs.filter(
    (p) => !p.heading && p.text.length >= MIN_PASSAGE_CHARS && !/\.{5,}/.test(p.text),
  );
}

const label = (p: Paragraph) => (p.section ? `[${p.section.slice(0, 90)}]\n` : '');
const shortened = (p: Paragraph) => p.text.slice(0, MAX_PASSAGE_CHARS);

/** The best paragraphs for `terms` within `budget`; a rare word counts for more than a common one. */
function matching(
  pool: readonly Paragraph[],
  terms: readonly string[],
  budget: number,
): Paragraph[] {
  if (terms.length === 0 || budget <= 0) return [];
  const lower = pool.map((p) => p.text.toLowerCase());
  const weights = terms.map((t) => {
    const df = lower.filter((l) => l.includes(t)).length;
    return df ? Math.log(1 + pool.length / df) : 0;
  });
  const scored = pool
    .map((p, i) => ({
      p,
      s: terms.reduce((sum, t, j) => (lower[i]!.includes(t) ? sum + weights[j]! : sum), 0),
    }))
    .filter((x) => x.s > 0);
  // `pickRanked` counts the paragraphs alone; the labels must fit too.
  let used = 0;
  return pickRanked(scored, budget, 0).filter((p) => {
    const cost = label(p).length + shortened(p).length + 2;
    if (used + cost > budget) return false;
    used += cost;
    return true;
  });
}

export function submissionExtract(
  doc: { dok_id: string; doktyp: string; title: string },
  raw: string,
  promise: Pick<PromiseRecord, 'title' | 'description' | 'keywords'>,
  note: string | undefined,
  evidence: LinkConfig['evidence'],
): SubmissionExtract {
  const maxChars = Math.floor(evidence.max_tokens * evidence.chars_per_token);
  const tier = extractTier1(doc.dok_id, doc.doktyp, raw);
  const header = evidenceHeader(tier, doc.title);
  const lines = linesOf(tier.sections);
  const headings = tier.sections.reduce((n, s) => n + s.heading.length + 6, 0);
  const room = Math.max(0, maxChars - header.length - headings - PASSAGES_HEADING.length - 4);

  const headNeed = lines.reduce((n, l) => n + l.text.length + LINE_COST, 0);
  const passageRoom = Math.max(Math.floor(room * PASSAGE_SHARE), room - headNeed);
  const promiseRoom = Math.floor(passageRoom * PROMISE_PART);

  const squash = (s: string) => s.replace(/\s+/g, ' ');
  const head = squash([...selectHead(lines, room - passageRoom).values()].join('\n'));
  const pool = documentParagraphs(doc.doktyp, raw).filter(
    (p) => !head.includes(squash(shortened(p))),
  );
  const byPromise = matching(pool, searchTerms(promise), promiseRoom);
  const taken = new Set(byPromise.map((p) => p.index));
  const noteTerms = searchTerms({
    title: '',
    description: (note ?? '').slice(0, MAX_NOTE_CHARS),
    keywords: [],
  }).slice(0, MAX_NOTE_TERMS);
  const byNote = matching(
    pool.filter((p) => !taken.has(p.index)),
    noteTerms,
    passageRoom - promiseRoom,
  );
  const picked = [...byPromise, ...byNote].sort((a, b) => a.index - b.index);
  const passages = picked.map(shortened);

  // The head again, with whatever the passages left over, minus what they already show.
  const passageChars = picked.reduce((n, p) => n + label(p).length + shortened(p).length + 2, 0);
  const shown = squash(passages.join('\n'));
  const headLines = selectHead(
    lines.map((l) => (shown.includes(squash(l.text)) ? { ...l, text: '' } : l)),
    room - passageChars,
  );

  const quotable: string[] = [];
  const blocks = [header];
  tier.sections.forEach((s, section) => {
    const out: string[] = [];
    let run: string[] = [];
    let skipped = false;
    const flush = () => {
      if (run.length) quotable.push(run.join('\n'));
      out.push(...run);
      run = [];
    };
    lines.forEach((l, i) => {
      if (l.section !== section) return;
      const text = headLines.get(i);
      if (text) {
        if (skipped) out.push(GAP);
        skipped = false;
        run.push(text);
        // A shortened line ends its stretch.
        if (text !== l.text) {
          flush();
          skipped = true;
        }
      } else {
        flush();
        skipped = true;
      }
    });
    flush();
    if (!out.length) return;
    if (skipped) out.push(GAP);
    blocks.push((s.heading ? `## ${s.heading}\n` : '') + out.join('\n'));
  });
  if (!tier.sections.length) blocks.push('(ingen utdragen text finns för dokumentet)');

  if (picked.length) {
    blocks.push([PASSAGES_HEADING, ...picked.map((p) => label(p) + shortened(p))].join('\n\n'));
    quotable.push(...passages);
  }

  return { text: blocks.join('\n\n').slice(0, maxChars), quotable, passages };
}
