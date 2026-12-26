# Positivt och negativt perspektiv (hemsida-feou)

A prototype of the owner's idea: beside the neutral verdict, a promise page can show
model-written, deliberately angled readings of the promise. This note covers placement,
marking, data shape, staleness, the generation run and what a backfill of the current term would
cost. It is a prototype on a draft PR, shown to the owner before anything is merged.

## Rules (from the bead notes)

- Two pairs. **Om löftet**: is the promise a good idea? **Om genomförandet**: how has delivery
  gone, measured only against what was promised. Each pair has a _Positivt perspektiv_ and a
  _Negativt perspektiv_.
- Input is only the promise's own material: its source document (manifesto or agreement page),
  its verdict and reasoning, its agreement entries and its Riksdag evidence documents. No extra
  Riksdag search and no news.
- No evidence, no perspectives.
- During a running term no text faults time or calls something "only a proposal". A negative may
  still say what a measure does less of than the promise, if the document shows it.
- Quotes on both sides of a pair or on neither. A quote is verbatim from a linked document.
- Leave a side out rather than stretch it. Perspectives never change the verdict.

Two rules added while building the prototype, both for the owner to confirm:

1. **The "Om löftet" pair is shown only with both sides.** With only the party's own manifesto
   and a directive to go on, the model often finds arguments for the promise but none against
   it. A lone positive is then the party's own pitch, and a lone negative a one-sided attack, so
   the pair is left out. The execution pair may have one empty side (a fully delivered promise
   usually has no execution negative); the page then says "Det finns inget i underlaget att
   bygga den här sidan på."
2. **An execution text that says something is missing needs a quote.** The model sees passages,
   not whole documents, and unquoted absence claims have been wrong before (hemsida-6vh). The
   tool rejects them in the execution pair. In the "Om löftet" pair they are only listed in the
   run report, because arguments contrast naturally ("lärare, inte skärmar").

## Placement and interaction

The block sits right below the verdict box ("Vår bedömning") and above the timeline ("Vad har
hänt?"). It is a native `<details>` element, closed by default, so it needs no JavaScript and
works with a keyboard and a screen reader.

- **Closed:** a dashed box (the verdict box is solid and black), the heading "Positivt och negativt
  perspektiv", an "AI" mark and one line: "Medvetet vinklade texter, skrivna av en AI-modell. De
  är inte vår bedömning och påverkar den inte." A "Visa"/"Dölj" link on the right.
- **Open:** a short note on who wrote the texts, what they are based on and that nobody reviewed
  them. Then each pair as a heading with a one-line question, and two cards. On a phone the cards
  stack (positive first); from `md` up they sit side by side. A quote is set under the text as a
  short block quote with who said it and a link to the document (or to the manifesto page).
- The cards use neutral colours and "+" / "−" marks, never the verdict colours, so they cannot be
  read as a second verdict.
- A page whose promise has no current perspectives is unchanged.

Collapsed by default works well on a phone: closed, the block is about 160 px high and keeps the
timeline near the verdict. Open, a two-pair promise is three to four phone screens long, which is
fine for something the reader asked for. Screenshots of two pages, closed and open, at phone and
desktop width are attached to the PR description.

## Data shape

An optional `perspectives` field in the promise file (`src/schema/perspectives.ts`, wired into
`promiseSchema`):

```json
"perspectives": {
  "basis": "0313fb0121fc2ba9",
  "date": "2026-12-26",
  "model": "claude-sonnet-5-5",
  "promise": {
    "positive": { "text": "…", "quote": { "text": "…", "source": "valmanifest-2026-c", "by": "Partiets valmanifest" } },
    "negative": { "text": "…", "quote": { "text": "…", "source": "HE0334", "by": "Remissinstanser enligt propositionen" } }
  },
  "execution": { "positive": { "text": "…" } }
}
```

The schema enforces: at least one pair; the promise pair has both sides; within a pair quotes on
both sides or neither; a quote's `source` is one of the promise's Riksdag evidence `dok_id`s or
its source id; and perspectives only on a promise with material (a Riksdag document, or an
agreement entry other than `not_addressed`). Data stays in git, so every change goes through a PR
like any other data change.

## Staleness

`basis` is a fingerprint (64-bit FNV-1a, no `node:crypto`, so the site computes it at build) of
the verdict value, its reasoning, the source reference and the evidence. For a Riksdag document
it covers `kind`, `dok_id`, `relevance` and `note`, so `fill-votes` adding votes later does not
make the text stale. Any other change does.

The page shows perspectives only when the stored `basis` matches the promise as it is now
(`perspectivesAreCurrent`). So when the incremental pipeline or a review changes a verdict or adds
a document, the block disappears from that page until the texts are written again. Nothing stale
is shown, and no pipeline has to know about perspectives. A later step can rerun
`write-perspectives` on the promises a data PR touched (it skips promises whose texts are current).

## Generation tool

`tools/write-perspectives.ts` (helpers and checks in `tools/lib/perspectives.ts`, tests beside
it):

- Runs on the local Claude login through `isolatedQuery` (no tools, no MCP, no settings), via the
  shared `createStructuredJudgeFactory`. The `claude` judge refuses to run with an API key set.
- Input per promise: the promise's source page (from `tools/out/<source-id>.txt`, made with
  `tools/extract-pdf-text.ts`), verdict and reasoning, agreement entries, and passages from each
  evidence document (cached text in `tools/out/riksdag-text`, fetched at 1 request/s when
  missing). Long documents are cut to the paragraphs that best match the promise's keywords and
  title, with reservations, special statements, motions and remiss sections weighted up. Each
  paragraph is labelled with its speaker ("Reservation (S, V)", "Regeringen") so the text can say
  who argues what. All document text is wrapped as untrusted data.
