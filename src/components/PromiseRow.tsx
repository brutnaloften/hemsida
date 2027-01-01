import { AiTag } from '@/components/ui/ai-tag';
import { VerdictBadge } from '@/components/ui/verdict-badge';
import { agreementOutcomeLabel, type AgreementOutcome, type VERDICTS } from '@/schema/promise';

interface Props {
  id: string;
  href: string;
  title: string;
  area?: string;
  verdict: (typeof VERDICTS)[number];
  /** The term has ended (see `verdictLabel`). */
  ended: boolean;
  aiTag?: boolean;
  outcome?: AgreementOutcome;
  /** The agreement `outcome` refers to; without it no agreement outcome is shown. */
  agreement?: { shortTitle?: string; title: string };
  /** The party chips, on the line under the title. */
  chips?: React.ReactNode;
}

/**
 * One promise in a divided list: title, chips and area on the left, the verdict with the
 * agreement outcome under it on the right, stacked on phones (`docs/design/layout-rules.md`). The
 * whole row is one link.
 */
export function PromiseRow({
  id,
  href,
  title,
  area,
  verdict,
  ended,
  aiTag,
  outcome,
  agreement,
  chips,
}: Props) {
  const outcomeText = agreement && outcome && agreementOutcomeLabel(outcome, agreement);
  return (
    <li className="relative grid grid-cols-[minmax(0,1fr)] items-start gap-x-8 gap-y-4 py-4 hover:bg-accent sm:grid-cols-[minmax(0,1fr)_11rem]">
      <div className="grid min-w-0 gap-2">
        <a
          href={href}
          aria-describedby={outcomeText ? `status-${id} outcome-${id}` : `status-${id}`}
          className="break-words font-medium focus-visible:outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
        >
          {title}
        </a>
        {(chips || area) && (
          <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
            {chips}
            {area && <span>{area}</span>}
          </div>
        )}
      </div>
      <div className="grid min-w-0 justify-items-start gap-1.5">
        <div className="flex items-center gap-2">
          <span id={`status-${id}`}>
            <VerdictBadge verdict={verdict} ended={ended} />
          </span>
          {aiTag && <AiTag className="relative z-10" />}
        </div>
        {outcomeText && (
          <p id={`outcome-${id}`} className="break-words text-sm text-muted-foreground">
            {outcomeText}
          </p>
        )}
      </div>
    </li>
  );
}
