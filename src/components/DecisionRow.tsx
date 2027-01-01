import { AiTag } from '@/components/ui/ai-tag';
import { VoteSummary } from '@/components/ui/vote-summary';
import {
  DECISION_COMMITTEE_NAMES,
  noTallyText,
  shownTitle,
  type DecisionRowData,
} from '@/lib/decision-filter';
import { longDate, resultOf, touchedLine } from '@/lib/decision-text';
import { cn } from '@/lib/utils';
import type { ROLES } from '@/schema/promise';

interface Props {
  row: DecisionRowData;
  href: string;
  /** Role per party in the selected term, from the term record. */
  roles: Record<string, (typeof ROLES)[number]>;
  /** A bordered card, as on the start page; otherwise a row in a divided list. */
  card?: boolean;
}

/**
 * One decision in a list: what it is about on the left, how it went on the right, stacked on
 * phones (`docs/design/layout-rules.md`). The whole row or card is one link.
 */
export function DecisionRow({ row, href, roles, card }: Props) {
  const touched = touchedLine(row.promises);
  return (
    <li
      className={cn(
        'relative grid grid-cols-[minmax(0,1fr)] items-start gap-x-12 gap-y-4 hover:bg-accent md:grid-cols-[minmax(0,1fr)_20rem]',
        card ? 'rounded border p-4' : 'py-6',
      )}
    >
      <div className="min-w-0 space-y-1">
        <p>
          <a
            href={href}
            className={cn(
              'text-pretty break-words text-lg font-semibold leading-snug focus-visible:outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring',
              card && 'after:rounded',
            )}
          >
            {shownTitle(row)}
          </a>
          {row.headline && <AiTag kind="text" className="relative z-10 ml-2 align-middle" />}
        </p>
        <p className="text-sm text-muted-foreground">
          {longDate(row.date)} · {DECISION_COMMITTEE_NAMES[row.committee] ?? row.committee}
        </p>
        {touched && <p className="text-sm text-muted-foreground">{touched}</p>}
      </div>
      <div className="grid min-w-0 gap-2.5">
        <p className="text-[0.9375rem] font-semibold">{resultOf(row).label}</p>
        {row.totals && row.sides ? (
          <VoteSummary totals={row.totals} sides={row.sides} roles={roles} />
        ) : (
          <p className="text-sm text-muted-foreground">{noTallyText(row)}</p>
        )}
        {row.note && <p className="max-w-[60ch] text-sm text-muted-foreground">{row.note}</p>}
      </div>
    </li>
  );
}
