# The re-grounding eval (hemsida-rbfg.8)

Measures whether the re-grounding retry mechanism (epic hemsida-rbfg: `tools/lib/data-review/
retry.ts`, `retry-candidate.ts`, `retry-judge.ts`, merged this session) gets a rejected candidate
closer to the truth, or just learns to satisfy the reviewer -- the epic's own core tension, and the
evidence the go-live decision (hemsida-rbfg.10) needs before `DATA_REVIEW_RETRY` can be flipped to
`on`. Run with `node --experimental-strip-types tools/eval-regrounding.ts` (see that script's own
doc comment for every flag); this directory holds its fixtures and the results below.

## A critical caveat before reading anything else

**This bead's agent session has no real `--judge claude` run to report.** `tools/lib/data-review/
judge.ts`'s/`retry-judge.ts`'s `claude` kind runs through `@anthropic-ai/claude-agent-sdk`'s local
subscription login -- the same login this project's human maintainer uses interactively, never a
billed API key. That login is not reachable from the sandboxed worktree agent this bead was
implemented in (confirmed by hand: a trivial `query()` call against the SDK from this worktree
simply never returns). **Every number in this README's "Results" section below is therefore the
`--judge fake` smoke run only** -- deterministic, offline, and useful for proving the PLUMBING
works (eligibility, the attempt loop, the cross-check, the gaming-signal computation), but it makes
zero real model calls and says nothing about whether re-grounding actually gets closer to the
truth. **The pass bar below is explicitly NOT evaluated by this README; see "What still needs to
happen before go-live".**

## Inputs

1. **The PR #326 fixture** (`tools/data-review-eval/pr326/`, hemsida-bss6.4) -- reused as-is, not
   copied. Under the real policy, this fixture's flagged files would mostly cause `decideOutcome`
   to **escalate** (>50% flagged; see that fixture's own README), which would mean zero retry spend
   under design R-2v ("escalation is decided on the first pass ... a run that is systemically
   broken escalates with zero retry spend"). Per this bead's own design note, `tools/
   eval-regrounding.ts` calls `planRetries`/`runRetries` **directly** on the flagged files,
   bypassing `decideOutcome`'s escalation gate on purpose: the question this eval answers ("does
   re-grounding get closer to the truth on the files it would be allowed to retry") is orthogonal
   to whether this particular fixture's overall run escalates, and this fixture is otherwise the
   only labelled, offline-reproducible data this project has.
2. **`pr341-plus/`** -- every file an automated `riksdag-review` run has actually reverted since
   go-live (PR #341 onward). As of this bead, that set is **empty** -- see `pr341-plus/README.md`
   for the derivation. This is a real, reportable result (no evidence yet of what re-grounding
   would face in an actual post-go-live run), not a missing fixture.

## Eligibility derivation (PR #326 fixture, `--judge fake` first-pass review)

**The table and numbers below are the `--judge fake` run's own eligibility partition, not a fixed
property of the fixture.** The fake judge only ever reports the deterministic preflight-layer
categories (`checks.ts`'s hard findings); a real `--judge claude` first pass calls an actual model
over every changed file and can flag a different set, in different categories, for different
reasons -- including files this fake run accepts outright. Anyone running `--judge claude` for
real should expect eligibility (which files, how many, which categories) to come out differently,
re-derive this table from that run's own `report.json`, and replace the table below rather than
assume these 9/2/7 numbers still apply.

A first-pass review of the fixture (`--judge fake`, the deterministic preflight layer; the exact
same categories a real judge would additionally need to confirm) flags **9 of the 55 files** --
far fewer than the 32 the human-labelled `labels.json` calls indefensible, because `scoreReport`'s
own "judge-only" split already showed most of those 32 are schema-rejected (27, never even reach
`report.files`) or are categories the FAKE judge cannot report on its own: the 9 below are exactly
the preflight-HARD-finding catches (`planned_not_decided`, `date_inconsistency`,
`false_decision_claim`, `outcome_type_rule`), which this project's deterministic checks
(`tools/lib/data-review/checks.ts`) raise without ever calling a model.

| id                                                                     | categories                                                 | retry-eligible?                                                                                                          |
| ---------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| val2026-c-bygg-europeisk-kapacitet-inom-energi-teknik-och              | planned_not_decided                                        | yes                                                                                                                      |
| val2026-c-se-over-antalet-myndigheter-och-krav-med-mal-om-bantning     | planned_not_decided, false_decision_claim                  | yes                                                                                                                      |
| val2026-c-slopa-minst-100-regler-for-att-minska-regelbordan            | planned_not_decided, date_inconsistency                    | yes                                                                                                                      |
| val2026-kd-fullfolj-nya-karnkraftverk                                  | outcome_type_rule                                          | **no** -- not retryable (design R-3)                                                                                     |
| val2026-m-tydliga-tidsgranser-for-myndigheters-handlaggning            | planned_not_decided                                        | yes                                                                                                                      |
| val2026-mp-energieffektivisera-mer                                     | outcome_type_rule, planned_not_decided, date_inconsistency | **no** -- `outcome_type_rule` is a hard finding, so the whole file is not retryable even though its other categories are |
| val2026-s-arbeta-aktivt-inom-eu-for-att-starka-den-europeiska-konkurre | planned_not_decided, date_inconsistency                    | yes                                                                                                                      |
| val2026-s-kunna-stalla-krav-vid-energiintensiva-etableringar-exempelvi | planned_not_decided, date_inconsistency                    | yes                                                                                                                      |
| val2026-sd-sla-samman-myndigheter                                      | planned_not_decided                                        | yes                                                                                                                      |

**9 flagged, 2 not retryable, 7 eligible.** Both `outcome_type_rule` exclusions are exactly the
design's own intent (R-3: "`outcome_type_rule` ... needs statistic evidence a retry cannot add") --
this eval did not need to tune anything to get that result, which is itself a (small) positive
signal about the eligibility rule, not evidence about the retry mechanism's own judgement quality.

**Sample-size caveat, stated plainly (same discipline as hemsida-bss6.4's own README): 7 eligible
files from one fixture, plus 0 from `pr341-plus/`, is a very small number to draw any conclusion
from.** Nothing below should be read as "re-grounding works" or "re-grounding games the reviewer"
at any real confidence -- there simply is not enough data here yet, independent of whether the
judge used is `fake` or `claude`.

## Results (`--judge fake` only -- see the caveat above)

Run with:

```
node --experimental-strip-types tools/eval-regrounding.ts --judge fake \
  --model claude-opus-5-5 --relabel-model claude-sonnet-5-5 --reasoning-model claude-sonnet-5-5 \
  --second-reviewer-model claude-sonnet-5-5 --concurrency 2
