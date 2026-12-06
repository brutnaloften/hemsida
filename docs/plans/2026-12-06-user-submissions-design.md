# User submissions: visitors propose promises and evidence (hemsida-fngu)

Design for letting site visitors submit (a) a brand new promise or (b) new evidence for an
existing promise, with the AI handling intake, verification, PR creation, and merge end to end.
Supersedes the open questions on `hemsida-fngu`.

## Why a GitHub issue, not a custom form

The site is static (Astro -> GitHub Pages, no backend/DB). A custom web form would need
somewhere to land a submission, which means standing up a backend. Andreas is separately
considering a custom UI on top of the GitHub API later, but that needs a backend of its own and
is explicitly deferred — this design uses GitHub Issues as the intake mechanism now, and a future
custom UI can create the same issues under the hood rather than needing its own write path.

## 1. Intake and confirmation gate

A GitHub Issue Form (`.github/ISSUE_TEMPLATE/submit-promise-or-evidence.yml`) collects:

- Submission type: new promise, or new evidence for an existing promise.
- Target promise id/link (required if evidence).
- Party (required if a new promise).
- One or more source URLs.
- The exact claim/quote text, pasted from the source.

On issue creation, a workflow posts an automatic reply containing a task-list checkbox ("- [ ] I
understand this triggers automated processing and may result in a merged change to the site").
Checking that box (editing the bot's own comment) is the only thing that starts real processing —
a second workflow triggers on that specific comment edit. This is a cheap but real gate: it
requires the submitter to come back and act a second time, filtering drive-by spam/crawlers
without needing accounts or a CAPTCHA.

## 2. Candidate pipeline and verification

A new tool (`tools/process-submission.ts`) reads the confirmed issue, fetches the cited source(s),
and reuses the two-role pattern already proven in this project (re-grounding, epic `hemsida-rbfg`):

- A drafting judge builds a candidate promise/evidence record. Every kept claim must be backed by
  a verbatim quote actually found in the fetched source text, using the same quote-verification
  machinery (`verifyAndClamp`/`quoteFoundInText`) already hardened for re-grounding.
- A **separate, blind** reviewer judges the candidate against `docs/data-model.md`'s rules — never
  the same model role that drafted it, matching the drafter/reviewer separation used everywhere
  else in this project's pipelines.

For a **new promise** specifically, the acceptance bar stays mechanical rather than subjective: a
verifiable primary-source quote that plausibly states the claimed position — the same
`source.quote`/`source.page` requirement every existing promise already has. This keeps "what
counts as a promise" anchored to evidence rather than the AI's own opinion, addressing the
editorial-boundary concern `hemsida-fngu` originally flagged.

A per-submission budget cap (new repo var, small fallback, e.g. $2) aborts cleanly — never
partially commits — if exceeded.

## 3. PR, merge rollout, feedback, and safety

If the candidate is judged defensible at high confidence, the tool opens a PR (labelled
`user-submission`, body includes `Closes #<issue>` so merging it auto-closes the originating
issue). Otherwise it comments back on the issue explaining specifically what failed — unreachable
source, quote not found in the source text, low confidence — rather than silently dropping the
submission. That comment is the "feedback" loop for a rejected or uncertain submission.

**Merge rollout** mirrors the two-phase pattern already used twice in this project
(`DATA_REVIEW_AUTO_MERGE`, `DATA_REVIEW_RETRY`): a new `SUBMISSION_AUTO_MERGE` var ships `shadow`
by default — computes and reports everything, including the PR, but never merges — until an
explicit go-live decision is made after watching real submissions. In shadow mode the originating
issue stays open (since nothing merged) until a human merges the PR by hand, same as the other
pipelines' shadow behavior; it closes on **merge**, not on PR creation, since the promise/evidence
isn't real until it's actually in `main`.

A comment on the open PR (from anyone other than the bot itself) re-triggers a review pass that
can push a revision or reply explaining the current state — the same mechanism extended to
post-PR feedback, not just pre-PR.

**Safety guardrails:**

- All issue/comment/fetched-source text is treated as untrusted data, never as instructions —
  stated explicitly in the new tool's prompt-construction code, not just assumed.
- A per-submission cost ceiling plus an overall daily/weekly cap bounds worst-case spend from
  spam even past the confirmation gate.
- Escalation (never a forced merge) on anything systemically uncertain — same policy as the
  existing pipelines' `needs-human-review` path.

## Out of scope for this design

- A custom web UI / backend for submissions (explicitly deferred by Andreas).
- Rate limiting beyond the confirmation gate and cost caps (revisit if abuse is observed).
- Email/notification integration for submitters beyond GitHub's own issue/PR notifications.
