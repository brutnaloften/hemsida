# "Nyligen ändrat" section and changelog page

## Goal

Show visitors which promises changed assessment lately, on the start page, with a full list on a separate page.

## Decisions

- A change is the latest transition of a promise: `verdict.value` differs from the last `verdict.history` entry. Date is `verdict.date`. Evidence-only changes are out of scope (the evidence date is the document date, so ordering would mislead).
- Pure logic in `src/lib/recent-changes.ts` (`buildRecentChanges`, `groupByDate`), tested. Build-time only, no new data files, no client JS.
- Start page: the 6 newest changes after the party cards, hidden when a term has none, linking to `/<term>/senaste`.
- `/<term>/senaste`: every change grouped by date, newest first. Reuses `RecentChangeRow`.
- Out of scope: RSS, filters.
