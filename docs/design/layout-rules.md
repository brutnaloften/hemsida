# Layout rules

How rows, cards and boxes are laid out on the site. The owner picked this direction on 2026-12-31
(bead `hemsida-kw8y`, alternative A). Reference implementation: `src/components/DecisionRow.tsx`.

## Do not put everything inline

A row of facts, badges, figures and chips that wrap into each other reads as thrown together. Give
each kind of fact its own line or column.

1. One fact per line. At most two short facts joined by a dot ("13 augusti 2026 · Socialutskottet").
2. The title comes first, at one fixed left edge.
3. The outcome sits in one fixed-width column on the right (decision rows: 20rem from 768px). On
   narrower screens it stacks under the title.
4. Labels and figures go in an aligned grid, never in a sentence of counts.
5. One filled or boxed signal per row, besides party chips. Everything else is text.
6. Lists have dividers between items, not boxes around them. The exception is the start page, where
   every list is a set of cards, decisions included (owner, 2027-01-01).
7. 4-8px within a group, 16-24px between groups.
8. One link per destination. A whole row may be that one link.
9. One vote display everywhere: `VoteSummary` in `src/components/ui/vote-summary.tsx`.
10. A status badge sits in the same place on every row at every width: in the fixed right column
    from 640px, on its own line below it, never after a title or chips in a wrapping line
    (`PromiseRow.tsx`, `decision/PromiseList.astro`; owner, 2027-01-01). Where there is no room for
    a column, it always has its own line.
11. A box about one thing with several documents lists them as a label grid (label left, value
    right), one per line, as in the decision card of a promise's timeline.

Leave out what the reader does not need in a list: identifiers such as document numbers, and lines
that say something is missing ("no linked promise").

## Corners

One radius, 4px, on the site and on the share cards. The owner decided it on 2026-12-31
(bead `hemsida-2g4b`), replacing square corners.

- Rounded: boxes with a border or a fill, buttons, inputs, selects, popups, chips, tags, badges,
  bars (the outer corners; segments stay straight) and toggles.
- Straight: one-sided borders (quotes, rules, the header and footer), full-width bands, divided
  lists and their rows, table cells, and the small shapes that carry meaning (timeline markers,
  progress marks, legend swatches).
- Use the bare `rounded` class (in CSS, `@apply rounded`), no other `rounded-*` step or value.
  `src/styles/corner-radius.test.ts` checks this; it cannot tell that a new box is missing the
  class.

## Also

- No lines under headings, including a top border on the list that follows a heading.
- AI is marked only with the small `AiTag`, never with sentences about it.
- The `AiTag` goes where a model wrote something of substance: a verdict, an analysis, its
  reasoning or a note on the evidence. One tag on a row covers both its verdict and its note; a note
  in a row without a verdict tag gets its own. It does not go on a name (a decision's model-written headline), on a heading above a
  list ("Senaste besluten", "Löften som beslutet rör") or on a list or its count.
- Visible text is Swedish, in the present tense.

## The vote block

`VoteSummary` takes the totals (yes, no, abstain, absent), the parties on each side and their roles.
It draws an 8px bar, then one row per side that has votes: label, figure, party chips. Absent
members are in the bar and its spoken label, not in a row. The result ("Riksdagen säger ja") goes
above it and any note about the vote below.

## Verdict and outcome tags

There is one filled tag style for verdicts and outcomes: flat fill, 4px corners, 13px semibold,
26px high in lists and cards, 32px in the box at the top of a page (owner, 2027-01-01, bead
`hemsida-tql6`). A verdict is `VerdictBadge`. How a decision, motion, chamber vote or council item
ends is always `ResultBadge` in `src/components/ui/result-badge.tsx`, on a line of its own, with
the verdict palette: yes as `fulfilled`, no as `broken`, partly as `partially_fulfilled`, neutral
as `not_assessable`. It adds a check for yes, a cross for no, a half-filled square for partly, no
icon for a neutral outcome (bead `hemsida-tk9v`). The label carries the meaning and may wrap; the
icon is hidden from screen readers. The vote colours belong to vote displays only.

Card titles have one size and weight in every card list: `text-lg font-semibold leading-snug`.
