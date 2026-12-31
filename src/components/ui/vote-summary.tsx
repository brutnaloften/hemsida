/**
 * The one vote block of a list row or box: the bar, then a row per side with its figure and its
 * parties (`docs/design/layout-rules.md`). Absent members show in the bar and its label only.
 */
import { PartyChip } from '@/components/ui/party-chip';
import { tallyLabel } from '@/lib/decision-text';
import { partyName } from '@/lib/promise-labels';
import { VOTE_VALUES, type ROLES } from '@/schema/promise';

const SIDE_LABELS = ['Ja', 'Nej', 'Avstår'] as const;

interface Props {
  /** Members voting yes, no, abstain, absent. */
  totals: readonly number[];
  /** The parties on each side: yes, no, abstain. */
  sides: readonly (readonly string[])[];
  /** Role per party in the term, from the term record. */
  roles: Record<string, (typeof ROLES)[number] | undefined>;
  /** Other words for the three sides: a motion's yrkande is voted för or emot. */
  labels?: readonly [string, string, string];
}

export function VoteSummary({ totals, sides, roles, labels = SIDE_LABELS }: Props) {
  return (
    <div className="grid min-w-0 gap-2.5">
      <div className="vote-bar vote-bar-slim" role="img" aria-label={tallyLabel(totals, labels)}>
        {VOTE_VALUES.map(
          (v, i) =>
            totals[i]! > 0 && <span key={v} data-vote={v} style={{ flex: `${totals[i]} 0 0` }} />,
        )}
      </div>
      <dl className="grid grid-cols-[3.25rem_2.25rem_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5 text-sm">
        {labels.map(
          (label, i) =>
            totals[i]! > 0 && (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="text-right font-semibold tabular-nums">{totals[i]}</dd>
                <dd className="flex flex-wrap gap-1 pl-2">
                  {sides[i]?.map((party) => (
                    <PartyChip
                      key={party}
                      party={party}
                      role={roles[party]}
                      size="compact"
                      title={partyName(party)}
                    />
                  ))}
                </dd>
              </div>
            ),
        )}
      </dl>
    </div>
  );
}