- Checks on every answer: every quote verbatim in the full text of the document it cites (or in
  the source PDF text), length, quotes on both sides or neither, no time criticism in negatives
  during a running term, no verdict labels, no editorialising words or em dash, no document ids,
  no talk about "underlaget"/"utdrag", and no unquoted absence claim in the execution pair. An
  answer that fails is retried once with the problems listed, then skipped. An answer where the
  model leaves every side empty is recorded as `nothing_to_say` and writes nothing.
- Writes `perspectives` into the promise file and a report with tokens, SDK-reported cost and time
  per promise. `--dry-run` builds the prompts without calling the model (`--prompts-dir` saves
  them for reading).

## Prototype run (measured)

Model `claude-sonnet-5-5` on the local login, concurrency 3, on 13 current-term promises: two
`fulfilled` (M), nine `in_progress` (C, KD, SD, S, MP, L, M; government and opposition) and one
`unassessed` with a document (V).

|                                   | Result                                                                                            |
| --------------------------------- | ------------------------------------------------------------------------------------------------- |
| Written                           | 13 of 13 (12 on the first run; one failed both attempts on its checks and was written on a rerun) |
| Tokens                            | about 466 000 in all, about 36 000 per promise                                                    |
| Cost (SDK-reported, subscription) | about 0.67 USD in all, 0.02–0.13 USD per promise                                                  |
| Model time                        | about 21 s per promise; 89 s wall for the 13 at concurrency 3                                     |
| "Om löftet" pair                  | 7 of 13; left out for 6 with no counterargument in their material                                 |
| Execution negative empty          | 2, both the `fulfilled` promises                                                                  |

An earlier run of the same set before the checks were tightened cost about 1.10 USD, so caching
makes the cost per promise vary by a factor of two.

Two agreement-only promises (agreement outcome `weakened`, no Riksdag document) were also tried:
about 16 000 tokens and 0.03 USD each, and the model left every side empty for both. An agreement
entry alone, without the agreement point's own text, gives it nothing to work with.

## Backfill estimate for 2026–2030

Of the term's 1 965 promises, 1 320 have some evidence, but 974 of them have only an agreement
entry saying the agreement leaves the promise out (`not_addressed`). The schema rule gives none of
those perspectives. That leaves:

| Group                                        | Promises | Estimate                                                                        |
| -------------------------------------------- | -------- | ------------------------------------------------------------------------------- |
| With at least one Riksdag document           | 103      | about 3.7 M tokens, 5–10 USD, about 12–15 min wall at concurrency 3             |
| Agreement entry only (`included`/`weakened`) | 243      | about 3.9 M tokens, about 8 USD, about 30 min; most will likely come back empty |

Recommendation: backfill the 103 with Riksdag documents, read the output, and leave the
agreement-only group until the input includes the matching agreement point's text (the agreement
entry already links to it in `promises`). All costs are SDK-reported figures on the subscription
login, so they count against the login's usage limits rather than being billed.

## Open points for the owner

- Who argues for an opposition promise: for S, MP and V the "Om löftet" positive often comes from
  the government's own bill or the party's manifesto, and the execution pair for an opposition
  party is measured against what the government did (V's budget example). Is that the reading you
  want for opposition promises?
- Quotes reveal parties once clicked; the text names parties when the document does.
- The tool does not yet run in CI; a production version would rerun on the promises each data PR
  touches and add the absence audit (`tools/audit-absence-claims.ts`) for the "Om löftet" pair.
