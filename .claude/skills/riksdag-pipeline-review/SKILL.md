---
name: riksdag-pipeline-review
description: Take one riksdag-incremental run from a GitHub Actions dispatch to a merged (or rejected) PR -- dispatch code-reviewer, revert indefensible promotions per AGENTS.md, re-review, merge -- stopping to ask only when a run's badness looks systemic rather than a few bad calls. Use when the user says review the pipeline, run the pipeline, or an open riksdag-incremental PR needs handling.
---

# riksdag-pipeline-review

Take one `riksdag-incremental` run from dispatch to a merged (or rejected) PR, automatically -- except for the one judgment call that genuinely needs a human: whether a run's quality looks broken, not just imperfect.

## 1. Trigger or find the run

- To start a new run: `gh workflow run riksdag-incremental.yml -f term=<term>` (default term: `2026-2030`), then `gh run list --workflow=riksdag-incremental.yml --limit 1 --json databaseId,url` for its id.
- To pick up an existing run instead: `gh run view <id> --json status,conclusion`.
- Wait for completion. Long GitHub Actions waits are flaky in this project -- `Monitor` and plain background `Bash` waits have both silently failed to notify before, leaving a run sitting completed for a while unnoticed. Pair any wait with a `ScheduleWakeup` fallback around 900s, and when it fires, check `gh run view <id> --json status,conclusion` directly rather than trusting the wait alone.
- `conclusion: success` with no new PR (`gh pr list --label riksdag-incremental`) means a clean no-op (nothing new to judge) or a `budget_exceeded`/`incomplete` run with nothing to partially commit -- nothing to review, stop here.
- `conclusion: failure` is a pipeline bug, not a review case: fetch its logs (`gh api repos/<owner>/<repo>/actions/jobs/<job_id>/logs` -- `gh run view --log` has been unreliable here), diagnose, file a bead, fix it through the normal code loop (bead-worker + code-reviewer), then come back to step 1.

## 2. Review

Dispatch `code-reviewer` on the opened PR, but tell it explicitly this is a DATA PR, not a code PR: check every changed promise's verdict and evidence against the documents it cites and `docs/data-model.md`'s verdict rules (per AGENTS.md, "Data changes" and "Verdicts and evidence are model-set") -- not code style. Ask it to also sanity-check any non-promise files in the diff (`freshness.json`, `reasoning-pending.json`).

## 3. On NOT APPROVED: revert, don't polish

Per AGENTS.md: "revert a promotion to `unassessed` rather than polish one that cannot be defended." For every promise id the review flags as indefensible, restore it to its pre-run content:

```
git show origin/main:src/data/<term>/promises/<id>.json > src/data/<term>/promises/<id>.json
```

Confirm with `git diff origin/main -- <file>` that the diff for that file is now empty. Commit with a message that names _why_ each id was reverted (not just "per review"), push, comment on the PR summarizing the change, then go back to step 2 for a re-review of the reduced diff. Repeat until APPROVED or a round changes nothing.

If the review also surfaces a genuine pipeline bug behind the bad calls -- not just one bad judgment call, but something the ingest/judge/verdict logic should have caught systematically (a document status that should have been filtered, a verdict rule the prompt doesn't enforce) -- file it as its own bead (`--deps discovered-from:<data-bead>`, P1 if clearly systemic) and fix it later through the normal code loop (bead-worker, code-reviewer, merge). Do not fix pipeline code inline inside the data PR.

## 4. Escalate instead of auto-reverting when the run looks broken, not just imperfect

Stop and tell Andreas, rather than reverting and moving on, when:

- **More than roughly half the run's promotions get flagged in one round.** A few bad calls are normal variance; a majority means the pipeline itself (prompt, ingest, or verdict rules) is the real problem for this whole run, not the individual promises -- keep reviewing/reverting past that point and the signal gets lost in the noise.
- **The same root-cause category recurs across separate runs.** Check prior `riksdag-incremental` PRs' review comments before assuming a fresh bug -- a repeat means an earlier fix didn't actually land, or a new regression appeared.
- **A revert would leave the PR empty** (every promotion in the run turns out indefensible) -- close the PR instead of merging nothing, and say so rather than silently discarding the run.

Otherwise, keep going on your own: revert what's indefensible, re-review, merge once clean, same as any other auto-run PR.

## 5. Merge

Once APPROVED: `gh pr merge <n> --squash --delete-branch`, `bd close <bead>`. Report in one message what merged: how many promotions survived review, what was reverted and why, and what pipeline bugs (if any) were filed as follow-up beads.
