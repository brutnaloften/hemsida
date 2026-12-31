import { VoteSummary } from '@/components/ui/vote-summary';
import { noTallyText, type DecisionRowData } from '@/lib/decision-filter';
import { longDate, resultOf, touchedLine } from '@/lib/decision-text';
import { COMMITTEE_NAMES, type ROLES } from '@/schema/promise';

interface Props {
  row: DecisionRowData;
  href: string;
  /** Role per party in the selected term, from the term record. */
  roles: Record<string, (typeof ROLES)[number]>;
}

/**
 * One decision in a list: what it is about on the left, how it went on the right, stacked on
 * phones (`docs/design/layout-rules.md`). The whole row is one link.
 */
export function DecisionRow({ row, href, roles }: Props) {
  const touched = touchedLine(row.promises);
  return (
    <li className="relative grid grid-cols-[minmax(0,1fr)] items-start gap-x-12 gap-y-4 py-6 hover:bg-accent md:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="min-w-0 space-y-1">
        <p>
          <a
            href={href}
            className="text-pretty break-words text-lg font-semibold leading-snug focus-visible:outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
          >
            {row.title}
          </a>
        </p>
        <p className="text-sm text-muted-foreground">
          {longDate(row.date)} · {COMMITTEE_NAMES[row.committee] ?? row.committee}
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
