# The "reverted since go-live" fixture (hemsida-rbfg.8)

The epic's design for this bead (hemsida-rbfg.8) asks for "a second frozen fixture of every file
the automated reviewer reverted on real pipeline PRs since go-live (PR #341 onward)". This
directory documents that derivation and its result: **as of this bead (2026-12-05), that set is
empty.**

## Derivation

`riksdag-review.yml` went live in shadow mode with hemsida-bss6.11 (PR #338, merged 2026-12-05).
The only `riksdag-incremental` data PR merged since then is
[PR #341](https://github.com/brutnaloften/hemsida/pull/341) ("Riksdag incremental run
2026-11-05..2026-12-05"). Its own `riksdag-review` run (`gh pr view 341 --json comments`) reviewed
exactly 2 changed promise files and reverted none:

```
Rounds (1):
- Round 1 (complete): 2 reviewed, 2 accepted, 0 flagged, 0 unjudged -> merge
  (no indefensible files and no PR-level findings)

Reverted: none.
```

No other merged PR between #341 and this bead's own PR is a `riksdag-incremental` data PR (checked
against `gh pr list --state all --json number,title,mergedAt`, limit 50, scanning for
`feat(data): Riksdag incremental run ...` titles); every other data-shaped PR in that window
(`#347`, the 2026-2030 government/roles/agreement data) is a hand-authored data change, never a
pipeline run subject to `riksdag-review` at all.

## Why this is a real result, not a gap

A pipeline run with nothing flagged is not a missing data point for this eval -- it IS the data
point: so far, going live with shadow-mode review has not produced a single file for re-grounding
to even attempt. This matters for reading this bead's numbers honestly: **every eligible-file
count in this eval's README comes from the PR #326 fixture alone**, a PR that predates go-live and
whose review would ESCALATE under the real policy (see `tools/data-review-eval/pr326/README.md`).
There is, as of this bead, no evidence yet from an actual post-go-live run of what re-grounding
would face in practice. The go-live decision bead (hemsida-rbfg.10) should treat this absence as a
reason for an extra real shadow run with retries enabled before flipping `DATA_REVIEW_RETRY=on`,
not as reassurance that nothing will ever need retrying.

This directory is kept (rather than deleted) so that the NEXT real revert, whenever it happens, has
an obvious place to land: re-run the derivation above against the then-current PR list, freeze the
new reverted file(s)' `base`/`head`/document text exactly as `tools/data-review-eval/pr326/` does,
and update this README.

## Feeding files into this fixture once it is non-empty

Code review round 1 (PR #354) on this bead flagged that there was no documented way to actually
USE this fixture once it holds files. Once populated, it needs the same shape `tools/
data-review-eval/pr326/` has -- `base/`, `head/`, `dokumentstatus/`, `riksdag-text/` and a
`labels.json` (see that fixture's own README for what each of those holds and how to build them
from a real PR) -- and then runs through the exact same tool, pointed at this directory instead:

```
node --experimental-strip-types tools/eval-regrounding.ts --judge <claude|fake> \
  --fixture tools/data-review-eval/regrounding/pr341-plus [other flags as usual]
```

`tools/eval-regrounding.ts` never hardcodes the PR #326 path -- `--fixture` is exactly this
directory's intended entry point, already wired into `buildScratchRepo`/`createEvalTextFetcher`
(shared with the PR #326 fixture, `tools/eval-data-review.ts`); nothing else in the tool needs to
change to pick this fixture up.
