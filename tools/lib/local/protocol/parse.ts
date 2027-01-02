/**
 * Council minutes to stored items, by code only (docs/local-ingest.md, "Reading minutes"). Silence
 * is not support, a reservation is not a no vote, and what is not understood is `not_stated` or
 * `other` and counted in the result. Member names are read only to sum votes and to filter titles.
 */
import { localItemSchema, type LocalItem } from '../../schema.ts';
import { itemKind, itemMethod, itemOutcome, itemReservations } from './classify.ts';
import { nameMask } from './mask.ts';
import { namesIn, safeTitle } from './names.ts';
import { squash } from './parties.ts';
import type { MinutesProfile } from './profile.ts';
import {
  documentLines,
  isHeading,
  itemTitle,
  sections,
  splitItems,
  stripFurniture,
  votingSections,
  withoutVoteLists,
  type Section,
} from './text.ts';
import type { MinutesText, ParseResult, ParseWarning, UnreadItem } from './types.ts';
import {
  appendedLists,
  attachedLists,
  groupedLists,
  headedResultLists,
  itemStatements,
  itemVotes,
  numberedLists,
  seatedLists,
  resultLists,
  summedLists,
  sheetLists,
  type VoteList,
} from './votes.ts';

export type { MinutesText, ParseResult, ParseWarning } from './types.ts';

const READ_BY_MODEL = new Set<LocalItem['kind']>(['decision', 'motion_answer']);

/**
 * A motion that has only been taken in and sent out for an opinion: the council notes it, and it is
 * not yet answered.
 */
function justFiled(parts: readonly Section[]): boolean {
  const said = (heading: string) =>
    parts
      .filter((p) => p.heading === heading)
      .map((p) => p.text.replace(/\s+/g, ' ').trim())
      .join(' ');
  return (
    /^Informationen noteras\.?$/.test(said('Beslut')) &&
    /^Motion från .+ inkommen [\d-]+ .*har överlämnat motionen till .+ för yttrande\.$/.test(
      said('Ärendet i korthet'),
    )
  );
}

/** An item taken off the agenda: nothing was decided on it. */
const struck = (parts: readonly Section[]) =>
  parts.every((p) => p.heading !== 'Beslut') &&
  parts.some((p) => /^\s*Ärendet utgår från dagens sammanträde\.\s*$/u.test(p.text));

/** "om be-\nlysning" and a word split by a soft hyphen, joined. "social-\noch" keeps its hyphen. */
const joinWrappedWords = (page: string) =>
  page
    .replace(/\u00AD[^\S\n]*\n[^\S\n]*/gu, '')
    .replace(/\u00AD/gu, '')
    .replace(/(\p{Ll})-[^\S\n]*\n[^\S\n]*(?!(?:och|eller|samt|respektive) )(?=\p{Ll})/gu, '$1');

/** The lines without another body's handling (`otherBodies`). */
function withoutOtherBodies(lines: readonly string[], { otherBodies }: MinutesProfile): string[] {
  if (!otherBodies) return [...lines];
  let inside = false;
  return lines.filter((line) => {
    if (otherBodies.from.test(line)) inside = true;
    else if (inside && otherBodies.to.test(line)) inside = false;
    return !inside;
  });
}

/**
 * A page with the place's headings renamed. Before the page headers are looked for, so that a
 * heading printed at the top of many pages is not taken for one.
 */
const renameHeadings = (page: string, profile: MinutesProfile) =>
  (profile.joinWraps ? joinWrappedWords(page) : page)
    .split('\n')
    .map((line) => profile.headings[squash(line)] ?? line)
    .join('\n');

/** The lines without the decision's lead-in and the dashes that mark the points under it. */
function withoutDecisionLead(
  lines: readonly string[],
  { decisionLead: lead, bulletPoints, attPoints }: MinutesProfile,
): string[] {
  if (!lead) return [...lines];
  const mark = bulletPoints ? /^\s*[-–•]\s+/u : /^\s*[-–]\s+/u;
  // Whether a dash here opens a point: right after the lead-in, or after a finished sentence.
  let inside = false;
  let open = false;
  return lines.flatMap((line) => {
    if (lead.test(line)) {
      inside = open = true;
      return [];
    }
    if (inside && isHeading(line)) inside = false;
    const text = squash(line);
    if (!inside || !text) return [line];
    // Numbered, so that each point is read on its own (classify.ts, `decisionSentences`).
    if (attPoints && /^\s*att\s{2,}/u.test(line)) return [line.replace(/^\s*att\s+/u, '1. att ')];
    const point = open ? line.replace(mark, '') : line;
    open = /\.$/.test(text);
    return [point];
  });
}

