# Promise threads across election years

`tools/match-promises.ts` (bead `hemsida-gx7d.4`) finds the manifesto promises a party has made before. The result is `src/data/promise-threads.json`. The site does not read it (see "On the site"), and the tool changes no promise file.

```sh
node --experimental-strip-types tools/match-promises.ts --dry-run    # plan and usage so far
node --experimental-strip-types tools/match-promises.ts --measure    # screen recall against Sonnet on about 100 pairs
node --experimental-strip-types tools/match-promises.ts              # screen, confirm, write the data file and the report
```

A local run uses the subscription login and refuses `ANTHROPIC_API_KEY` (CI is billed, see "In CI"). Answers are cached by their full input in `tools/out/match-cache` with the tokens each call used, so a run resumes and a re-run costs nothing. `--max-tokens` and `--max-cost` cap everything spent into the cache; both are off by default.

## Steps

1. **Code narrowing.** Per party, area and later election year: the later promises (10 per call), every earlier promise of that party in the area, and for each later one up to 3 similar earlier promises from other areas (IDF-weighted word stems). A match in another area with little shared wording is never shown to a model.
2. **Screen** (`--screen-model`, Haiku): every pair that may be the same commitment, recall first.
3. **Confirm** (`--confirm-model`, Sonnet): each kept pair as `same`, `variant`, `opposite` or `different`, with a doubt flag for an earlier promise that may have been delivered without a Riksdag document (`hemsida-v7kb`).

## Data file

- `threads`: connected components of the `same` and `variant` pairs, per party, with each promise's year and verdict at the time of the run. A chain can join promises that were never compared directly.
- `pairs`: every confirmed `same`, `variant` and `opposite` pair with the model's note. `opposite` pairs are input for later analyses of position shifts.
- `candidates`: later promises that could carry a "promised before, not fulfilled" card, and the earlier promises it would cite.

A candidate cites earlier promises that were confirmed as `same` or `variant` of it directly, with the verdict `expired`, `unfulfilled`, `broken` or `abandoned`, and no earlier promise anywhere in its thread may be `fulfilled` or `partially_fulfilled`. `unassessed`, `no_evidence`, `not_assessable` and `in_progress` prove nothing. A negative promise (`negative: true`, not to do something) is never cited on `expired`, because a kept one ends `expired` too.

**What `expired` means.** It records that the term ended without a decisive verdict, not that the promise failed (`docs/data-model.md`). Nearly every citation rests on it. So nothing built from a candidate may say that the earlier promise failed or was broken. Verdicts are a snapshot: whoever shows one must read the current value.

`tier` is `strong` unless `check` lists a reason:

| Reason                        | Meaning                                                                                                                     |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `type_without_document`       | a cited promise is not `legislative` or `inquiry`, so `expired` can mean that no document would exist                       |
| `maybe_delivered`             | the confirm model thinks an earlier promise may have been carried out                                                       |
| `agreement_promise_delivered` | an agreement promise carrying an earlier one is at least partly fulfilled                                                   |
| `earlier_in_progress`         | an earlier promise is still `in_progress`                                                                                   |
| `variant_only`                | no cited promise is the `same` commitment, only a changed version of it                                                     |
| `reviewed_doubtful`           | a reviewer found the citations doubtful; the reason is in `tools/promise-thread-overrides.json`, keyed by the later promise |

`strong` is still model-judged: read the pair before showing it to a visitor.

## On the site

A promise page shows a purple "Analys" card, "Lovat förut", when the promise is a key in `src/data/promised-before.json` (`src/lib/promised-before.ts`). The card lists the earlier promises of the same commitment with their current verdicts, whatever they are, and claims nothing about delivery. It states the verdict in a sentence only when all cited promises have the same one. The `candidates` of the data file play no part in it.

## The second check

`src/data/promised-before.json` is written only by `tools/check-recurrences.ts` (bead `hemsida-gx7d.5`), so a new matching run adds no card by itself.

```sh
node --experimental-strip-types tools/check-recurrences.ts --dry-run   # pairs left to check, usage so far
node --experimental-strip-types tools/check-recurrences.ts             # check, write the card list
```

