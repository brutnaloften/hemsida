# Promise threads across election years

`tools/match-promises.ts` (bead `hemsida-gx7d.4`) finds the manifesto promises a party has made before. The result is `src/data/promise-threads.json`. The site reads only its threads (see "On the site"), and the tool changes no promise file.

```sh
node --experimental-strip-types tools/match-promises.ts --dry-run    # plan and usage so far
node --experimental-strip-types tools/match-promises.ts --measure    # screen recall against Sonnet on about 100 pairs
node --experimental-strip-types tools/match-promises.ts              # screen, confirm, write the data file and the report
```

It runs on the local subscription login and refuses `ANTHROPIC_API_KEY`. Answers are cached by their full input in `tools/out/match-cache` with the tokens each call used, so a run resumes and a re-run costs nothing. `--max-tokens` and `--max-cost` cap everything spent into the cache; both are off by default.

## Steps

1. **Code narrowing.** Per party, area and later election year: the later promises (10 per call), every earlier promise of that party in the area, and for each later one up to 3 similar earlier promises from other areas (IDF-weighted word stems). A match in another area with little shared wording is never shown to a model.
2. **Screen** (`--screen-model`, Haiku): every pair that may be the same commitment, recall first.
3. **Confirm** (`--confirm-model`, Sonnet): each kept pair as `same`, `variant`, `opposite` or `different`, with a doubt flag for an earlier promise that may have been delivered without a Riksdag document (`hemsida-v7kb`).

## Data file

- `threads`: connected components of the `same` and `variant` pairs, per party, with each promise's year and verdict at the time of the run. A chain can join promises that were never compared directly.
- `pairs`: every confirmed `same`, `variant` and `opposite` pair with the model's note. `opposite` pairs are input for later analyses of position shifts.
- `candidates`: later promises that could carry a "promised before, not fulfilled" card, and the earlier promises it would cite.

A candidate cites earlier promises that were confirmed as `same` or `variant` of it directly, with the verdict `expired`, `unfulfilled`, `broken` or `abandoned`, and no earlier promise anywhere in its thread may be `fulfilled` or `partially_fulfilled`. `unassessed`, `no_evidence`, `not_assessable` and `in_progress` prove nothing. A negative promise (`negative: true`, not to do something) is never cited on `expired`, because a kept one ends `expired` too.

**What `expired` means.** It records that the term ended without a decisive verdict, not that the promise failed (`docs/data-model.md`). Nearly every citation rests on it. A card built from this file (`hemsida-gx7d.3`) may say that the party has promised this before and that we have found no delivery; it must not say that the earlier promise failed or was broken. It must also skip candidates flagged `reviewed_doubtful`. Verdicts are a snapshot: whoever renders a card must read the current ones.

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

A promise page shows a purple "Analys" card, "Lovat förut", when the promise is a key in `src/data/promised-before.json` (`src/lib/promised-before.ts`). That list is picked by hand from the `strong` candidates: each pair was read, only the same commitment is cited, and pairs whose earlier promise looks delivered are left out. A new run of the tool adds no card by itself. The card goes away when a cited promise, or an earlier one in its thread, gets a verdict that records delivery.