/** What follows a reference on a line of its own, and never a paragraph heading. */
const AFTER_REFERENCE = /^(?:•|Beslutet skickas till$|Beslutsunderlag$|§ ?\d+$)/u;

/**
 * The lines with a wrapped reference ("… presidium 2025-09-30" / "§ 117", in a list of documents)
 * joined to the line it came from, so that it is not read as a paragraph heading. A heading is
 * followed by its title.
 */
function joinReferences(lines: readonly string[]): string[] {
  const out = [...lines];
  const filled = out.flatMap((line, i) => (squash(line) ? [i] : []));
  // From the end, so that a run of references is joined whole.
  for (let at = filled.length - 2; at > 0; at--) {
    const i = filled[at]!;
    if (!/^§ ?\d+$/u.test(squash(out[i]!))) continue;
    if (!AFTER_REFERENCE.test(squash(out[filled[at + 1]!]!))) continue;
    if (!/\d{4}-\d\d-\d\d$/u.test(squash(out[filled[at - 1]!]!))) continue;
    out[filled[at - 1]!] += ` ${squash(out[i]!)}`;
    out[i] = '';
  }
  return out;
}

/** The lines with the profile's marks taken off, and a heading before each unheaded section. */
function markSections(
  lines: readonly string[],
  { lineMarks = [], sectionStarts = [] }: MinutesProfile,
): string[] {
  if (!lineMarks.length && !sectionStarts.length) return [...lines];
  let heading = '';
  let previous = '';
  return lines.flatMap((raw) => {
    const line = lineMarks.reduce((l, mark) => l.replace(mark, ''), raw);
    const text = squash(line);
    const ended = previous === '' || /[.:”]$|^-{3}$/u.test(previous) || isHeading(previous);
    if (squash(raw)) previous = squash(raw);
    if (!text) return [line];
    if (isHeading(text)) heading = text;
    if (/^§/u.test(text)) heading = '';
    const start = sectionStarts.find(
      (s) => s.pattern.test(line) && (!s.afterSentence || (ended && heading !== 'Beslut')),
    );
    if (!start || heading === start.heading) return [line];
    heading = start.heading;
    return [start.heading, line];
  });
}

