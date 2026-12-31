import { PartyChip } from '@/components/ui/party-chip';
import { noTallyText, type DecisionRowData } from '@/lib/decision-filter';
import { longDate, promiseCountLabel, resultOf, tallyLabel } from '@/lib/decision-text';
import { partyName } from '@/lib/promise-labels';
import { cn } from '@/lib/utils';
import { COMMITTEE_NAMES, VOTE_VALUES, type ROLES } from '@/schema/promise';

interface Props {
  row: DecisionRowData;
  href: string;
  /** Role per party in the selected term, from the term record. */
  roles: Record<string, (typeof ROLES)[number]>;
}

const SIDE_LABELS = ['Ja', 'Nej', 'Avstår'];

/** One decision in a list; the whole row is one link. */
export function DecisionRow({ row, href, roles }: Props) {
  const [yes, no, abstain] = row.totals ?? [0, 0, 0];
  return (
    <li className="relative grid grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-2 py-4 hover:bg-accent sm:grid-cols-[minmax(0,1fr)_auto]">
      <div className="min-w-0 space-y-1.5">
        <p className="text-[0.8125rem] text-muted-foreground">
          <span className="font-mono">{longDate(row.date)}</span> ·{' '}
          {COMMITTEE_NAMES[row.committee] ?? row.committee} ·{' '}
          <span className="font-mono">{row.designation}</span>
        </p>
        <p>
          <a
            href={href}
            className="break-words text-[1.0625rem] font-semibold focus-visible:outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
          >
            {row.title}
          </a>
        </p>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span className="font-semibold">{resultOf(row).label}</span>
          {row.totals ? (
            <>
              <span className="vote-bar max-w-56" role="img" aria-label={tallyLabel(row.totals)}>
                {VOTE_VALUES.map(
                  (v, i) =>
                    row.totals![i]! > 0 && (
                      <span key={v} data-vote={v} style={{ flex: `${row.totals![i]} 0 0` }} />
                    ),
                )}
              </span>
              <span>
                <strong>{yes}</strong> ja · <strong>{no}</strong> nej
                {abstain > 0 && (
                  <>
                    {' '}
                    · <strong>{abstain}</strong> avstår
                  </>
                )}
              </span>
            </>
          ) : (
            <span className="text-muted-foreground">{noTallyText(row)}</span>
          )}
        </p>
        {row.note && <p className="text-sm">{row.note}</p>}
        {row.sides && (
          <ul className="flex flex-wrap gap-x-4 gap-y-2">
            {row.sides.map(
              (side, i) =>
                side.length > 0 && (
                  <li key={SIDE_LABELS[i]} className="flex flex-wrap items-center gap-1">
                    <span className="mr-1 text-xs text-muted-foreground">{SIDE_LABELS[i]}</span>
                    {side.map((party) => (
                      <PartyChip
                        key={party}
                        party={party}
                        role={roles[party]}
                        size="inline"
                        title={partyName(party)}
                      />
                    ))}
                  </li>
                ),
            )}
          </ul>
        )}
      </div>
      <p className="sm:text-right">
        <span
          className={cn(
            'inline-flex min-h-[26px] items-center whitespace-nowrap border-[1.5px] px-2.5 text-[0.8125rem]',
            row.promises > 0
              ? 'border-foreground font-semibold'
              : 'border-dashed border-[var(--dashed)] font-medium text-muted-foreground',
          )}
        >
          {promiseCountLabel(row.promises)}
        </span>
      </p>
    </li>
  );
}
