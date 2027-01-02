import { cn } from '@/lib/utils';

/** Shown on hover and keyboard focus, and read out as the tag's description. */
export const AI_TAG_WARNING =
  'Den här bedömningen är gjord av en AI-modell (Claude) och har inte granskats av en människa. Den kan innehålla fel. Läs motiveringen och dokumenten och gör din egen bedömning.';

/** The same warning for a model-written text rather than a verdict (the Analys page). */
export const AI_TEXT_WARNING =
  'Den här texten är skriven av en AI-modell (Claude) och har inte granskats av en människa. Den kan innehålla fel. Läs dokumenten och gör din egen bedömning.';

/** For a swept "Löpt ut" verdict: fixed rules set it, a model wrote only the reasoning. */
export const AI_REASONING_WARNING =
  '”Löpt ut” sattes efter fasta regler när mandatperioden tog slut. En AI-modell (Claude) har skrivit motiveringen, och ingen människa har granskat den. Den kan innehålla fel.';

/** Id of the single element holding the verdict warning, rendered once by Layout.astro. */
export const AI_WARNING_ID = 'ai-warning';
/** Id of the element holding the text warning, rendered by Layout.astro on pages that ask for it. */
export const AI_TEXT_WARNING_ID = 'ai-warning-text';

/** Id of the element holding the reasoning warning, rendered like the text warning. */
export const AI_REASONING_WARNING_ID = 'ai-warning-reasoning';

/** For an outcome a model read out of council minutes that the code could not read. */
export const AI_READING_WARNING =
  'Utfallet är avläst ur protokollet av en AI-modell (Claude) och har inte granskats av en människa. Det kan vara fel. Läs protokollet.';

/** Id of the element holding the reading warning, rendered like the text warning. */
export const AI_READING_WARNING_ID = 'ai-warning-reading';

export type AiTagKind = 'verdict' | 'text' | 'reasoning' | 'reading';

const TAGS: Record<AiTagKind, { label: string; warningId: string }> = {
  verdict: { label: 'AI-bedömning', warningId: AI_WARNING_ID },
  text: { label: 'AI-text', warningId: AI_TEXT_WARNING_ID },
  reasoning: { label: 'AI-skriven motivering', warningId: AI_REASONING_WARNING_ID },
  reading: { label: 'AI-avläst utfall', warningId: AI_READING_WARNING_ID },
};

interface Props {
  className?: string;
  /**
   * What the model made: a verdict (default), a text, or only the reasoning of a swept verdict.
   * Picks the popup and the label.
   */
  kind?: AiTagKind;
}

/**
 * Use it only on judgements, analyses and reasoning, never on a name, a heading above a list or a
 * list (`docs/design/layout-rules.md`).
 *
 * Small "AI" tag next to a verdict set by a model, next to a model-written text (`kind="text"`), or
 * next to a swept "Löpt ut" verdict whose reasoning a model wrote (`kind="reasoning"`, see aiTagKind).
 * Hover, focus or tap shows the matching shared warning popup (positioned by a delegated script in
 * Layout.astro, so the tag has no handlers of its own, also where a React island renders it);
 * screen readers get the same element as the tag's description. It is a button, so never put it
 * inside a link. A page with `kind="text"` tags passes `aiText` to Layout.astro, one with
 * `kind="reasoning"` tags passes `aiReasoning`.
 */
export function AiTag({ className, kind = 'verdict' }: Props) {
  return (
    <span className={cn('ai-tag inline-flex shrink-0', className)}>
      <button
        type="button"
        aria-label={TAGS[kind].label}
        aria-describedby={TAGS[kind].warningId}
        className="relative inline-flex h-[18px] cursor-help after:absolute after:-inset-2 items-center rounded border border-foreground px-1.5 text-[0.6875rem] font-bold leading-none tracking-wider text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        AI
      </button>
    </span>
  );
}
