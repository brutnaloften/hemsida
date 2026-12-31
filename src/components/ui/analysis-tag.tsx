/** Shown on hover, keyboard focus and tap, and read out as the tag's description. */
export const ANALYSIS_TAG_TEXT =
  'En analys är vår tolkning av vad som har hänt och varför. Den är inte ett citat ur något dokument.';

/** Id of the element holding the text, rendered by Layout.astro on pages that ask for it. */
export const ANALYSIS_TAG_TEXT_ID = 'analysis-explanation';

/**
 * The purple "Analys" tag. It shares the popup script of the AI tag (the `ai-tag` class, see
 * Layout.astro); a page that renders it passes `analysisTag` to Layout.astro. It is a button, so
 * never put it inside a link.
 */
export function AnalysisTag() {
  return (
    <span className="ai-tag inline-flex shrink-0">
      <button
        type="button"
        aria-describedby={ANALYSIS_TAG_TEXT_ID}
        className="relative cursor-help border border-analysis bg-analysis-bg px-2 py-0.5 text-xs font-semibold uppercase tracking-wider text-analysis after:absolute after:-inset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        Analys
      </button>
    </span>
  );
}
