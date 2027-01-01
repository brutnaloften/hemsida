/**
 * Council minutes to stored items, by code only (docs/local-ingest.md, "Reading minutes"). Silence
 * is not support, a reservation is not a no vote, and what is not understood is `not_stated` or
 * `other` and counted in the result. Member names are read only to sum votes and to filter titles.
 */
import { localItemSchema, type LocalItem } from '../../schema.ts';
import { itemKind, itemMethod, itemOutcome, itemReservations } from './classify.ts';
import { namesIn, safeTitle } from './names.ts';
import { squash } from './parties.ts';
import type { MinutesProfile } from './profile.ts';
import {
  documentLines,
  itemTitle,
  sections,
  splitItems,
  votingSections,
  withoutVoteLists,
  type Section,
} from './text.ts';
import type { MinutesText, ParseResult, ParseWarning } from './types.ts';
import { groupedLists, itemStatements, itemVotes, resultLists, type VoteList } from './votes.ts';

export type { MinutesText, ParseResult, ParseWarning } from './types.ts';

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

/** The lines with the place's headings renamed, and a decision that has none given one. */
function withOwnHeadings(lines: readonly string[], profile: MinutesProfile): string[] {
  const renamed = lines.map((line) => profile.headings[squash(line)] ?? line);
  if (!profile.decisionUnderCaseNumber) return renamed;
  return renamed.flatMap((line, i) => {
    if (!profile.diarienummer.test(line)) return [line];
    const next = renamed.slice(i + 1, i + 6).find((l) => l.trim());
    return next && /^\s*1\. att /u.test(next) ? [line, 'Beslut'] : [line];
  });
}

export function parseMinutes(text: MinutesText, profile: MinutesProfile): ParseResult {
  const lines = withOwnHeadings(documentLines(text.pages, profile.diarienummer), profile);
  const { items: blocks, missing, appendix } = splitItems(lines);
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
  for (const block of blocks) {
    const { paragraph } = block;
    const warn = (code: ParseWarning['code']) => warnings.push({ paragraph, code });
    const raw = itemTitle(block, profile.diarienummer);
    if (!raw) warn('title_not_read');
    const parts = sections(block.lines);
    const kind = justFiled(parts) ? 'motions_filed' : struck(parts) ? 'procedural' : itemKind(raw);
    const head = [block.head, ...block.lines.slice(0, 12)].join('\n');
    const diarienummer = profile.diarienummer.exec(head)?.[0];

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
    );
    if (unread || read.unread) warn('vote_figures_not_read');
    const reservations = itemReservations(parts, profile);
    if (reservations.unclear || reservations.missed) warn('reservation_unclear');
    const outcome = itemOutcome(parts, kind, raw);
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
  }

  return {
    items,
    warnings,
    counts: {
      items: items.length,
      outcomeOther: items.filter((i) => i.outcome === 'other').length,
      outcomeNotStated: items.filter((i) => i.outcome === 'not_stated').length,
      votes: items.reduce((n, i) => n + i.votes.length, 0),
    },
  };
}
