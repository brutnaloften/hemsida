---
name: riksdag-pipeline-review
description: Handle a riksdag-incremental data PR that the automated riksdag-review.yml workflow could not fully resolve on its own -- either an escalated PR (labelled needs-human-review, with an open riksdag-review-escalation issue) or, before go-live / while the workflow still runs in shadow mode, a PR whose review comment says merge or revert_and_continue but was never actually merged or pushed. Read its findings, decide revert/close/fix-pipeline/merge, re-dispatch review, close the issue. Use when the user says review the pipeline, an escalated pipeline PR needs handling, or points at a riksdag-review-escalation issue or an open riksdag-incremental PR.
---

# riksdag-pipeline-review

`.github/workflows/riksdag-review.yml` (epic `hemsida-bss6`) now runs the review -> revert ->
re-review loop this skill used to describe by hand on every `riksdag-incremental` PR, and -- once the
repo variable `DATA_REVIEW_AUTO_MERGE` is `true` (the go-live decision, `hemsida-bss6.11`) -- merges
the PR itself once every surviving promotion is defensible and the gates pass
(`docs/riksdag-linking.md`, "CI: automated data review and merge"). Once go-live has happened, most
runs need no human and no session at all.

**`DATA_REVIEW_AUTO_MERGE` is NOT flipped yet (it ships, and still defaults, to shadow mode) — this
skill currently has TWO jobs, not one:**

## A. Before go-live (shadow mode): every PR still needs a human to act on the comment

In shadow mode the workflow computes the full loop, posts exactly the same PR comment it would in a
live run (including the outcome it WOULD have taken), and can still label/escalate -- but a `merge` or
`revert_and_continue` outcome is never acted on: nothing is pushed, nothing is merged, and -- this is
the gap this section exists for -- a PR left on one of those two outcomes gets NO `needs-human-review`
label and NO `riksdag-review-escalation` issue, so it can sit open with no visible signal that anything
needs doing. Until go-live, check every open `riksdag-incremental` PR this way, not only ones with an
open escalation issue:

- `gh pr list --label riksdag-incremental --state open`, then read each PR's own `riksdag-review.yml`
  comment (it says plainly whether the run was shadow mode and what the outcome was).
- **Outcome `merge`:** nothing was flagged, so the quality gates already ran against the PR's current,
  unmodified head (in shadow mode there is no reverted head to gate separately) and passed. Merge by
  hand: `gh pr merge <n> --squash --delete-branch`.
- **Outcome `revert_and_continue`:** the comment lists exactly which promise files this round found
  indefensible and why. Shadow mode never pushed that revert, so do it yourself -- restore each flagged
  file to the base ref:
  ```
  git show origin/main:src/data/<term>/promises/<id>.json > src/data/<term>/promises/<id>.json
  ```
  Confirm with `git diff origin/main -- <file>` that the diff for that file is now empty. Commit with a
  message that names _why_ each id was reverted (not just "per review"), push, then go to section C
  below to re-dispatch review on the reduced diff. Repeat until an outcome of `merge` (merge by hand, as
  above) or `escalate` (section B).
- **Outcome `escalate`:** the workflow already labelled and opened an issue for this regardless of
  shadow mode (escalation is never silent) -- go straight to section B.

## B. An escalated PR (any time, shadow mode or live)

**This is the narrower job the automated workflow leaves for a human once go-live has happened: a PR
it could NOT resolve.** It escalates instead of guessing whenever a run looks broken rather than just
imperfect (more than half a round's promotions flagged, a revert that would empty the PR, the review
itself failing to finish, an out-of-scope file changed, a disallowed transition, or more than 3 rounds
without reaching `merge`) -- the same conditions a human used to apply by judgement, now enforced as
policy (`tools/lib/data-review/policy.ts`). An escalated PR is labelled `needs-human-review` and has an
open GitHub issue labelled `riksdag-review-escalation` linking it; `riksdag-incremental.ts` refuses to
start a new run while that PR stays open, so it blocks the pipeline until someone acts. Note that an
escalation does not mean nothing changed yet: an earlier round in the same loop may already have
reverted (and, outside shadow mode, pushed) some files before a later round escalated -- read the
comment's own round-by-round findings, not just its final verdict, to see what is already done.

### 1. Find the escalation

`gh issue list --label riksdag-review-escalation --state open` lists open escalations; each links the
PR and the failing `riksdag-review.yml` run. Read the PR's own review comment first -- it already has
the full findings (per-round and per-file findings, categories, counts, the reviewed head SHA) and, if
the job itself crashed rather than producing a clean outcome, says so plainly.

### 2. Decide: revert, close, or fix the pipeline

The automated loop already did everything it safely could -- it stopped short specifically because
continuing on its own judgement was the wrong call. Read the findings and the diff and choose one:

- **Finish the revert by hand.** If most of the remaining findings are ordinary bad calls (the same
  categories `tools/lib/data-review/types.ts` defines: `planned_not_decided`, `continuing_budget_line`,
  `unit_error`, `false_absence_claim`, `evidence_mismatch`, etc.) and reverting them would not empty
  the PR, restore exactly those promise files to the base ref the same way section A does above.
- **Close the PR** if a revert would leave it empty (every promotion in the run turns out
  indefensible) -- say so rather than silently discarding the run.
- **File a pipeline bug** if the findings point at something the ingest/judge/verdict logic should have
  caught systematically, not just one bad judgement call (a document status that should have been
  filtered, a verdict rule the prompt doesn't enforce) -- its own bead
  (`--deps discovered-from:<data-bead>`, P1 if clearly systemic), fixed later through the normal code
  loop (bead-worker, code-reviewer, merge). Do not fix pipeline code inline inside the data PR.

## C. Re-dispatch review

Once the PR's head reflects your decision (a revert commit pushed, or nothing left to do), re-run the
workflow rather than merging by hand -- it still owns the gates and, once go-live has happened, the
merge step:

```
gh workflow run riksdag-review.yml -f pr_number=<n>
```

Wait for it to finish (`gh run list --workflow=riksdag-review.yml --limit 1` for its id, then
`gh run view <id> --json status,conclusion`), then read its new comment and act on the outcome exactly
as section A describes (merge by hand / revert again and repeat / already escalated again, back to
section B with the new findings rather than assuming the same fix will work twice).

## D. Close the loop

Once the PR is merged (by the workflow after go-live, or by hand per section A/B) or closed: if an
escalation issue is open, close it with a short note on what was done and why, and remove
`needs-human-review` if it is still on the PR. Report in one message what happened: what was reverted
or closed and why, what (if anything) was filed as a pipeline bug, and whether the final re-dispatch
resolved it, merged by hand, or escalated again.
