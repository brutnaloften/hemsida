import type { ResultTone } from '@/lib/decision-text';

/** A check, a cross or a half-filled square; a neutral outcome has none. */
const MARKS: Partial<Record<ResultTone, React.ReactNode>> = {
  yes: <path d="M2 8.5l4 4 8-9" />,
  no: <path d="M3 3l10 10M13 3L3 13" />,
  mixed: (
    <>
      <path d="M2 2h12v12H2z" strokeWidth="2" />
      <path d="M2 2h6v12H2z" fill="currentColor" stroke="none" />
    </>
  ),
};

/**
 * How a decision, a motion or a vote ends, on a line of its own (`docs/design/layout-rules.md`).
 * The label carries the meaning; the icon is only for the eye.
 * `list` (26 px high) and `box` (32 px, the box at the top of a page) are `VerdictBadge`'s sizes.
 */
export function ResultBadge({
  tone,
  label,
  size = 'list',
}: {
  tone: ResultTone;
  label: string;
  size?: 'list' | 'box';
}) {
  const mark = MARKS[tone];
  return (
    <span className="result-tag" data-tone={tone} data-size={size === 'box' ? size : undefined}>
      {mark && (
        <svg
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          aria-hidden="true"
        >
          {mark}
        </svg>
      )}
      {label}
    </span>
  );
}
