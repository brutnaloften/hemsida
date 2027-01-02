/**
 * One meeting's items from minutes split over several PDFs (paragraphs adjusted at once are often
 * printed on their own, and may be repeated in the full minutes). One item per paragraph, the most
 * fully read one. A part of a correction that only adds reservations gives its parties and nothing
 * else; any other part's parties are its own, so that a party a revised document removed is gone.
 */
import type { LocalItem } from '../schema.ts';
import type { ParseResult, ParseWarning } from './protocol/types.ts';

export interface DocumentParse {
  /** The document id. */
  id: string;
  result: ParseResult;
}

export type MergedWarning = Omit<ParseWarning, 'code'> & {
  document: string;
  code: ParseWarning['code'] | 'split_items_differ';
};

/** `other` is a read outcome: the council noted something, or decided more than one thing. */
const unread = (outcome: LocalItem['outcome']) => outcome === 'not_stated';

/** No decision of its own: what a correction that adds reservations holds. */
const addsOnly = (item: LocalItem) =>
  unread(item.outcome) && item.method === 'not_stated' && item.votes.length === 0;

/** How much of a decision was read. */
const read = (item: LocalItem) =>
  Number(!unread(item.outcome)) +
  Number(item.method !== 'not_stated') +
  item.votes.length +
  item.reservations.length;

const facts = (item: LocalItem) =>
  JSON.stringify([item.outcome, item.method, item.votes, item.reservations]);

/**
 * What an item holds, each counted on its own so that a gain in one cannot hide a loss in another:
 * votes, votes with party figures, stated figures, wordings of yes and no, and reserving parties.
 */
const holdings = ({ votes, reservations }: LocalItem) => [
  votes.length,
  votes.filter((v) => v.detail === 'per_party').length,
  votes.flatMap((v) => v.totals).filter((n) => n !== null).length,
  votes.flatMap((v) => [v.meaning.yes, v.meaning.no]).filter((m) => m !== null).length,
  reservations.length,
];

/**
 * Whether a new reading of a paragraph has less than the stored one. One that differs but is as
 * full (`approved` to `rejected`) does not.
 */
export function readsLess(stored: LocalItem, next: LocalItem): boolean {
  const now = holdings(next);
  return (
    (!unread(stored.outcome) && unread(next.outcome)) ||
    (stored.method !== 'not_stated' && next.method === 'not_stated') ||
    holdings(stored).some((n, i) => now[i]! < n)
  );
}

export function mergeMinutes(parses: readonly DocumentParse[]): {
  items: LocalItem[];
  warnings: MergedWarning[];
} {
  // The fullest document first, so that it wins a tie.
  const ordered = [...parses].sort((a, b) => b.result.items.length - a.result.items.length);
  interface Held {
    item: LocalItem;
    addition: boolean;
    /** The reserving parties of the corrections' additions. */
    added: string[];
  }
  const paragraphs = new Map<string, Held>();
  const warnings: MergedWarning[] = [];
  for (const { id, result } of ordered) {
    for (const item of result.items) {
      const addition = !!result.correction && addsOnly(item);
      const added = addition ? item.reservations : [];
      const held = paragraphs.get(item.paragraph);
      if (!held) {
        paragraphs.set(item.paragraph, { item, addition, added });
        continue;
      }
      if (facts(held.item) !== facts(item)) {
        warnings.push({ document: id, paragraph: item.paragraph, code: 'split_items_differ' });
      }
      held.added = [...held.added, ...added];
      // An addition never replaces a decision, however many parties it names.
      const better =
        held.addition === addition ? read(item) > read(held.item) : held.addition && !addition;
      if (better) Object.assign(held, { item, addition });
    }
  }
  const items = new Map<string, LocalItem>();
  for (const [paragraph, { item, added }] of paragraphs) {
    // In place: the model pass finds an item's text by the item itself.
    if (added.length) item.reservations = [...new Set([...item.reservations, ...added])].sort();
    items.set(paragraph, item);
  }
  for (const { id, result } of parses) {
    for (const warning of result.warnings) {
      // Missing in one part and read from another.
      if (warning.code === 'missing_paragraph' && items.has(warning.paragraph ?? '')) continue;
      warnings.push({ document: id, ...warning });
    }
  }
  const sorted = [...items.values()].sort((a, b) =>
    a.paragraph.localeCompare(b.paragraph, 'sv', { numeric: true }),
  );
  return { items: sorted, warnings };
}
