# Linking harness

`tools/link.ts` (`pnpm link-pairs`, `pnpm link` is a pnpm built-in) is step 7 of `docs/riksdag-linking.md`: a judge model reads each candidate promise/document pair and proposes a relevance label (`match`, `partial`, `contradicts`, `no_match`), a document stage (`definitive`, `preparatory`, `background`), a confidence and a reason. Bead `hemsida-4np.5`. It is built like the scoring harness (`docs/scoring-harness.md`) and is model-agnostic: the model is a config field, so a collaborator runs it locally with whatever model and login they have. **Judgements are inputs to the evidence step (step 8 of `docs/riksdag-linking.md`), where Claude writes `evidence[]` and sets verdicts; a judgement alone is never a verdict.**

## Running

```sh
pnpm link-pairs tools/link-configs/eval-v1.json --dry-run     # plan, cache hits, token and cost estimate; calls nothing
pnpm link-pairs tools/link-configs/eval-v1.json --limit 5     # a real judge on the first 5 pairs only (name gets a -limit-5 suffix)
pnpm link-pairs tools/link-configs/eval-v1.json               # full run, resumable; --max-cost <usd>, --concurrency <n>
pnpm link-pairs tools/link-configs/eval-v1.json --judge fake  # offline smoke run with the deterministic fake judge
```

Needs the Riksdag text cache (`tools/out/riksdag-text`, see `docs/cache-sharing.md`); `--text-dir`, `--cache-dir` and `--runs-dir` override the locations. A dry run needs no credentials.

## Judge kinds

- `claude`: the Claude Agent SDK on the local subscription login (`claude login`), `model` is any SDK alias or id (`haiku`, `sonnet`, `claude-haiku-5-5`, ...). No money billed, rate-limited per account. **Refuses to run when `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` is set**, like the claude scorer.
- `api`: the billed Messages API (needs `ANTHROPIC_API_KEY`). The judgement comes back from a forced tool call; the promise is a separate `cache_control` block ahead of the document evidence so many documents against one promise reuse the prompt prefix. Cost is computed from the response's real token usage (input, output, cache read, cache write) at the per-model price table in `tools/lib/api-billing.ts`, not the config's flat `budget.usd_per_million_tokens`. **Gated:** `--judge api` (really, any config with `judge.kind: "api"`) only runs when `tools/lib/api-billing.ts`'s `assertCiApiBilling` passes — ALL of the CLI flag `--ci-api-billing`, env `BRUTNA_CI_API_BILLING === '1'`, env `GITHUB_ACTIONS === 'true'` and `ANTHROPIC_API_KEY` set must hold at once. Only `.github/workflows/riksdag-incremental.yml` sets all four; a local run fails the gate before any request is sent. `--dry-run` never constructs a judge, so it needs no credentials regardless of judge kind. This is the one narrow, explicit exception to the project's "never set `ANTHROPIC_API_KEY`" rule; the `claude` kind above keeps refusing that key unchanged.
- `fake`: deterministic offline judge (word overlap between promise and evidence; stage from the document type). For tests and smoke runs only.

Add a provider by implementing `Judge` in `tools/lib/link/judge.ts` and registering it in `createJudge`.

## Config fields (`tools/link-configs/*.json`, unknown keys are errors)

