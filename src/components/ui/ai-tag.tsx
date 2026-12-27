import { cn } from '@/lib/utils';

/** Shown on hover and keyboard focus, and read out as the tag's description. */
export const AI_TAG_WARNING =
  'Den här bedömningen är gjord av en AI-modell (Claude) och har inte granskats av en människa. Den kan innehålla fel. Läs motiveringen och dokumenten och gör din egen bedömning.';

/** The same warning for a model-written text rather than a verdict (the Analys page). */
export const AI_TEXT_WARNING =
  'Den här texten är skriven av en AI-modell (Claude) och har inte granskats av en människa. Den kan innehålla fel. Läs dokumenten och gör din egen bedömning.';

/** Id of the single element holding the verdict warning, rendered once by Layout.astro. */
export const AI_WARNING_ID = 'ai-warning';
/** Id of the element holding the text warning, rendered by Layout.astro on pages that ask for it. */
export const AI_TEXT_WARNING_ID = 'ai-warning-text';

export type AiTagKind = 'verdict' | 'text';

interface Props {
  className?: string;
  /** What the model made: a verdict (default) or a text. Picks the popup and the label. */
  kind?: AiTagKind;
}

/**
 * Small "AI" tag next to a verdict set by a model, or next to a model-written text (`kind="text"`,
 * also a swept "Löpt ut" verdict whose reasoning a model wrote; see aiTagKind).
 * Hover, focus or tap shows the matching shared warning popup (positioned by a delegated script in
 * Layout.astro, so the tag has no handlers of its own, also where a React island renders it);
 * screen readers get the same element as the tag's description. It is a button, so never put it
 * inside a link. A page with `kind="text"` tags passes `aiText` to Layout.astro.
 */
export function AiTag({ className, kind = 'verdict' }: Props) {
  return (
    <span className={cn('ai-tag inline-flex shrink-0', className)}>
      <button
        type="button"
        aria-label={kind === 'text' ? 'AI-text' : 'AI-bedömning'}
        aria-describedby={kind === 'text' ? AI_TEXT_WARNING_ID : AI_WARNING_ID}
        className="relative inline-flex h-[18px] cursor-help after:absolute after:-inset-2 items-center border border-foreground px-1.5 text-[0.6875rem] font-bold leading-none tracking-wider text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        AI
      </button>
    </span>
  );
}
