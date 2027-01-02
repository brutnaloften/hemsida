import type { LocalItem } from '../../schema.ts';

export type LocalItemKind = LocalItem['kind'];
export type LocalOutcome = LocalItem['outcome'];

export interface MinutesText {
  /** Plain text of each PDF page. */
  pages: readonly string[];
  /** The same pages in pypdf's layout mode; needed only for `columns` vote lists. */
  layoutPages?: readonly string[];
}

/** Never holds text from the document, so that a report cannot name anyone. */
export interface ParseWarning {
  paragraph?: string;
  code:
    | 'no_items'
    | 'missing_paragraph'
    | 'title_not_read'
    | 'title_shortened'
    | 'vote_figures_repeated'
    | 'vote_rows_unclear'
    | 'reservation_unclear'
    | 'appendix_not_read'
    | 'vote_figures_not_read'
    | 'vote_sum_mismatch'
    | 'vote_unknown_party'
    | 'vote_list_without_item'
    | 'vote_list_without_totals'
    | 'outcome_not_recognised'
    | 'item_invalid';
}

/**
 * A decision or motion answer whose outcome the code did not read, for the model pass
 * (`../model-pass.ts`). Names are masked; never stored or logged.
 */
export interface UnreadItem {
  paragraph: string;
  /** The whole item. */
  text: string;
  /** What stands under "Beslut"; empty without such a heading. */
  decision: string;
}

export interface ParseResult {
  items: LocalItem[];
  /** The document holds a correction (the profile's `correctionHeading`). */
  correction?: boolean;
  unread?: UnreadItem[];
  warnings: ParseWarning[];
  counts: { items: number; outcomeOther: number; outcomeNotStated: number; votes: number };
}
