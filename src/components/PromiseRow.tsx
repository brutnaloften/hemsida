import { AgreementBadge } from '@/components/ui/agreement-badge';
import { AiTag } from '@/components/ui/ai-tag';
import { VerdictBadge } from '@/components/ui/verdict-badge';
import type { AgreementOutcome, VERDICTS } from '@/schema/promise';

interface Props {
  id: string;
  href: string;
  title: string;
  area?: string;
  /** Page of the source document. */
  page?: number;
  verdict: (typeof VERDICTS)[number];
  assessedBy?: 'ai' | 'human';
  outcome?: AgreementOutcome;
  /** The agreement `outcome` refers to; without it no agreement badge is shown. */
  agreement?: { shortTitle?: string; title: string };
  /** Shown before the title, e.g. party chips. */
  leading?: React.ReactNode;
}

/** One promise in a list; the whole row is one link. */
export function PromiseRow({
  id,
  href,
  title,
  area,
  page,
  verdict,
  assessedBy,
  outcome,
  agreement,
  leading,
}: Props) {
  return (
    <li className="relative flex min-h-11 flex-col gap-2 px-3 py-2 hover:bg-accent sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <span className="flex min-w-0 items-center gap-3">
        {leading}
        <a
          href={href}
          aria-describedby={`status-${id}`}
          className="block min-w-0 focus-visible:outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
        >
          <span className="block break-words font-medium">{title}</span>
          {(area || page !== undefined) && (
            <span className="block text-xs text-muted-foreground">
              {area}
              {area && page !== undefined && ' · '}
              {page !== undefined && <span className="font-mono">s. {page}</span>}
            </span>
          )}
        </a>
      </span>
      <span className="flex flex-wrap items-center gap-2 sm:justify-end">
        <span id={`status-${id}`} className="flex flex-wrap gap-2">
          {agreement && outcome && <AgreementBadge outcome={outcome} source={agreement} />}
          <VerdictBadge verdict={verdict} />
        </span>
        {assessedBy === 'ai' && <AiTag className="relative z-10" />}
      </span>
    </li>
  );
}