- `name`: run name; output goes to `tools/out/link-runs/<name>/`.
- `judge`: `{kind, model}`.
- `template_version` and `instructions`: the system prompt (label and stage definitions from `docs/eval-set.md`). Bump `template_version` whenever `instructions` changes meaning, it is part of every cache key.
- `inputs.promises`: `{term, id_prefix}` (the manifesto promises are `val2022-`, the Tidö ones `tido-`; the matcher prioritises manifesto promises).
- `inputs.pairs`: `{kind: "eval-pairs", pairs_file}` judges the 51 eval pairs; `{kind: "candidates", min_relevance?, max_per_promise?, pairs_file?, found_by?, documents_since?}` judges documents in `src/data/<term>/riksdag-candidates/` (keyword hits plus score hits from `link-scores.ts`), best first, optionally only those the scoring run rated at least `min_relevance`; `pairs_file` supplies reference labels for the report. `found_by` keeps only candidates whose `found_by` array includes that exact string (e.g. `score:<run name>`, to judge only one scoring run's hits); `documents_since` (`YYYY-MM-DD`) keeps only candidates for documents dated on or after it. Both are optional and, left out, judge every candidate as before — this is how a CI run restricts judging to this run's own new candidates instead of re-judging everything the cache has ever found (see "CI incremental runs" below).
- `evidence`: `max_tokens` and `chars_per_token` cap the tier-1 text per document; optional `briefs_dir` appends the eval brief's passages for pairs that have one.
- `thresholds`: `accept_labels` and `min_confidence`; judgements that pass are flagged `proposed` in `results.json`.
- `budget`: `max_cost_usd` (hard guard, also `--max-cost`) and `usd_per_million_tokens` for the estimate.

## Evidence and cache keys

The judge sees the promise (title and description) and the document's **tier-1 text** from `tools/lib/riksdag-tier1.ts` (dir in full; bet decision outcome and the committee's own sections; sammanfattning and förslag of sou/ds/prop), preceded by a header (type, title, id, outcome), cut to `evidence.max_tokens`. It is not the whole document.

