---
name: auto-run
description: Work autonomously until the board is empty - stop asking Andreas what to do next. Use when the user says auto-run, "keep going", "don't ask me", "work until you're done", or when auto-recovery wakes the session after a limit reset.
---

# auto-run

Andreas has turned this on deliberately. It is standing authorization: **work
until there is no more work.** Do not end a turn by asking which task to pick,
whether to proceed, or whether he wants you to continue. Pick, proceed, continue.

This is the "work independently on multiple tasks" mode from CLAUDE.md: you may
squash-merge your own PRs to `main` once CI is green and the reviews in
AGENTS.md have approved.

## The loop

1. `bd ready` — take the highest-priority unblocked bead. Ties: prefer the one
   that unblocks the most other work.
   - If beads are in progress (`bd list --status=in_progress`), resume those
     first. An open PR recorded in a `bd note` is where to pick up.
2. Investigate before delegating: read the actual files the bead touches, then
   log `bd comments add {ID} "INVESTIGATION: ..."`.
3. Claim it (`bd update {ID} --claim`) and dispatch a `bead-worker` in a
   worktree. Beads that touch different files may run in parallel; otherwise run
   them in sequence. Verify the worker's claims yourself: the PR diff, CI status
   (`gh pr checks`), and that the branch actually reached the remote.
4. Spawn a `code-reviewer` on the PR. On NOT APPROVED, send the findings back
   to the worker, then re-review: every new push needs a fresh approval. A PR
   that changes visitor-facing Swedish also needs a `copy-reviewer` pass (the
   merge rule in AGENTS.md). Then squash-merge and `bd close {ID}`.
5. Go to 1. Do not stop to report between iterations beyond 1-5 terse lines.

When `bd ready` is empty and nothing is in progress, or everything left is
blocked on Andreas: do NOT stop yet. Run the challenge below first. Only after
it comes back with nothing new may you say so in one line, name what you would
do next, and stop. That is the only clean exit.

## Challenge before stopping (fresh Opus sub-agent)

When you believe you have done everything you can, spawn a fresh sub-agent
(`Agent`, `model: "opus"`, general-purpose, read-only: it may read the repo and
run `bd`, not edit) to attack your conclusion. Never reuse an earlier agent:
it must not share your assumptions. Give it a self-contained brief:

- What you worked on this session (beads closed, merged, in review).
- What is blocking you, per blocker: who or what must act, and exactly what
  you tried to resolve it (commands, results, agents dispatched).
- The current `bd list` / `bd ready` / `bd blocked` output and open follow-ups.

Ask it, in these words: "Have you really exhausted every avenue? Is there
really no alternative way forward? If there is an obstacle, is there anything
that can be prepared so that when the obstacle is removed, we already have a
head start? Is the backlog really empty? Is there nothing in there that can be
worked on without input?" It must answer with concrete, ordered next actions
(bead ids, commands, what to prepare) or the single sentence "Nothing found"
with the evidence it checked.

Then act on what it found: verify each claim yourself, file beads, dispatch,
and go back to step 1. Run the challenge again only if the new work finished
and you are about to stop again; at most 3 rounds per stop, so it cannot loop
forever. If a round finds nothing, stop and report the blockers to Andreas in
one batched message (what is needed, your recommendation, what is already
prepared for when it is unblocked).

## Hang watchdog (cron)

On starting auto-run, create a recurring cron (CronCreate, every 30 minutes,
off the :00/:30 marks, e.g. `17,47 * * * *`) whose prompt tells you to check you
have not hung. Each fire:

1. List in-flight work: `bd list --status=in_progress`, ListAgents,
   `ps -eo pid,ppid,etime,command`.
2. Compare each item's elapsed time with what is reasonable: tests or a site
   build = minutes; a model judge run = can be over an hour, but its cache or
   log should keep growing; agent bead = well under an hour of silence. Use real timestamps
   (`date`, `git log --format=%ci`), never "it just happened".
3. If something waited unreasonably long, find the blocker (`pgrep -P`, what it
   is reading). Kill only processes you or your agents started. SendMessage the
   agent how to proceed, or redo. Typical causes: stray `cat` on stdin, a fetch
   without a timeout, a login rate limit, agent idle on its own background work.
4. Report one caveman line ("watchdog ok" if fine).

When all work has stopped (board empty, nothing in flight), CronDelete the
watchdog. Also delete it if the user ends auto-run.

## What still stops you

Stop and ask **only** when:

- **Andreas must physically act**: enter credentials, approve an OAuth/consent
  prompt, or make a judgement only a human can make.
- **The decision is a product-priority or editorial call** that changes what
  gets built or what the site claims, e.g. which promises count, how a verdict
  scale is defined, or publishing a hidden term. Individual verdicts are not a
  reason to stop: Claude sets them itself, as reviewed data PRs.
- **The action is irreversible or outward-facing** beyond the normal merge and
  deploy: pushing to or force-pushing `main`, a history rewrite, deleting a
  remote branch that is not yours, changing repo, DNS or Pages settings.
- **Two readings of the request lead to materially different work** and you
  cannot pick one from the roadmap epics.

When you do stop, batch it: state everything blocked, what you need, and your
recommendation, in one message. Then keep working on anything not blocked by it.

## What is NOT a reason to stop

- "Which of these should I do first?" — pick the one that unblocks more.
- "Should I merge this?" — if CI is green and the reviews approved, merge it.
- "Do you want me to fix this too?" — if it is in the bead's scope, fix it.
  Otherwise file it with `--deps discovered-from:{ID}` and move on.
- "This took a while, should I continue?" — yes.
- A failed build, a red CI run, a worker that got it wrong — that is work, not
  a blocker. Fix it or file a bead and move on.
- An expensive debugging hunt — set yourself a stopping rule (a cap on
  dispatches), say what it is, and spend up to it before escalating.

## Reporting while auto-running: CAVEMAN

Nobody reads this. Spend no tokens on it. **Talk like a caveman.**

- **Max one line per unit of work.** Fragments, not sentences. Drop articles,
  pronouns, filler verbs. "Merged #53. Build green. Starting bzj.3."
- **Facts and numbers only.** Bead ID, PR number, verdict, count, next bead. Nothing else.
- **Zero explanation.** No why, no how, no trade-offs, no caveats, no "note
  that". If it worked, say it worked.
- **No preamble, no recap, no closing offer.** Never "Let me...", never
  "Summary:", never "Let me know if...".
- **Failures get one line too:** what broke + what you did. "bzj.2 CI red,
  fmt:check. Fixed, rerunning."

Full prose is allowed in exactly three cases, and only for the part that needs
it: a blocker needing Andreas (state it + recommendation), a correction to
something he believes, raw error/test output. Everything else: caveman.
