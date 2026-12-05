---
name: riksdag-pipeline-review
description: Handle an ESCALATED riksdag-incremental data PR -- one the automated riksdag-review.yml workflow could not resolve on its own (labelled needs-human-review, with an open riksdag-review-escalation issue). Read its findings, decide revert/close/fix-pipeline, re-dispatch review, close the issue. Use when the user says review the pipeline, an escalated pipeline PR needs handling, or points at a riksdag-review-escalation issue.
---

# riksdag-pipeline-review

Getting a `riksdag-incremental` PR (`docs/riksdag-linking.md`, "CI: the incremental pipeline") from
opened to merged is now automated: `.github/workflows/riksdag-review.yml` (epic `hemsida-bss6`) runs
the same review -> revert -> re-review loop this skill used to describe by hand, and merges the PR
itself once every surviving promotion is defensible and the gates pass (`docs/riksdag-linking.md`,
"CI: automated data review and merge"). Most runs need no human and no session at all.

**This skill's job now is narrower: handle a PR the automated workflow could NOT resolve.** That
workflow escalates instead of guessing whenever a run looks broken rather than just imperfect (more
than half a round's promotions flagged, a revert that would empty the PR, the review itself failing to
finish, an out-of-scope file changed, or a disallowed transition) -- the same conditions a human used
to apply by judgement, now enforced as policy (`tools/lib/data-review/policy.ts`). An escalated PR is
labelled `needs-human-review` and has an open GitHub issue labelled `riksdag-review-escalation` linking
it; `riksdag-incremental.ts` refuses to start a new run while that PR stays open, so it blocks the
pipeline until someone acts.

## 1. Find the escalation

`gh issue list --label riksdag-review-escalation --state open` lists open escalations; each links the
PR and the failing `riksdag-review.yml` run. Read the PR's own review comment first -- it already has
the full findings (per-file findings, categories, counts, the reviewed head SHA) and, if the job itself
crashed rather than producing a clean outcome, says so plainly.

## 2. Decide: revert, close, or fix the pipeline

The automated loop already did everything it safely could -- it stopped short specifically because
continuing on its own judgement was the wrong call. Read the findings and the diff and choose one:

- **Finish the revert by hand.** If most of the findings are ordinary bad calls (the same categories
  `tools/lib/data-review/types.ts` defines: `planned_not_decided`, `continuing_budget_line`,
  `unit_error`, `false_absence_claim`, `evidence_mismatch`, etc.) and reverting them would not empty
  the PR, restore exactly those promise files to the base ref, same as the automated loop would have:
  ```
  git show origin/main:src/data/<term>/promises/<id>.json > src/data/<term>/promises/<id>.json
  ```
  Confirm with `git diff origin/main -- <file>` that the diff for that file is now empty. Commit with a
  message that names _why_ each id was reverted (not just "per review"), push.
- **Close the PR** if a revert would leave it empty (every promotion in the run turns out
  indefensible) -- say so rather than silently discarding the run.
- **File a pipeline bug** if the findings point at something the ingest/judge/verdict logic should have
  caught systematically, not just one bad judgement call (a document status that should have been
  filtered, a verdict rule the prompt doesn't enforce) -- its own bead
  (`--deps discovered-from:<data-bead>`, P1 if clearly systemic), fixed later through the normal code
  loop (bead-worker, code-reviewer, merge). Do not fix pipeline code inline inside the data PR.

## 3. Re-dispatch review

Once the PR's head reflects your decision (a revert commit pushed, or nothing left to do),
re-run the automated workflow rather than merging by hand -- it still owns the merge step and the
quality gates on the final head:

```
gh workflow run riksdag-review.yml -f pr_number=<n>
```

Wait for it to finish (`gh run list --workflow=riksdag-review.yml --limit 1` for its id, then
`gh run view <id> --json status,conclusion`). It merges on a clean outcome (only once
`DATA_REVIEW_AUTO_MERGE` is `true`; otherwise it still only reports shadow-mode findings and this skill
merges by hand per the normal review conventions), or escalates again -- in which case go back to step
2 with the new findings rather than assuming the same fix will work twice.

## 4. Close the loop

Once the PR is merged (or closed): close the `riksdag-review-escalation` issue with a short note on
what was done and why, and remove `needs-human-review` if it is still open. Report in one message what
happened: what was reverted or closed and why, what (if anything) was filed as a pipeline bug, and
whether the re-dispatch resolved it or escalated again.
