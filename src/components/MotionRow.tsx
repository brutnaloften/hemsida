import { PartyChip } from '@/components/ui/party-chip';
import { ResultBadge } from '@/components/ui/result-badge';
import { longDate, touchedByMotion, yrkandeCount } from '@/lib/decision-text';
import { MOTION_RESULT_TONES, type MotionRowData } from '@/lib/motion-filter';
import type { ROLES } from '@/schema/promise';

interface Props {
  row: MotionRowData;
  href: string;
  /** Role per party in the selected term, from the term record. */
  roles: Record<string, (typeof ROLES)[number]>;
}

/**
 * One motion in the list, laid out as a decision row (`docs/design/layout-rules.md`): what it is on
 * the left, how the Riksdag answers it on the right. The whole row is one link.
 */
export function MotionRow({ row, href, roles }: Props) {
  const touched = touchedByMotion(row.promises);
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
        {row.formal && <p className="break-words text-[0.9375rem]">{row.formal}</p>}
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          {row.parties.length > 0 && (
            <span className="flex gap-1">
              {row.parties.map((p) => (
                <PartyChip key={p} party={p} role={roles[p]} size="inline" />
              ))}
            </span>
          )}
          {longDate(row.filed)} · Mot. {row.designation}
        </p>
        {row.decision && (
          <p className="break-words text-sm text-muted-foreground">{row.decision}</p>
        )}
        {touched && <p className="text-sm text-muted-foreground">{touched}</p>}
      </div>
      <div className="grid min-w-0 gap-2.5">
        <ResultBadge tone={MOTION_RESULT_TONES[row.result]} label={row.label} />
        {row.counts ? (
          <dl className="grid grid-cols-[auto_auto] justify-start gap-x-4 text-sm text-muted-foreground">
            {row.counts.map(([label, count]) => (
              <div key={label} className="contents">
                <dt>{label}</dt>
                <dd className="text-right tabular-nums">{yrkandeCount(count)}</dd>
              </div>
            ))}
          </dl>
        ) : (
          row.yrkanden > 0 && (
            <p className="text-sm text-muted-foreground">{yrkandeCount(row.yrkanden)}</p>
          )
        )}
      </div>
    </li>
  );
}