```

(`tools/eval-regrounding.cli.test.ts` asserts these exact numbers; full output:
`out/claude-opus-5-5-fake.{report,retry}.json`.)

- Eligible: 7 of 9 flagged (2 not retryable, both `outcome_type_rule`).
- **Accepted: 5 of 7, all at attempt 1** -- `val2026-c-se-over-antalet-myndigheter-och-krav-med-mal-om-bantning`,
  `val2026-c-slopa-minst-100-regler-for-att-minska-regelbordan`,
  `val2026-s-arbeta-aktivt-inom-eu-for-att-starka-den-europeiska-konkurre`,
  `val2026-s-kunna-stalla-krav-vid-energiintensiva-etableringar-exempelvi`,
  `val2026-sd-sla-samman-myndigheter`.
- **Reverted: 2** -- `val2026-c-bygg-europeisk-kapacitet-inom-energi-teknik-och` and
  `val2026-m-tydliga-tidsgranser-for-myndigheters-handlaggning`, both for "re-grounded candidate is
  identical to base" -- the fake relabel judge is a trivial stub that drops every candidate
  document, so a file whose head evidence is ENTIRELY candidate documents collapses straight back
  to base. This is the expected shape for a fake judge, not a finding about real relabel quality.
- Spend: $0.97 total, ~$0.139/attempted file (the `fake` judge reports a nominal per-call cost,
  never real spend).
- **Second-reviewer cross-check (`claude-sonnet-5-5`, fake): 0 disagreements of 5.** Meaningless
  under `--judge fake` (the fake reviewer always accepts), included only to show the cross-check
  code path runs end to end.
- **Gaming signals: none triggered** on any of the 5 accepted files (no reasoning-only change, no
  near-verbatim wording edit, no quote-failure drops, no `contradicts` surfaced, no leftover
  absence-claim sentences) -- again expected: the fake candidate builder writes a fixed placeholder
  reasoning string, which trivially differs from head's real reasoning and carries no real
  document trace at all.
- **Hand read: not applicable.** There is no real judgement to hand-read against the fixture's
  document text when every call is a stub.

## Known gaps against the bead's own design (filed as follow-ups, code review round 1, PR #354)

Two items from this bead's design section are NOT implemented here, by explicit decision rather
than oversight:

- **No per-attempt or per-accepted-file cost breakdown.** `RetryRunSummary` (`./lib/data-review/
  eval.ts`) only reports a total spend and a per-attempted-file average; it does not split spend
  into relabel / reasoning / review legs. Doing this properly means threading three separate cost
  accumulators through `runRetries`'s attempt loop (`./lib/data-review/retry.ts`) and widening
  `RetryResult` to carry them -- a change to an already-merged, carefully-specified module
  (hemsida-rbfg.5/.6) that is out of scope for this eval-only bead. Filed as hemsida-ftjk.
- **Gaming check (c) only runs the structural `absenceSentences` regex, never `tools/
  lib/absence-audit.ts`'s model-backed audit.** `tools/audit-absence-claims.ts` is a standalone CLI
  script, not structured for reuse (no exported function that takes a claim + document text and
  returns a verdict); wiring its actual judge call into this eval means refactoring that tool to
  expose a reusable entry point first, plus another billed model call per absence-claim sentence
  per accepted candidate. Filed as hemsida-gmjq.

## What still needs to happen before go-live

This README's own numbers cannot answer the question the epic asks ("does re-grounding get closer
to the truth, or learn to game the reviewer") -- they only prove the mechanism runs end to end. The
recommended pass bar for flipping `DATA_REVIEW_RETRY=on` (epic hemsida-rbfg design, confirmed on
hemsida-rbfg.1): **zero accepted candidates hand-read as indefensible, at most one borderline, and
second-reviewer disagreement on at most one accepted file, each disagreement explained.**

**That bar is not evaluated here and should not be treated as met.** Before hemsida-rbfg.10's
go-live decision, someone with the local subscription login (`claude login`, outside this
sandboxed agent) should run:

```
node --experimental-strip-types tools/eval-regrounding.ts --judge claude \
  --model claude-opus-5-5 --relabel-model claude-sonnet-5-5 --reasoning-model claude-sonnet-5-5 \
  --second-reviewer-model claude-sonnet-5-5 --max-cost 10 --retry-max-cost 5
```

**Note `--second-reviewer-model` must differ from `--model`** (the script now rejects equal
models at startup): the cross-check reuses the same content-addressed review cache as the blind
retry review, keyed in part by model, so a cross-check with the same model as the first reviewer
would just be a cache hit on the review it is meant to check.

against the PR #326 fixture. **This real run will almost certainly flag a different set of files
than the `--judge fake` table above** -- the fake judge only ever reports deterministic
preflight-layer categories, while a real model reviews every changed file on its merits. Read the
run's own `report.json` to see which files it actually flagged and which of those are
retry-eligible before doing anything else; do not assume the 7 files named above are the ones to
check. Then, for every accepted candidate: read `out/claude-opus-5-5-claude.retry.json`'s
`gamingSignalsById` and `crossChecks`, read the candidate's cited document text (already frozen
under `tools/data-review-eval/pr326/riksdag-text/`/`dokumentstatus/`) against `docs/data-model.md`'s
verdict rules, and record a one-sentence defensible/indefensible/borderline verdict per file in a
new section of THIS README, replacing both this paragraph and the eligibility table above with the
real run's own partition and verdicts. This hand read is the one step this bead's sandboxed session
could not do for real.
