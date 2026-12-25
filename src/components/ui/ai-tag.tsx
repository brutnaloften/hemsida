import { cn } from '@/lib/utils';

/** Shown on hover and keyboard focus, and read out as the tag's description. */
export const AI_TAG_WARNING =
  'Den här bedömningen är gjord av en AI-modell (Claude) och har inte granskats av en människa. Den kan innehålla fel. Läs motiveringen och dokumenten och gör din egen bedömning.';

/** Id of the single element holding the warning, rendered once by Layout.astro. */
export const AI_WARNING_ID = 'ai-warning';

interface Props {
  className?: string;
}

/**
 * Small "AI" tag next to a verdict that was set by a model. Hover, focus or tap shows the shared
 * warning popup (positioned by a delegated script in Layout.astro, so the tag has no handlers of its
 * own, also where a React island renders it); screen readers
 * get the same element as the tag's description. It is a button, so never put it inside a link.
 */
export function AiTag({ className }: Props) {
  return (
    <span className={cn('ai-tag inline-flex shrink-0', className)}>
      <button
        type="button"
        aria-label="AI-bedömning"
        aria-describedby={AI_WARNING_ID}
        className="relative inline-flex h-[18px] cursor-help after:absolute after:-inset-2 items-center border border-foreground px-1.5 text-[0.6875rem] font-bold leading-none tracking-wider text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        AI
      </button>
    </span>
  );
}
