/**
 * Council minutes to stored items, by code only (docs/local-ingest.md, "Reading minutes"). Silence
 * is not support, a reservation is not a no vote, and what is not understood is `not_stated` or
 * `other` and counted in the result. Member names are read only to sum votes and to filter titles.
 */
import { localItemSchema, type LocalItem } from '../../schema.ts';
import { itemKind, itemMethod, itemOutcome, itemReservations } from './classify.ts';
import { namesIn, safeTitle } from './names.ts';
import type { MinutesProfile } from './profile.ts';
import {
  documentLines,
  itemTitle,
  sections,
  splitItems,
  votingSections,
  withoutVoteLists,
} from './text.ts';
import type { MinutesText, ParseResult, ParseWarning } from './types.ts';
import { groupedLists, itemStatements, itemVotes, resultLists, type VoteList } from './votes.ts';

export type { MinutesText, ParseResult, ParseWarning } from './types.ts';

export function parseMinutes(text: MinutesText, profile: MinutesProfile): ParseResult {
  const lines = documentLines(text.pages, profile.diarienummer);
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
  for (const block of blocks) {
    const { paragraph } = block;
    const warn = (code: ParseWarning['code']) => warnings.push({ paragraph, code });
    const raw = itemTitle(block, profile.diarienummer);
    if (!raw) warn('title_not_read');
    const kind = itemKind(raw);
    const parts = sections(block.lines);
    const head = [block.head, ...block.lines.slice(0, 12)].join('\n');
    const diarienummer = profile.diarienummer.exec(head)?.[0];

    // An appendix printed inside the item is not part of what the item says.
    const council = votingSections(sections(withoutVoteLists(block.lines)));
    const read = itemStatements(council, profile);
    if (read.repeated) warn('vote_figures_repeated');
    const own = lists.filter((l) => l.paragraph === paragraph);
    const voted = itemVotes(read.votes, own, profile);
    voted.warnings.forEach(warn);
    const method = itemMethod(council.map((p) => p.text).join('\n'), voted.votes.length);
    if (read.undescribed || (method === 'vote' && voted.votes.length === 0)) {
      warn('vote_figures_not_read');
    }
    const reservations = itemReservations(parts, profile, paragraph);
    if (reservations.unread) warn('reservation_without_party');
    if (reservations.unclear) warn('reservation_unclear');
    const named = raw ? safeTitle(raw, kind, names, profile) : undefined;
    if (named?.shortened) warn('title_shortened');

    const parsed = localItemSchema.safeParse({
      paragraph,
      title: named?.title ?? `§ ${paragraph}`,
      ...(diarienummer ? { diarienummer } : {}),
      kind,
      outcome: itemOutcome(parts, kind),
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