Cache key: sha256 of judge kind, model, `template_version`, the hash of `instructions`, promise title and text, and the hash of the evidence text. Pair ids are not in it, so identical inputs share an entry across runs and people; a changed model, template version, promise text or document text never reuses one. Entries live in `tools/out/link-cache/<key>.json` (gitignored). Re-running resumes: only requests without an entry are sent; a transient error (429, 529, 5xx, or the Agent SDK's `error_max_turns`) skips that request and the run goes on (`skipped_count` in the manifest, re-run to retry), any other failure stops the run and everything finished stays cached; spend is the cost the judge reports (Agent SDK `costUSD`) where there is one, else all tokens at the flat price; the budget guard stops before the estimated spend would pass the cap.

## Output

`tools/out/link-runs/<name>/`: `manifest.json` (config, status, counts, tokens, cost), `results.json` (judgement per pair, `proposed` flag) and, when the pairs carry labels and the run is complete, `report.json`: the **agreement report** against those labels (the tool calls them hand labels; see below for who set them), which is how a model is chosen. It lists exact label agreement, relevance precision and recall (match and partial against no_match; contradicts is left out), the confusion matrix, stage agreement where a stage is labelled, how the thresholds' proposals line up with the labels, and every disagreement. The blind baselines in `src/data/2022-2026/eval/model-labels.json` (table below) are the numbers to compare with.

## Agreement on the eval set

The 51 eval pairs were labelled again on 2026-12-25 (`hemsida-yorh`), because the first hand labels predate the rule for documents that only appropriate money and counted plain mentions as relevant. The current `label` and `stage` are a **model's** labels, not the user's: a Claude Sonnet subagent read each document's full text, without seeing the earlier labels or any model output, under the definitions in `docs/eval-set.md` plus the appropriation rule. Each pair's `review` holds its reason and confidence and, where the label changed, the hand label in `previous_label`. 17 of 51 changed (8 `match` and 5 `partial` to `no_match`, 4 `match` to `partial`; one of them, Bet. HB01MJU1, re-judged after code review), leaving 20 relevant (`match` or `partial`) and 31 `no_match` pairs, no `contradicts`. The labeller and the measured Sonnet judge are the same model family, so read the Sonnet figures as probably flattering; the older blind Opus baseline agrees with the new labels on relevance for 42 of 51 pairs, fewer than with the old hand labels (45), though on exact label it agrees more (36 against 32).

Recomputed through the `claude` judge kind from the cached judgements of `eval-v1.json` (Haiku), `eval-sonnet-v1.json` and `eval-sonnet-v2.json` (the v2 prompt of the CI templates adds the appropriation rule). "Proposed" is what the committed thresholds (`match` or `partial`, confidence at least `medium`) accept.

| Judge and prompt          | Exact label | Relevant found | False positives | Stage | Proposed: relevant / `no_match` | List-price cost (first run) |
| ------------------------- | ----------- | -------------- | --------------- | ----- | ------------------------------- | --------------------------- |
| `claude-haiku-5-5`, v1    | 36/51       | 18/20          | 8               | 38/51 | 17 / 7                          | $0.14                       |
| `claude-sonnet-5-5`, v1   | 34/51       | 20/20          | 10              | 40/51 | 16 / 5                          | $1.11                       |
| `claude-sonnet-5-5`, v2   | 39/51       | 18/20          | 5               | 35/51 | 16 / 2                          | $1.85                       |
| Blind baseline Haiku 5.5  | 26/51       | 19/20          | 13              |       |                                 |                             |
| Blind baseline Sonnet 5.5 | 28/51       | 19/20          | 14              |       |                                 |                             |
| Blind baseline Opus       | 36/51       | 20/20          | 9               | 39/51 |                                 |                             |

The baselines (`model-labels.json`) read the full document text with an evidence brief, but were made under the old definitions; the harness judge reads only the tier-1 extract. The two relevant pairs v2 misses (Prop. HC031d8, Bet. HC01FiU1) are ones where the labeller's support is text outside what the extract shows. Each model ran once.

**Model: `claude-sonnet-5-5`, v2 prompt** (as in the CI templates). v2 has the fewest false positives and the most exact labels; it gives up two relevant pairs that v1 finds. Haiku stays useful as a screen before Sonnet (`docs/riksdag-linking.md`, the directive pass).

### Does confidence separate right from wrong?

`src/data/2022-2026/eval/confidence-pairs.json` holds 60 more pairs, labelled the same way: a sample (the first 30 of each in order of sha256 of `20261225` + pair id, excluding eval pairs) of 30 `low` and 30 `medium` confidence `partial`/`match` judgements from the v2 Sonnet run `link-zox-partial-screen-2022-2026-sonnet-v2` (`eval-confidence-sonnet-v2.json` reruns it). Share of accepted judgements the label calls relevant:

| Judge confidence | Confidence sample (v2) | Eval set (v2) | Eval set (v1) |
| ---------------- | ---------------------- | ------------- | ------------- |
| `high`           |                        | 6/6           | 7/7           |
| `medium`         | 12/29                  | 10/12         | 9/14          |
| `low`            | 12/30                  | 2/5           | 4/9           |

(29 and not 30 `medium`: the rerun judged one pair differently from the sampled run.)

**Thresholds: unchanged** (`match` and `partial`, `min_confidence` `medium`). Raising to `high` would drop most relevant judgements. On the eval set `low` is less often right than `medium`, so lowering would cost precision; on the confidence sample the two are equal (about 40%), so there confidence says nothing and `min_confidence` only limits volume. Evidence sets verdicts, so prefer precision. The sample is not representative of an ordinary run: it was drawn from evidence already linked as partial and flagged by a Haiku screen, so its 40% is a figure for doubtful pairs, not the judge's precision in general.

## CI incremental runs

In CI the link-cache and `sfs-judge-cache` start empty, or hold only earlier CI runs' entries, so judging "all candidates of the term" would re-judge everything that was ever found and blow the API-billing budget (`--ci-api-billing`, `docs/riksdag-linking.md`). `tools/link-configs/ci-incremental-2022-2026-v1.json` is the committed template for this: judge kind `api`, the same thresholds as `link-tido-sonnet-v1.json` and its `instructions` plus the appropriation rule (`template_version` `v2`, see "Agreement on the eval set"), `promises.id_prefix` `""` (all managed promises of the term). The CI pipeline (`tools/riksdag-incremental.ts`, step 5) generates a run-specific copy that fills in `name`, `inputs.pairs.found_by` (the scoring run that found this run's candidates, `score:<run name>`) and `inputs.pairs.documents_since` (the date the run's newly-ingested documents start from), the same way it generates the score config for `pnpm score`.

`tools/judge-sfs.ts --since YYYY-MM-DD` is the matching restriction for the SFS coverage judge: it plans only pairs whose law is reached through a proposition dated on or after `--since` (a law reached only through older propositions is dropped; one also reached through a newer proposition keeps all of its linked propositions as context, so its judgement and cache key match a run without `--since`; a linked proposition with no date makes the run fail), and composes with `--id-prefix`/`--ids`. `--dry-run` shows the resulting pair count so a run's scope can be checked before spending.

## Sharing results

`link-cache` is a third cache name of `tools/cache-archive.ts` (`pack link-cache --delta --publish`, `fetch link-cache`), with a manifest coverage listing the linking runs (judge kind, model, template version). See `docs/cache-sharing.md`. Do not publish a cache without the owner's say-so.