export function parseMinutes(text: MinutesText, profile: MinutesProfile): ParseResult {
  const { pageFurniture } = profile;
  const pages = text.pages.map((page) =>
    renameHeadings(pageFurniture ? stripFurniture(page, pageFurniture) : page, profile),
  );
  // Where the profile names every header line, nothing else is dropped for being repeated.
  const keep = profile.furnitureOnly ? /(?:)/u : profile.diarienummer;
  const own = documentLines(pages, keep);
  const lines = markSections(profile.wrappedReferences ? joinReferences(own) : own, profile);
  const {
    items: found,
    missing,
    appendix,
  } = splitItems(lines, {
    gaps: profile.paragraphGaps,
    decisionLead: profile.decisionLead,
    reservationSection: profile.reservationSection,
    contents: profile.contentsList,
    headingHead: profile.headingHead,
    bareHeadings: profile.bareHeadings,
    appendixStart: profile.appendixStart,
    appendixStartOnly: profile.appendixStartOnly,
  });
  // After the split, which looks for the lead-in.
  const blocks = found.map((b) => {
    const own = withoutDecisionLead(withoutOtherBodies(b.lines, profile), profile);
    const end = profile.endsAtRecipients
      ? own.findIndex((l) => squash(l) === 'Expedieras till')
      : -1;
    // Whether the item says that a list of its votes is appended. The list's own label does not.
    const listsVotes = /framgår av (?:voterings|under)bilaga/iu.test(squash(own.join('\n')));
    return { ...b, listsVotes, lines: end < 0 ? own : own.slice(0, end) };
  });
  const warnings: ParseWarning[] = missing.map((paragraph) => ({
    paragraph,
    code: 'missing_paragraph',
  }));
  if (blocks.length === 0) warnings.push({ code: 'no_items' });
  if (appendix) warnings.push({ code: 'appendix_not_read' });
  const names = namesIn(text.pages.join('\n'));

  const lists: VoteList[] = [];
  if (profile.voteLists.includes('named')) lists.push(...resultLists(lines, 'named'));
  if (profile.voteLists.includes('grouped')) {
    // Printed inside the item it belongs to.
    for (const list of groupedLists(lines)) {
      const block = blocks.filter((b) => b.start < list.line).at(-1);
      lists.push({ ...list, paragraph: list.paragraph ?? block?.paragraph });
    }
  }
  if (profile.voteLists.includes('sheets')) {
    // Printed after the item it belongs to, which says so.
    for (const list of sheetLists(lines)) {
      const block = blocks.filter((b) => b.start < list.line).at(-1);
      lists.push({ ...list, paragraph: block?.listsVotes ? block.paragraph : undefined });
    }
  }
  if (profile.voteLists.includes('numbered')) {
    // Appended after the items; each item cites its list's number.
    for (const { number, ...list } of numberedLists(lines)) {
      const cites = new RegExp(`voteringslista ${number}(?!\\d)`, 'u');
      const citing = blocks.filter((b) => cites.test(squash(b.lines.join('\n'))));
      lists.push({ ...list, paragraph: citing.length === 1 ? citing[0]!.paragraph : undefined });
    }
  }
  if (profile.voteLists.includes('attached')) {
    // Appended after the items; each item cites its appendix's number.
    for (const list of attachedLists(lines, text.pages.join('\n'))) {
      const { number } = list;
      const cites = new RegExp(`protokollsbilaga ${number}(?!\\d)`, 'iu');
      const citing = blocks.filter((b) => cites.test(squash(b.lines.join('\n'))));
      lists.push({ ...list, paragraph: citing.length === 1 ? citing[0]!.paragraph : undefined });
    }
  }
  if (profile.voteLists.includes('appended')) lists.push(...appendedLists(lines));
  if (profile.voteLists.includes('seated')) {
    // Appended after the items; each item cites its appendix's number.
    for (const { number, ...list } of seatedLists(lines)) {
      const cites = new RegExp(`röstar framgår av bilaga ${number}(?!\\d)`, 'iu');
      const citing = blocks.filter((b) => cites.test(squash(b.lines.join('\n'))));
      lists.push({ ...list, paragraph: citing.length === 1 ? citing[0]!.paragraph : undefined });
    }
  }
  if (profile.voteLists.includes('resulted')) {
    for (const list of headedResultLists(lines)) {
      // A list without its item's number is the one whose number the item's text cites.
      const cites = new RegExp(`omröstningslista (?:nr\\.? )?${list.number}(?!\\d)`, 'u');
      const citing = blocks.filter((b) => cites.test(squash(b.lines.join('\n'))));
      lists.push({
        ...list,
        paragraph: list.paragraph ?? (citing.length === 1 ? citing[0]!.paragraph : undefined),
      });
    }
  }
  if (profile.voteLists.includes('summed') && text.layoutPages) {
    const grid = text.layoutPages.flatMap((p) => p.split('\n'));
    for (const { number, nth, ...list } of summedLists(grid)) {
      // Printed at the end of its item, under the same heading in both readings.
      const heading = new RegExp(`Voteringslista nr\\. ${number}\\s*$`, 'u');
      const at = lines.flatMap((line, i) => (heading.test(line) ? [i] : []))[nth] ?? -1;
      const block = at < 0 ? undefined : blocks.filter((b) => b.start < at).at(-1);
      lists.push({ ...list, paragraph: block?.paragraph });
    }
  }
  if (profile.voteLists.includes('columns') && text.layoutPages) {
    lists.push(
      ...resultLists(
        text.layoutPages.flatMap((p) => p.split('\n')),
        'columns',
      ),
    );
  }
  for (const list of lists) {
    if (!blocks.some((b) => b.paragraph === list.paragraph)) {
      warnings.push({ code: 'vote_list_without_item' });
    }
  }

  const items: LocalItem[] = [];
  const unreadItems: UnreadItem[] = [];
  const mask = nameMask(text.pages.join('\n'), names, profile);
  for (const block of blocks) {
    const { paragraph } = block;
    const warn = (code: ParseWarning['code']) => warnings.push({ paragraph, code });
    const whole = itemTitle(
      profile.headingHead ? { ...block, head: '' } : block,
      // Printed in the title itself, where it is not what ends the title.
      profile.caseNumberInTitle ? /(?!)/u : profile.diarienummer,
      profile.titleUntilBreak,
      profile.titleStop,
      profile.titleRunsToCaseNumber,
    );
    const raw = profile.titleTail ? whole.replace(profile.titleTail, '') : whole;
    if (!raw) warn('title_not_read');
    const parts = sections(block.lines);
    const common = justFiled(parts)
      ? 'motions_filed'
      : struck(parts)
        ? 'procedural'
        : itemKind(raw, parts);
    const titled = profile.shapes?.titleKinds?.find(([, title]) => title.test(raw))?.[0];
    // A place may also call a matter a decision although a word of its title reads as procedure.
    const placeKind =
      common === 'decision' || (common === 'procedural' && titled === 'decision' && !struck(parts))
        ? titled
        : undefined;
    const kind = placeKind ?? common;
    const head = [block.head, ...block.lines.slice(0, 12)].join('\n');
    // Where the title prints it, one in the text below is another matter's.
    const diarienummer = profile.diarienummer.exec(profile.caseNumberInTitle ? whole : head)?.[0];

    // An appendix printed inside the item is not part of what the item says.
    const council = votingSections(sections(withoutVoteLists(block.lines)));
    const read = itemStatements(council, profile);
    if (read.repeated) warn('vote_figures_repeated');
    const own = lists.filter((l) => l.paragraph === paragraph);
    const voted = itemVotes(read.votes, own, profile);
    voted.warnings.forEach(warn);
    const { method, unread } = itemMethod(
      sections(withoutVoteLists(block.lines)),
      voted.votes.length,
      profile.shapes,
    );
    if (unread || read.unread) warn('vote_figures_not_read');
    const reservations = itemReservations(parts, profile);
    if (reservations.unclear || reservations.missed) warn('reservation_unclear');
    const said = profile.quotedWordings
      ? parts.map((p) =>
          p.heading === 'Beslut' ? { ...p, text: p.text.replace(/”[^”]*”/gu, '') } : p,
        )
      : parts;
    const outcome = itemOutcome(said, kind, raw, profile.shapes);
    const decided = parts.some((p) => p.heading === 'Beslut' && p.text.trim());
    if (outcome === 'not_stated' && decided) warn('outcome_not_recognised');
    const named = raw ? safeTitle(raw, kind, names, profile) : undefined;
    if (named?.shortened) warn('title_shortened');

    const parsed = localItemSchema.safeParse({
      paragraph,
      title: named?.title ?? `§ ${paragraph}`,
      ...(diarienummer ? { diarienummer } : {}),
      kind,
      outcome,
      method,
      votes: voted.votes,
      reservations: reservations.parties,
    });
    if (parsed.success) items.push(parsed.data);
    else warn('item_invalid');
    if (parsed.success && outcome === 'not_stated' && READ_BY_MODEL.has(kind)) {
      const said = parts.filter((p) => p.heading === 'Beslut').map((p) => p.text);
      unreadItems.push({
        paragraph,
        text: mask(block.lines.join('\n')),
        decision: mask(said.join('\n')),
      });
    }
  }

  const { correctionHeading } = profile;
  const correction =
    !!correctionHeading &&
    text.pages.some((page) => page.split('\n').some((line) => squash(line) === correctionHeading));

  return {
    items,
    correction,
    unread: unreadItems,
    warnings,
    counts: {
      items: items.length,
      outcomeOther: items.filter((i) => i.outcome === 'other').length,
      outcomeNotStated: items.filter((i) => i.outcome === 'not_stated').length,
      votes: items.reduce((n, i) => n + i.votes.length, 0),
    },
  };
}