It takes every `same` pair (changed versions are not shown), less the hand exclusions in `tools/promised-before-exclusions.json` (`"<earlier id> <later id>": reason`, for pairs that are not the same commitment), and asks one model call per pair whether "the party promised the same thing" is true, with its own stricter prompt and without the first pass's note; unsure means no. A local run uses the subscription login, refuses `ANTHROPIC_API_KEY`, caches in `tools/out/recurrence-cache`, resumes, and stops at `--max-cost` (default 10 USD list price). Every answer is committed in `tools/promised-before-checks.json`. A test fails if the card list holds a pair that is not `same`, did not pass or is excluded, so after a matching run that changes a listed pair, run the check again.

A committed answer in `tools/promised-before-checks.json` stands while the text asked about is the same (its `input` hash), so only new and changed pairs cost anything; each answer records the `model` that gave it. A cited promise with the verdict `unassessed` leaves the card's verdict sentence out.

## Card texts

`tools/write-card-analysis.ts` (bead `hemsida-gx7d.8`) writes a headline and a short running text for a card. The card shows them above the fold; a card without a text keeps the two sentences above.

```sh
node --experimental-strip-types tools/write-card-analysis.ts --dry-run          # cards without a current answer
node --experimental-strip-types tools/write-card-analysis.ts --ids <id,...>     # write these
node --experimental-strip-types tools/write-card-analysis.ts                    # all new and changed ones
node --experimental-strip-types tools/write-card-analysis.ts --stale-only       # changed ones only
```

Two calls per card. Opus writes the card from the promise, the earlier promises with their verdicts, reasoning and documents, the linked agreement points, other promises on the same subject, the parties' roles per term and every government agreement whole. It states the conclusion before the text, and may use its own knowledge of Swedish politics for context and reasons. Sonnet (`--check-model`) checks every sentence: quotes, figures, verdicts and "nämns inte" claims against the material and the agreements, other claims from its own knowledge, rejected unless certain. A text must name the party whose page it is on (checked in code). The agreements sit in the instructions, the same for every card, so the prompt cache carries them. A rejected text is rewritten, at most twice. A rewrite is kept if the only objection left is a detail the point does not need; a text that is still wrong or unclear after the second is dropped. `--feedback <f.json>` (`{"<id>": [{"sentence": …, "reason": …}]}`) rewrites committed texts that a reader objects to. `--recheck` runs the checker over every committed text and rewrites what is wrong; a text entered by hand (a `note` in the record) is checked, reported and kept in every run, also the weekly one, and only `--feedback` rewrites it. The writer may also answer that there is no conclusion to draw.

The agreement text is read from `tools/out/<source-id>.txt` (`--docs-dir`), or with `--fetch-docs` from the source's PDF (pypdf). `tools/promised-before-analysis-record.json` holds each card's input hash and outcome, with the rejected sentences of a dropped one. A card is written again only when the hash changes: the prompts, or the promise, its earlier wordings, their verdicts and documents, or the term records. A change to another party's promise on the subject does not rewrite it.

## Incremental matching

`tools/promise-match-record.json` holds, for every manifesto promise that has been matched, a hash of the text either step reads (party, year, area, title, description, keywords, quote). `match-promises.ts` asks only about promises that are missing from it or changed, keeps the earlier answers about the others, and writes nothing when there is nothing new. `--full` asks about everything again.

## Disagreements within a thread

The second check judges each pair alone, so its answers can contradict each other: two checked pairs share a promise, one passed and one did not, and the other two ends are matched with each other. `check-recurrences.ts` lists these, and the invariant rule `recurrence-disagreement` reports them (triage as for other rules: a bead, a hand exclusion in `tools/promised-before-exclusions.json`, or a key in `tools/invariant-exceptions.json`). The rule `never-matched` reports manifesto promises missing from the record and `same` pairs without a current check.

## In CI

`.github/workflows/promise-matching.yml` (weekly and `workflow_dispatch`, with a `dry_run` input) runs both tools, then `write-card-analysis.ts`, with `--judge api --ci-api-billing` under one cap (the dispatch input, else the repository variable `MATCHING_MAX_COST_USD`, else 5 USD; the second step gets what the first left) and opens one PR of the result, on a `data/promise-matching-*` branch, after the quality gates. It is reviewed like any data PR; nothing merges by itself. A run that reaches the cap writes no data; its answers are kept in the Actions cache and the next run goes on from them. `--judge fake` runs both tools offline.
