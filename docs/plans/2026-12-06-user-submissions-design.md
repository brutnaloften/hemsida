# User submissions: visitors propose promises and evidence (hemsida-fngu)

Design for letting site visitors submit (a) a brand new promise or (b) new evidence for an
existing promise, with the AI handling intake, verification, PR creation, and merge end to end.
Supersedes the open questions on `hemsida-fngu`.

## Status / as built

The epic is fully implemented (`hemsida-fngu.3`–`.11`). The authoritative description of the
system as it was actually built — including everything below that changed during
implementation — is `docs/user-submissions.md`, not this design doc; read that doc first. Known
deviations from this design, settled by the cross-bead decisions `hemsida-fngu.1`/`hemsida-fngu.2`
(`bd show hemsida-fngu` has the full S-1..S-11 design notes):

- **Confirmation checkbox location (decision `hemsida-fngu.2` Q1).** Section 1 below describes the
  checkbox living in the bot's own reply comment. It instead lives on the **submitter's own issue
  body**, appended by `submission-intake.yml`: GitHub's comment-permission model means a
  non-collaborator cannot edit another user's (the bot's) comment, only their own. A genuine
  confirmation requires BOTH the body's checkbox transition AND a `github-actions[bot]`-authored
  comment proving the bot actually validated the submission first (`tools/lib/submission/confirm.ts`'s
  `isGenuineConfirmation`) — the body marker alone is forgeable by the submitter.
- **Re-review trigger scope (decision `hemsida-fngu.2` Q2).** "Anyone other than the bot" can
  trigger a re-review by commenting on the PR — not narrowed to the submitter/collaborators. This
  was the architect's tighter recommendation, explicitly declined by Andreas, who accepted the
  bounded budget-abuse tradeoff (`SUBMISSION_MAX_REVIEWS_PER_PR` plus the shared daily cost cap).
- **Evidence scope (decision `hemsida-fngu.1` Q1).** Narrower than "a document, article, or link":
  only Riksdag documents of kind dir/sou/ds/prop/bet (`PAIRABLE_KINDS`). Media/news as a weaker
  evidence tier is deliberately out of scope here, tracked separately as `hemsida-eejt`.
- **Cost-ledger bot-login matching.** The daily-cost ledger and rejection-memory checks read
  `gh issue list`/`gh pr list --json ...,comments` (GraphQL-backed), which reports the bot account
  as plain `github-actions`, not the REST spelling `github-actions[bot]` the rest of this doc's
  prose might suggest — `tools/lib/submission/ledger.ts`'s `isBotLogin` normalises both.
- **Secret isolation (epic design S-11, added after this doc's approval).** Every secret is
  granted at step level, never job level, across all three workflows — not explicitly called out
  in the sections below, which predate that hardening pass.

This design doc is otherwise left as originally approved (PR #360) for historical context; do not
treat it as the current source of truth for exact mechanics.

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
