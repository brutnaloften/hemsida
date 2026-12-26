# Data model v2 (draft)

Status: **draft for review** (bead `hemsida-bzj.1`). Open questions are listed at the end.

## Principles

- **Evidence and verdict are separate.** Evidence is a list of official documents, and the tooling can mostly fill it in. The verdict is set by Claude, with written reasoning, and the evidence backs it up. There is no human review step: the reasoning and the evidence constraints below are the safeguards, and git keeps every change revertable.
- **Files in git.** One JSON file per promise. Every verdict change is a reviewable PR, which gives the site a public audit trail.
- **References, not copies.** Evidence stores IDs and metadata for Riksdag documents, not their contents.
- **One schema.** A single Zod module, imported by both the Astro content collection and the tooling.
- **Data in English, display in Swedish.** Enum values are English slugs. The site maps them to Swedish labels.

## Layout

```
src/data/
  sources/
    tidoavtalet.json            # origin documents (agreements, manifestos, …)
  2022-2026/
    promises/
      tido-<slug>.json          # one file per promise
    statistics/
      <series-id>.json          # one official statistics series (statistic evidence cites these)
    rejected-candidates.json    # (promise, dok_id) pairs checked and rejected by review
  2026-2030/
    …
```

## Source

A document that promises come from.

```json
{
  "id": "tidoavtalet",
  "title": "Tidöavtalet",
  "kind": "government_agreement",
  "parties": ["M", "KD", "L", "SD"],
  "date": "2022-10-14",
  "url": "https://…",
  "archive": "https://web.archive.org/…"
}
```

| Field            | Type        | Notes                                                                                    |
| ---------------- | ----------- | ---------------------------------------------------------------------------------------- |
| `id`             | slug        | Referenced from promises                                                                 |
| `title`          | string      | Swedish display title                                                                    |
| `kind`           | enum        | `government_agreement`, `manifesto`, `speech`, `debate`, `other`                         |
| `parties`        | party codes | Parties that stand behind the document                                                   |
| `date`           | ISO date    | Publication date                                                                         |
| `url`, `archive` | URL         | Original and web.archive.org copy                                                        |
| `urlDeadAsOf`    | ISO date    | Optional. Set when the original `url` is dead; the site then links the archive copy only |

## Term record

`src/data/<term>/term.json` is the single place that says who governed in a term. Schema: `src/schema/term.ts`, loaded as the `terms` content collection.

A record with a role change (the change is hypothetical, only there to show the shape):

```json
{
  "id": "2022-2026",
  "roles": {
    "M": "government",
    "KD": "government",
    "L": "government",
    "SD": "support",
    "S": "opposition",
    "V": "opposition",
    "C": "opposition",
    "MP": "opposition"
  },
  "agreements": ["tidoavtalet"],
  "role_changes": [{ "date": "2024-05-01", "party": "S", "role": "government", "note": "…" }]
}
```

- `id` is `YYYY-YYYY` and equals the directory name.
- `roles` lists every party with its role at the start of the term (`government`, `support`, `opposition`).
- `agreements` holds ids of `government_agreement` sources. Zero (`[]`), one or several are all valid.
- `role_changes` (optional) are dated changes mid-term, e.g. a government change. Each change must differ from the role the party already had, dates must fall within the term's years, and the entries are listed in date order.
- `published` (default `false`) is the "fully collected" flag, see "Default term" below.
- Data tests check that `agreements` are `government_agreement` source files and that the `roles` in every promise file agree with the term record.

### Default term

The site's default term (root URL `/`, Navbar links, the `/search` redirect, the unscoped `/partier` redirects and the "other term" link on the Start page) is `defaultTerm()` in `src/lib/terms.ts`: the latest term whose record has `"published": true`. If no term is flagged it falls back to the latest term that has promises, then to the latest term.

The flag is explicit and set by hand, not derived from the data, because a data-driven rule ("every party has promises", "no `unassessed`") is fragile: it flips as a side effect of a data PR, while the party roster and what counts as collected both change. **Flip rule:** add `"published": true` to a new term's `term.json` in its own PR once all 8 parties' manifesto promises are collected (for 2026-2030 that is when `hemsida-fzi.5` is done). `2018-2022`, `2022-2026` and `2026-2030` are flagged (2026-2030 since `hemsida-hzde`, all 8 manifestos collected; 2018-2022 since `hemsida-sxt4.32`, the January agreement and all 8 parties' 2018 manifestos collected and assessed through the term-end sweep); `defaultTerm()` picks the latest, so `2026-2030` is the default and the older terms stay reachable from the term switcher.

### Unpublished terms

A term without `"published": true` is not on the site at all: no term pages, promise pages, share cards, feeds, JSON endpoints, sitemap entries, period-bar links, cross-term search hits, method-page entries or redirects. `src/lib/unpublished-terms.mjs` is the only place that decides this: the content collections (`src/content.config.ts`) never load the term's promises, record or statistics, nor the sources only it uses (its agreements and the manifestos dated its election year), and `astro.config.mjs` drops redirects to or from its promises. So a new term can be merged in pieces and shown by setting the flag in its own PR.

Tools and data tests read `src/data` directly and process unpublished terms like any other. A published promise must not reference a promise or source of an unpublished term. Restart `pnpm dev` after changing the flag.

## Promise

```json
{
  "id": "tido-skarpta-straff-gangbrott",
  "term": "2022-2026",
  "title": "Skärpta straff för gängkriminalitet",
  "description": "Straffen för brott som begås inom ramen för kriminella nätverk ska skärpas …",
  "source": { "id": "tidoavtalet", "page": 23, "quote": "…" },
  "parties": ["M", "KD", "L", "SD"],
  "roles": { "M": "government", "KD": "government", "L": "government", "SD": "support" },
  "type": "legislative",
  "area": "Kriminalpolitik",
  "committee": "JuU",
  "keywords": ["gängbrott", "straffskärpning", "kriminella nätverk"],
  "verdict": {
    "value": "fulfilled",
    "reasoning": "Straffskärpningen för gängbrott trädde i kraft 2023-07-01 …",
    "date": "2023-07-01",
    "history": [{ "value": "in_progress", "reasoning": "…", "date": "2023-03-02" }]
  },
  "evidence": [
    {
      "kind": "prop",
      "dok_id": "HA03xxx",
      "designation": "Prop. 2022/23:xx",
      "title": "Skärpta straff för brott i kriminella nätverk",
      "date": "2023-03-02",
      "url": "https://data.riksdagen.se/dokument/HA03xxx",
      "relevance": "full",
      "note": null
    }
  ]
}
```

| Field                  | Type         | Notes                                                                                                                                                                                                        |
| ---------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`                   | slug         | Filename without `.json`. Prefixed by source: `tido-` for the Tidö agreement, `val<year>-<party>-` for a party manifesto (year of the source `date`, the election year; party lowercased, e.g. `val2022-l-`) |
| `term`                 | `YYYY-YYYY`  | The mandate period the promise belongs to                                                                                                                                                                    |
| `title`, `description` | string       | Swedish. The title is short; the description gives the full promise in our words                                                                                                                             |
| `source`               | object       | `id` of the source, `page` (if paginated), optional verbatim `quote`                                                                                                                                         |
| `parties`              | party codes  | Who made the promise                                                                                                                                                                                         |
| `roles`                | party → role | Each party's role **during the term**: `government`, `support`, `opposition`. SD is `support` under Tidö                                                                                                     |
| `type`                 | enum         | See _Promise types_                                                                                                                                                                                          |
| `area`                 | string       | Policy area, Swedish (used for grouping/filtering)                                                                                                                                                           |
| `committee`            | utskott code | Riksdag committee, e.g. `JuU`, `SfU`, `FiU`. Narrows the Riksdag search                                                                                                                                      |
| `keywords`             | string[]     | Swedish search terms for the Riksdag full-text search                                                                                                                                                        |
| `negative`             | `true`?      | Set only on a promise not to do something ("inte höja skatten"); left out otherwise. See "Negative promises" under the verdict rules                                                                         |
| `verdict`              | object       | See _Verdict_                                                                                                                                                                                                |
| `evidence`             | Evidence[]   | Sorted by date. See _Evidence_                                                                                                                                                                               |
| `progress`             | object?      | Optional Klart / Återstår / Motverkar lists for the verdict box. See _Progress lists and analysis_                                                                                                           |
| `analysis`             | object?      | Optional Analys page texts. See _Progress lists and analysis_                                                                                                                                                |

Party codes: `S`, `M`, `SD`, `C`, `V`, `KD`, `L`, `MP`.

### Promise types

| Value          | Meaning                                                                | Tracked by                            |
| -------------- | ---------------------------------------------------------------------- | ------------------------------------- |
| `legislative`  | Requires a law change                                                  | Riksdag document chain                |
| `inquiry`      | The promise _is_ to investigate something ("utreda X")                 | Kommittédirektiv                      |
| `budget`       | An amount or spending change                                           | Budget epic (`hemsida-9ce`), later    |
| `outcome`      | A measurable result ("halvera …")                                      | Outcome epic (`hemsida-50r`), later   |
| `other_action` | Government action outside the Riksdag (förordning, agency instruction) | Later epic (`hemsida-l8h`)            |
| `vague`        | Too unspecific to assess                                               | Not tracked; verdict `not_assessable` |

### Verdict

Set by Claude, with reasoning that cites evidence. A verdict set by a model carries `assessedBy: "ai"` (optional; also allowed on `history` entries; `human` is reserved for a verdict a person set), and the site shows an AI tag with a hover warning next to it. The reasoning itself does not repeat that warning, nor that more documents may exist: the ingestion status is stated elsewhere on the site. `history` keeps earlier verdicts so the site can show how the assessment changed. Git keeps the full audit trail on top of that.

| Value                 | Swedish label     | Meaning                                                                      |
| --------------------- | ----------------- | ---------------------------------------------------------------------------- |
| `unassessed`          | Inte bedömt       | Nobody has looked yet; makes no claim about the world. The default           |
| `no_evidence`         | Inga belägg funna | The Riksdag record was searched and nothing found (see below)                |
| `in_progress`         | Pågår             | Action under way (inquiry, proposal, bill), not yet decided or in force      |
| `fulfilled`           | Uppfyllt          | Done as promised                                                             |
| `partially_fulfilled` | Delvis uppfyllt   | Done, but substantially narrower or weaker than promised, or only some parts |
| `unfulfilled`         | Ej uppfyllt       | A specific act due within the term clearly did not happen                    |
| `abandoned`           | Övergivet         | The promising parties explicitly dropped it                                  |
| `broken`              | Brutet            | They did the opposite, or voted against it                                   |
| `not_assessable`      | Ej bedömbart      | Too vague to assess                                                          |
| `expired`             | Löpt ut           | The term ended without a decisive verdict (term-end sweep only)              |

`unassessed` and `no_evidence` are deliberately different. `no_evidence` is a statement about our record, not about what the government did. Absence of evidence is not evidence of absence: `unassessed` only says the promise has not been reviewed, while `no_evidence` is a positive finding that the Riksdag record was searched and nothing was found. Its reasoning must state what was searched and when (committee, keywords, date). New promises and extraction candidates default to `unassessed`.

#### Evidence constraints on the verdict

The verdict is set by Claude, and the schema (`checkVerdictEvidence` in `src/schema/promise.ts`) limits which values the evidence allows. Only the current verdict is checked, not `history`. Riksdag evidence (`dir`, `sou`, `ds`, `prop`, `bet`, `sfs`, `mot`) counts; `agreement` evidence never qualifies a verdict, and `budget` evidence only through the budget rule below (tiered entry, `budget` promise, government or support party, anchoring `prop`/`bet`).

| Verdict                                                    | Enforced requirement                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unassessed`                                               | None                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `not_assessable`                                           | None beyond the general rule that reasoning is non-empty                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `in_progress`                                              | At least one evidence entry of kind `dir`, `sou`, `ds` or `prop`; for a `budget` promise alternatively a tiered `budget` entry plus a `prop` or `bet`; for an opposition-only `budget` or `inquiry` promise alternatively a `mot` entry. For any promise other than `budget`, evidence entries that are the yearly budget bill (`Prop. <rm>:1`) never count on their own, however many chapters (utgiftsområden) of that same bill are linked: at least one dir, sou, ds or non-budget-bill prop entry is needed alongside them (`hemsida-1ds7`, see below)                                                                                                                                                                                                                                                                                                                                                                              |
| `fulfilled`, `partially_fulfilled`                         | At least one evidence entry of kind `sfs` (an issued law; its `date` is the in-force date and may be in the future, see below); for an `other_action` promise `fulfilled` (never `partially_fulfilled`) alternatively a `bet` or `skr` entry with `relevance: full` that is the act promised (see "Other-action promises"); for an `inquiry` promise instead at least one `dir` entry (the inquiry directive) or, if opposition-only, a `mot` entry (`relevance: full` for `fulfilled`; see "Inquiry promises"); for a `budget` promise alternatively an `outcome`-tier `budget` entry plus a `prop` or `bet` or, for an opposition-only `budget` promise, a `mot` entry (`relevance: full` for `fulfilled`; see "Budget verdict rule")                                                                                                                                                                                                  |
| `fulfilled`, `partially_fulfilled` on an `outcome` promise | Only through the statistic rule (see "Statistic evidence"): a `statistic` entry plus a `prop`, `bet` or `sfs` entry, government or support party. A law alone does not settle an outcome promise                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `broken`                                                   | Reasoning that cites the `designation` of a supporting Riksdag evidence entry: the betänkande with the contrary vote, or the document documenting the reversal. A law (`sfs`) that does the opposite may be tagged `relevance: contradicts` and still be the cited entry, if the promise has a government or support party. On a negative promise (`negative: true`) the cited entry may be a `contradicts` entry of any Riksdag kind if the promise has a government or support party, and only the party's own `mot` if it is opposition-only (see "Negative promises"). `votes` alone are not enough (nearly every decided `bet` has them, and `yes`/`no` answer the committee's proposal, not the promise). For an opposition-only `budget` promise instead: a `mot` entry with `relevance: contradicts` (the party's own motion rejecting the targeted funding) and reasoning that cites its designation, see "Opposition promises" |
| `no_evidence`                                              | Reasoning contains an ISO date (`YYYY-MM-DD`) and names what was searched: the promise's `committee` or at least one of its `keywords`. The committee abbreviation counts as a whole word in its own casing (`SfU`, also `2023/24:SfU12`; not `sfu`, and `SoU` is not found in `SOU 2023:12`), or by its full name in any casing or inflection (`Socialförsäkringsutskottet`, `socialförsäkringsutskottets`); keywords match case-insensitively. If the promise has neither, reasoning must be at least 30 characters                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `unfulfilled`, `abandoned`                                 | None beyond non-empty reasoning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `expired`                                                  | None beyond non-empty reasoning and `assessedBy: 'ai'` (it is a sweep result, not a finding from documents)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

The `no_evidence` check is pragmatic: it cannot verify that a search really happened, only that one is recorded with a date and a search target.

#### Rules for setting a verdict from evidence

These are the working rules for the model that sets verdicts. `checkVerdictEvidence` enforces the evidence floors above; the rest is policy that the reasoning has to be consistent with. One verdict value per promise: there are no combination values such as "partially fulfilled / rest in progress". The reasoning says what the listed documents cover. It does not name what they leave out (`tools/lib/write-reasoning.ts`): the writer sees only short notes, and such claims have proved wrong.

- **How the law is found.** A law is never searched for by title. It is reached through a proposition that is already evidence on the promise: the SFS register lists the Förarbeten of every law (`Prop. <rm>:<nr>`), and `ingest-sfs` records which laws cite which proposition (`docs/riksdag-api.md`, "SFS register"). The SFS judge then labels how much of the promise each law delivers (`full`, `partial`, `weaker`, `none`; `docs/riksdag-linking.md`). Only `legislative` promises are considered; skrivelser are excluded, and a budget proposition counts (as decided and as pending) only when one of its laws has a non-`none` judgement for the promise, and `none` laws and laws with no in-force date are not added as evidence. **A law counts once it is issued (utfärdad), whether or not it is in force yet** (decision by Andreas, `hemsida-d8i.8`): the government's part is done when the law is adopted, so a law that applies only from e.g. 2027-01-01 can make a promise `fulfilled` or `partially_fulfilled`. `checkVerdictEvidence` only requires an `sfs` entry; the in-force date is on the entry, and the reasoning must state it (future tense, "träder i kraft", for a date still ahead; never "trädde i kraft"). A law with no known in-force date gets no `sfs` entry, as before.
- **`in_progress`**: at least one dir, sou, ds or prop is linked and no issued law is linked yet. It also applies when a law exists but work is pending: another linked proposition with no (dated) law, or a linked dir, sou or ds dated after the newest proposition that has a law. That pending rule applies only while the term runs: once it has ended, nothing is pending (see "Term-end finalisation" below). A `full` judged below `high` confidence is unconfirmed: when it is the only law evidence the promise stays `in_progress` with the sfs entry attached (next to a `partial` or `weaker` law the result is `partially_fulfilled`). A proposition whose only laws have no in-force date counts as having no law. A betänkande alone only rejects motions and is not enough.
- **Budget-bill chapters are not enough for `in_progress` on their own** (`hemsida-1ds7`): on a live run of the Riksdag incremental pipeline, about 19 of 45 promotions rested on nothing but one or more appropriation chapters of that year's budget bill (`Prop. <rm>:1`) as their only evidence, and most such chapters simply continue funding that was already there rather than showing new government action; a further 3 counted a budget cut as progress on a nature-protection promise, which the judge had labelled `match`/`partial` on topic alone, without weighing direction against what the promise asks for. Every utgiftsområde chapter of the same bill shares the designation `Prop. <rm>:1` but is its own `dok_id`/evidence entry, so `checkVerdictEvidence` counts _entries that are not a budget-bill chapter_, not entries overall: linking two or more chapters of the same bill (or one chapter plus an unrelated `bet`/`mot`/`sfs` entry) still does not qualify `in_progress` (code-reviewer round 1 on this bead caught the entry-counting version of this rule missing exactly that case). It rejects `in_progress` when the only `dir`/`sou`/`ds`/`prop` evidence is one or more such chapters (any promise type except `budget`, whose own rule below anchors on exactly this kind of proposition), and `apply-links.ts`'s `hasPlanning` needs at least one other supporting planning document (dir, sou, ds or a non-budget-bill prop) alongside it; the budget-bill chapter(s) still become evidence next to it, and still count toward the SFS step if one of their laws delivers the promise. A budget-bill chapter that delivers a law can satisfy `hasPlanning` on its own that way, but the SFS step can still land on `in_progress` for that same law (full below high confidence, or no in-force date yet); with no other planning document backing it, `apply-links.ts` falls back to `unassessed` there too instead of writing a verdict the schema rule above would reject (code-reviewer round 3). A promise left `unassessed` with only a budget-bill chapter as evidence this way is NOT frozen: `apply-links.ts`'s "already hand-curated" guard (the one that otherwise leaves an `unassessed` promise with existing dir/sou/ds/prop evidence alone) excludes a budget-bill chapter from counting as that signal, so a later run that finds a real dir/sou/ds/prop still attaches it and can promote the promise normally (code-reviewer round 4; without this, all of the reverts below would have been stuck `unassessed` forever). The link-judge instructions (`tools/link-configs/*.json`) were updated to ask the model to compare the appropriation's direction (new or increased funding vs. continuing or decreased funding) against what the promise asks for, rather than judging a budget chapter on topic alone.
- **`fulfilled`**: nothing pending, a law judged `full` at `high` confidence is linked, no linked law is judged `weaker`, and no judged law is undated (an undated law on the same proposition blocks it; a law with a future in-force date does not). Only for a commitment delivered by a law; budget promises use the budget verdict rule below instead of a law.
- **`partially_fulfilled`**: nothing pending and at least one of these holds: a linked law is judged `partial` or `weaker`, or a high-confidence `full` is blocked from `fulfilled` (a `weaker` law is linked, or another judged law has no in-force date). A lone `full` below `high` confidence does not qualify (`in_progress`).
- **Laws without a proposition.** A law adopted on a committee initiative (a betänkande with no proposition) counts like any other issued law; it is not found by the proposition index, so it is added by hand as an `sfs` evidence entry with a `tools/sfs-overrides.json` entry that records why (decision in `hemsida-dl5.12`, SFS 2024:238).
- **Wrong Förarbeten.** When the register (and the SFS print) cite the wrong proposition for a law, `tools/sfs-prop-corrections.json` (`"sfs-YYYY-N": { prop, reason }`) makes the law reachable from the proposition its betänkande actually decided as well; apply-links reads it on every run (first case SFS 2021:747, cited as Prop. 2020/21:181 but decided with Prop. 2020/21:180 in Bet. 2020/21:MJU23). To find candidates, `ingest-sfs` ends with (and `node --experimental-strip-types tools/check-sfs-bets.ts [--term T] [--no-corrections]` prints offline) the laws whose deciding betänkande, read from its cached text's `behandlar` references, treats none of the cited propositions; it only warns, and a listed law still needs the betänkande read before a correction is added.
- **Overrides.** The judge's lone `full` is not fully reliable, so `tools/sfs-overrides.json` can replace the label for a promise/law pair before any rule runs. The rules above are implemented in `tools/lib/apply-links.ts` (tested); that file's header comment is the authoritative statement.
- **Inquiry promises** (`type: inquiry`, "utreda X"; decision by Andreas, `hemsida-02a`): met once the government has appointed the inquiry, so no law is looked for. `fulfilled` when a linked kommittédirektiv (`dir`) is judged `match` at `high` confidence (it sets up the whole inquiry the promise asks for), `partially_fulfilled` when a directive is judged `partial` at `high` confidence, otherwise `in_progress`. A directive read by hand but judged below `high` gets a recorded entry in `tools/dir-overrides.json` (one per promise and directive, with reason; `docs/sfs-verdict-review.md`, "Hand-confirmed directives", `hemsida-4m4a`) that counts as a `high` judgement with the recorded relevance. A later SOU, Ds or proposition is shown as evidence and never blocks or changes the verdict (the "newer dir/sou/ds keeps `in_progress`" rule above is for legislative promises only). `checkVerdictEvidence` requires a supporting `dir` entry instead of `sfs` for these promises. The reasoning says that the government appointed the inquiry by directive on its date, and says nothing about laws or absent content (the validator rejects both). A linked SOU is described as its own, unattributed event (a government inquiry delivered a betänkande on its date) rather than as the output of "the" inquiry the linked directive appointed, unless that link is explicitly verified: a shared evidence timeline is not proof, since an SOU can belong to a different, earlier inquiry on the same topic (`hemsida-qgc`: `val2022-m-utreda-straffmyndighetsalder-ungdomsfangelse`'s SOU 2023:44 is actually from Dir. 2021:99, not the Dir. 2023:112 linked to that promise). No committee-designation or directive-text cross-reference exists yet to make that verification automatically (`reasoningJobFlags` always reports the link as unverified), so the validator rejects the causal claim ("utredningen ... lämnade sitt betänkande", including compound "del-/slutbetänkande" and an adverb between the auxiliary and the verb, e.g. "har därefter lämnat") until one does — a regex match on known phrasings of the claim, not an exhaustive paraphrase detector.
  - **Late directive** (decision by Andreas 2026-12-26, `hemsida-720`): a promise that names a time for the inquiry ("våren 2023") whose directive came later is not downgraded: the verdict follows the directive as above. The reasoning states the promised time and that the directive came later (as for `tido-stimulera-frivillig-aterundvandring-utredning` and `tido-utred-omvandling-befintliga-permanenta-uppehallstillstand`, promised for spring 2023, directives from October 2023). The promise data has no deadline field, so lateness is not detected by a tool; whoever writes or reviews the verdict compares the promise text with the directive date.
  - **Opposition-only inquiry promises** (decision by Andreas 2026-12-26, `hemsida-89cr`): an opposition party cannot appoint an inquiry, so its promise is judged on its own act, as an opposition-only `budget` promise is (see "Opposition promises" under the budget rule): a `mot` evidence entry, the party's own motion with a yrkande asking for the inquiry (for example Mot. 2022/23:2112 yrkande 4 for `val2022-s-oversyn-av-elprisomradena`). It qualifies `in_progress` and `partially_fulfilled`, and `fulfilled` when the entry has `relevance: full` (the motion asks for the whole inquiry the promise names; `checkVerdictEvidence`). `fulfilled` then means the party proposed it, not that an inquiry was appointed, and the reasoning says that riksdagen rejected the motion (or adopted a tillkännagivande on it, which is shown as the `bet` entry). A directive the government issued on the topic still counts as for any inquiry promise; one from before the term (for example the Utjämningskommittén, Dir. 2022:36) falls under "Delivered before the term started". `apply-links` does not read motions: an inquiry promise with a supporting `mot` entry and an `in_progress`, `partially_fulfilled` or `fulfilled` verdict is kept as is (`unreproducible_verdict`), so a later directive on it has to be added by hand.
- **Out of scope for the law step**: `outcome`, `budget`, `other_action` and `vague` promises never get `fulfilled` or `partially_fulfilled` from `apply-links`.
- **Other-action promises** (`type: other_action`; decision by Andreas, `hemsida-zla`): most stay `unassessed` (the act is a regeringsbeslut that leaves no Riksdag document, `docs/other-action-promises.md`). Where the act promised is itself a Riksdag-handled document, that document makes the promise `fulfilled`: a treaty accession approved by a Riksdag betänkande (`bet`, e.g. Sveriges anslutning till Nato) or a national strategy delivered to the Riksdag as a regeringsskrivelse (`skr`). The entry must have `relevance: full` (judged by the usual rules: the document is the act, not a step towards it), and `checkVerdictEvidence` enforces kind and relevance for `fulfilled` only. There is no `partially_fulfilled` through `bet` or `skr`; a document that covers part of the promise stays `partial` and the verdict stays `in_progress` (via a `dir`, `sou`, `ds` or `prop`) or `unassessed`. `skr` never qualifies `in_progress`, and the route is closed to every other promise type. `apply-links` does not set it and does not overwrite it (a `fulfilled` verdict on a promise type it cannot reproduce is kept); the evidence is added and the verdict set by hand, one PR per run.
- **Outcome promises (update, `hemsida-dl5.15`):** with the `statistic` evidence kind (see "Statistic evidence") an outcome promise with a government or support party can be settled from a measured series plus action evidence; where no series answers it, it stays `unassessed` with a stated reason. An opposition-only outcome promise is `not_assessable` unless the party itself acted, because statistics measure what the government delivered. The paragraph below is the original reasoning from before the statistic path existed.
- **Outcome promises stayed `unassessed` at first** (`hemsida-dl5.2`). The model has no outcome-data path yet: the evidence kinds are Riksdag documents and `checkVerdictEvidence` only knows laws and directives, so nothing can show that a measured result (police numbers, charging stations, queue times, emissions) was reached. A law, budget or inquiry on the same topic proves action, not the outcome, and a verdict from it would be a guess. The 59 unassessed `outcome` promises of 2022-2026 are therefore left unassessed until the outcome epic (`hemsida-50r`, SCB/BRÅ/ESV statistics) provides a data source; the ones that remain are handled by the term-end sweep (`expired`) or an individual assessment. Do not set `in_progress` or `no_evidence` on them from Riksdag documents alone. The 8 outcome promises that were already `in_progress` before this bead fall under the same reasoning: their verdict rests on action, not on a measured result, and the term-end sweep, an individual assessment or the outcome epic revisits them. `apply-links.ts`'s `hasPlanning` enforces this directly (`hemsida-1ds7`): it is always `false` for a `type: outcome` promise, so the tool never promotes one to `in_progress` from a dir, sou, ds or prop alone, no matter how the documents are judged; a rerun on an already-`in_progress` outcome promise this tool set earlier falls back to `unassessed` instead.
- **`broken`**: needs an explicit contrary act, such as a vote against the promise or a law that does the opposite. A betänkande that rejects motions about the topic, a document that works against the promise (`motverkar`, below) without being such an act or part of a promise being undelivered is not enough. A `contradicts` entry backs `broken` in three cases only: a law (`sfs`) that does the opposite of a promise with a government or support party, an opposition party's own budget motion rejecting the funding for its own promise (see "Opposition promises"), and the act a negative promise ruled out (see "Negative promises"). Never set automatically from judge labels.
- **Negative promises** (`negative: true`; decision by Andreas 2026-12-26, `hemsida-pc2f`): a promise not to do something ("Regeringen kommer inte att driva eller arbeta vidare med förslag om vinstförbud", "inte höja skatten"). Delivering it means not acting, so there is no document that fulfils it, and the act that breaks it is the very act it ruled out, which the judge naturally tags `contradicts` (a directive that tasks an inquiry with the forbidden proposal, a proposition or a law that does it). On a negative promise, and only there, such a `contradicts` entry can back `broken`, whatever its kind, when the promise has a government or support party; for an opposition-only negative promise only the party's own `mot` counts (government acts never break an opposition promise). The entry must be the ruled-out act itself, judged from its text, and the reasoning cites its designation (`checkVerdictEvidence`). A document that merely works in the same direction (a betänkande rejecting motions, an SOU nobody acted on) is not that act. The entry still qualifies nothing else, and the site lets it fill its stage in the timeline once the promise is `broken`. `negative` is set by hand on the promise file (first case `januari-inga-vinstbegransningar-i-valfarden`); a promise without the flag keeps the ordinary rule. `fulfilled` stays out of reach for a negative promise (it needs an `sfs` entry), so one that was kept still ends `expired` at the term-end sweep or stays `in_progress`.
- **Delivered before the term started** (decision by Andreas 2026-12-26, `hemsida-ln5n`): a promise whose act was already done before the term began (for example a manifesto promise to raise a penalty that a law raised before the election, `val2026-sd-hoj-straffen-for-att-anstalla-illegal-arbetskraft`) gets no verdict value or site marker of its own. It gets the same verdict the rules above give for the evidence on it, as if the act had come during the term, and the reasoning says that the act came before the term began, with its date. A delivering law that predates the term is usually not reached through the term's own propositions and SFS index, so it is added by hand as `sfs` evidence with the reasoning that the hand-added entry needs, like a law without a proposition. A planning document from before the term (a directive the previous government issued) counts as before.
- **`no_evidence`**: only after an exhaustive search over a fully ingested term, with the reasoning stating when and what was searched. Never set from a partial backfill.
- **`unfulfilled`, `abandoned`**: never set by the term-end sweep. Only an individual assessment sets them: `unfulfilled` when a specific act was due within the term and clearly did not happen, `abandoned` when the promise was explicitly withdrawn; the reasoning must name that act or withdrawal. `apply-links` never recomputes an `unfulfilled`, `abandoned` or `broken` verdict (it cannot reproduce one), so a later link run keeps it.
- **`expired` ("Löpt ut")** (decision by Andreas, `hemsida-0tp`; `hemsida-b8um`): only the term-end sweep sets it, never a normal assessment, and `apply-links` does not touch it (except `--reopen-expired`, below). The sweep converts `unassessed` promises (existing reason kept) and `in_progress` ones whose only evidence is planning documents (dir/sou/ds, no law); promises with a law stay on the fulfilled / partially_fulfilled rules. It needs reasoning and `assessedBy: 'ai'` but no evidence, and it says the term ended without a decisive verdict, not that the promise failed. Reconciliation with `unfulfilled`: `unfulfilled` is reserved for a specific act that was due within the term and was not carried out (a positive finding); `expired` makes no such claim. The site shows the notice "Mandatperioden löpte ut utan avgörande bedömning" above the reasoning and does not count `expired` as an assessed promise. `apply-links` skips `expired` promises by default, so late evidence does not change them. The one exception is `apply-links --reopen-expired` (`hemsida-nha5`), for a law found only after the sweep (a budget-bill law or a law of a proposition no promise linked, `docs/riksdag-linking.md`, "Laws outside linked propositions"): the promise is recomputed from the verdict the sweep replaced (the last history entry, `preExpiryVerdict`) and written only when the result is `fulfilled` or `partially_fulfilled`; any other result leaves it `expired`. The `expired` verdict is kept as the latest history entry (`rebaseVerdict` against the base ref). Revisit this for 2026-2030. After the sweep, `unassessed` again means "not yet judged" (for the 2026-2030 term).
- **Term-end sweep tool** (`tools/term-end-sweep.ts`, `tools/lib/term-end-sweep.ts`, `hemsida-0tp`): the dry run (default) writes `tools/out/term-end-sweep-<term>.md` and `.json` and changes nothing. `unassessed` -> `expired`; `in_progress` is split by evidence: it qualifies for `partially_fulfilled` or `fulfilled` under the normal rules (tested by validating the promise with that verdict against `promiseSchema`) -> only flagged for the rule check; Riksdag evidence only of kind dir/sou/ds (no law, no other evidence path) -> `expired`; nothing pending and nothing delivered in the term -> `expired` (`expire_not_delivered`, "Term-end finalisation"); the rest (prop only, bet only, statistic-backed) is listed as "keep, needs a decision". `unfulfilled` is never set by the tool. The report flags expired promises whose reasoning would read as failure-implying (failure wording or an absence claim). `--apply` is a separate flag: it takes the history from the base ref (`--base`, default `origin/main`), appends the previous verdict object, sets `assessedBy: ai`, leaves the reasoning untouched (the promise page already shows the "term ended" notice; an empty one gets a fallback sentence) and keeps the file's key order. **Outside-law check** (`hemsida-vju3`, widened in `hemsida-sxt4.29`): a legislative promise about to expire must have no unjudged law pair of three kinds: the ordinary pairs of its linked propositions, the related pairs of `judge-sfs --related-laws` (laws of its own betänkanden/propositions and of sibling promises, `docs/riksdag-linking.md`), and any keyword candidate from `judge-sfs --outside-laws all-outside` (or, with `--law-scope all`, from every law of the term) (`docs/riksdag-linking.md`, "Laws outside linked propositions"; default `--min-hits`) that no sfs-judge run under `tools/out/sfs-judge-runs` has judged (fake-judge runs do not count). The dry run lists such pairs; `--apply` refuses while there are any, and also while the check cannot be completed (no `sfs-store` or `riksdag-store`, or a law in scope without text in `tools/out/sfs-text`; an act from before the term is never in scope, `docs/riksdag-linking.md`), unless `--allow-unjudged-laws`. A judged pair blocks too when its judgement (the latest full-model run's, a Haiku screen only when nothing else judged it; `tools/sfs-overrides.json` wins) is `full`, `partial` or `weaker` and the promise does not carry the law as `sfs` evidence yet: the law may deliver the promise, so run `apply-links` with the judging run first (or set the pair in `tools/sfs-overrides.json`). `--allow-unjudged-laws` never lets such a pair through (`hemsida-7lus`). `--apply` also refuses on a term that has not ended by `--date` (`termHasEnded`); the dry run then marks its report as a preview. The report lists failure-implying reasons for rewrite, and `--apply` refuses while any remain unless `--allow-failure-wording`. The report also lists expired-group promises that carry a `contradicts` entry. It is run only after the user has reviewed the dry-run report. `--id-prefix` limits the whole run, report and `--apply` alike, to promises whose id starts with it.
- **Term-end finalisation** (decision by Andreas 2026-12-26, `hemsida-7lus`): once a term has ended, "Pågår" no longer means work under way, so a delivered promise must not keep it and the rest expire. A term has ended from 1 October of its election year (`termHasEnded` in `tools/lib/apply-links.ts`; the same boundary as `decidedAfterTerm`, the riksmöte the next Riksdag decides in). (a) **Law-backed promises**: on an ended term, a later dir, sou or ds and another linked proposition with no (dated) law no longer hold a law-backed promise at `in_progress`; the `fulfilled` and `partially_fulfilled` rules above decide from the laws issued in the term. A lone `full` below `high` confidence is still unconfirmed and stays `in_progress` until it is confirmed (`tools/sfs-overrides.json`). `apply-links` applies this by itself for any promise of an ended term. (b) **A betänkande without a linked bill no longer blocks expiry**: an `in_progress` legislative or other_action promise with no linked proposition (its betänkande only rejected motions or carried a tillkännagivande) expires like a planning-only one. (c) **A bill decided in the term without a delivering law**: a legislative promise whose linked propositions all enacted laws in the term (none judged to deliver the promise, every pair judged, see the outside-law check) expires; so does one whose proposition changes no law, when a betänkande of the term that handles it (its own `behandlar` reference) is evidence too, has a recorded decision (`rdbeslut`) and adopts nothing as vilande. A lawless proposition that is judged `full`, or decided by a betänkande judged `full`, may have delivered the promise without a law: it is not expired but kept as a retype or rule-check candidate. (d) **Decided after the term or vilande stays `in_progress`**, for a promise with no law issued in the term (once a law is issued, (a) decides instead): a linked proposition whose laws were decided by the next Riksdag (a bill decided after the election), whose laws have no in-force date yet, or a lawless proposition with no recorded deciding betänkande of the term keeps the promise `in_progress`; so does a betänkande on the promise that adopts a bill as vilande (a constitutional amendment's first reading, "antar som vilande", or a vilandeförklaring), since the next Riksdag takes the final decision. That is still true at the end of the term. (e) An `other_action` promise whose linked proposition enacted laws is not expired: it may have been delivered by law, which only a `legislative` promise is judged on, so it is a retype candidate (retype to `legislative`, then the SFS step) and stays `in_progress` until then. Inquiry, budget and outcome promises and promises with statistic or budget evidence are outside (b)-(e) and keep their own rules. The term-end sweep implements (b)-(e) as the `expire_not_delivered` action, using the term's SFS store (`tools/out/sfs-store/<term>.json`) to tell an enacted proposition from a late one (without the store it proposes none) and the cached XML of the betänkanden on the promise (`tools/out/riksdag-text/<dok_id>.xml`) for what they decided and whether as vilande (a missing XML leaves a lawless bill open); it lists (d), (e) and the lawless deliveries of (c) as kept, needs a decision. (b) and (c) rest on the outside-law check too: a betänkande can decide a government bill that is not linked on the promise, so a related law judged to deliver the promise blocks `--apply` until `apply-links` has added it.
- **Prefer `unassessed` over a guess.**
- **Reasoning** is plain Swedish for a reader, not a list of designations. It describes what the documents show in words (who proposed what, when, and whether riksdagen decided). It makes no claim about what does not exist beyond the listed documents ("no decision found"), and it does not mention AI (except as the subject, when the promise or its documents are about AI, `hemsida-nrpw`; never as its own author) or that more documents may exist. The one exception (`hemsida-5n3`): a dedicated completeness marker, `src/data/<term>/reasoning-completeness.json` (`tools/lib/reasoning-completeness.ts`) — deliberately NOT the `riksdag-<term>` entry in `src/data/freshness.json`, which `ingest-riksdag.ts` advances the moment ingestion alone finishes, with no guarantee link-pairs/judge-sfs ever judged anything through it (code review round 1 found a real bootstrap run, PR #319, that set it from ingestion alone). `tools/riksdag-incremental.ts` advances this marker itself, one run at a time, only once that run's own link-pairs/judge-sfs steps survived AND its hold-back/revert check (`shouldHoldBackWatermark`) did not roll the freshness watermark back, and only in lockstep with the watermark it started from (`canAdvanceCompleteness`) — a gap (a term never seeded, or one that fell behind for any reason) is never silently bridged. "Searched and linked" means Jev scoring plus top-k/threshold link judging through that date (`docs/riksdag-linking.md`), not a literal document-by-document check of the whole historical register — the model's own wording ("har hittats") is honest about that scope. `tools/write-reasoning.ts` passes the marker's date into the prompt as `completeThrough` (via `--complete-through`, or read from the marker file directly for a standalone run — never from `freshness.json`), and the text may then say that no decision has been found in the Riksdag register through that date, using that exact phrasing and date (`completenessInstructions`/`reasoningProblems`'s `completeThrough` gate in `tools/lib/write-reasoning.ts`). This is computed only for the non-submission CLI path; the user-submission path never claims completeness.
- **Deciding betänkande.** The betänkande that decided a linked proposition (from its own `behandlar` references) is added as evidence next to the proposition, except for budget propositions and bills with many deciding betänkanden.

#### Budget verdict rule

Decided in `hemsida-dl5.6` (user decisions 2026-11-23). It lets ESV data qualify a verdict for a promise of `type: budget`; the spike behind it is `docs/budget-promises.md`.

- **Nominal figures decide.** The comparison is the NOMINAL change of the anslag between the baseline and the end year, as the Riksdag votes it. Real (KPI-deflated) figures are context for the reasoning and the promise page and never qualify or block a verdict. This supersedes the spike's "a rise counts only if real rises" (and settles its inconsistency between the two places that stated it: a nominal-only rise now supports the verdict). `src/lib/budget/promise-comparison.ts` (`compareAnslag`, `compareAnslagFromData`) computes the nominal change, its direction and the real figure as context from `src/data/budget/expenditure.json`.
- **Conventions.** Baseline is the 2022 outcome (`utfall`), the last full year before the first budget of the term; the end year is 2025, the latest ESV outcome year. A different baseline (one-offs, discontinued anslag) is stated in `baselineNote`. Reasoning gives both nominal amounts and the nominal change; it may add the real change as context.
- **Tiers.** `outcome` (what was spent) can support `partially_fulfilled` and `fulfilled`; `ceiling` (what the Riksdag voted) only `in_progress`. Stated intention (`figures`, `prop_text` promises) never qualifies. An entry without `tier` never qualifies.
- **Anchor required.** The promise must also carry a `prop` or `bet` that introduces or changes the money: an anslag name does not show whose decision it was. Enforced by `checkVerdictEvidence`.
- **Enforced floors.** For a `budget` promise with at least one party in `government` or `support`: `in_progress` accepts a tiered budget entry plus `prop`/`bet` (besides the usual `dir`/`sou`/`ds`/`prop`); `partially_fulfilled` needs an `outcome` entry plus `prop`/`bet`; `fulfilled` additionally needs that outcome entry to have `relevance: full`. An `sfs` entry still qualifies as before.
- **Policy, not enforced by the schema.** The schema only checks that the entries exist; it does not know the promised direction. A falling outcome must therefore not back `fulfilled` for an "öka" promise, and `broken` and `unfulfilled` are never set from ESV budget data (an opposition party's own contrary motion is a different thing, see "Opposition promises"). Reviewers of budget verdict PRs (dl5.7) must check the nominal direction against the promise.
- **Policy (not enforced).** `fulfilled` when the nominal change goes in the promised direction for all of the promised anslag and the entry covers the whole promise; `partially_fulfilled` when it covers only part (several anslag, one of them moving the other way, or `relevance: partial`). A nominal move against the promise is not `fulfilled`. It is not set as `broken` either, which needs an explicit contrary act (for an opposition-only promise a `contradicts` mot entry), nor as `unfulfilled`, which is an individual assessment only (see above). Leave the verdict unset. Prefer `unassessed` when the anslag does not match the promise's scope.
- **Mixed promises.** A promise with both a government or support party and an opposition party has one verdict and uses budget evidence for it (none exists yet).
- **Opposition promises.** This paragraph is about `budget` promises. A `legislative` promise by an opposition party is judged like any other: a law that the government and Riksdag passed on its topic counts (as for `val2022-c-kriminalisera-*`), and the reasoning says who proposed it. A `budget` promise whose parties are all in `opposition` is judged only on what that party itself did to make it happen (a motion, its own budget alternative, a vote against its own promise), with the usual evidence kinds; ESV data measures the government's budget and is never used against them. With no such act the verdict is `not_assessable`. The schema enforces the first half (budget evidence never qualifies an opposition-only promise); the `not_assessable` choice is policy. The party's own act is a `mot` evidence entry (its motion or budget alternative, e.g. Mot. 2024/25:3125 for S in Bet. 2024/25:TU1): for an opposition-only `budget` promise it qualifies `in_progress` and `partially_fulfilled`, and `fulfilled` when the entry has `relevance: full` (`checkVerdictEvidence`). The reasoning gives the nominal figures the motion proposes relative to the government's proposal, says that riksdagen rejected them, and never uses ESV outcome data. For an opposition promise `fulfilled` means the party proposed all of it (not that anything was decided or delivered); `partially_fulfilled` means it proposed part of it. A motion that does not cover the promise's money is not linked; without one the verdict is `not_assessable`.

  **Contrary act (`broken`).** The party's own motion can also work against its own promise. `broken` on an opposition-only `budget` promise is set when a `mot` entry with `relevance: contradicts` shows that the party's own budget motion rejects or cuts the government's targeted money for the very topic of the promise (verified in the motion text: a table line or a yrkande that removes the funding, with the reason the motion gives) and the motion does not provide equivalent funding for the promise's measure. It is the party's own act, not ESV data, so it does not conflict with the budget rule further down that `broken` is never set from ESV budget data. `checkVerdictEvidence` enforces the evidence: for an opposition-only budget promise `broken` needs a `mot` entry with `relevance: contradicts` and reasoning that cites that motion's designation, and a vote or a cited document does not stand in for it. Other promise types keep the old rule. The reasoning names the motion, the table line or yrkande, the year and the betänkande that rejected the motion, and discloses what the party's other motions did for the topic in the other years.

  What does not qualify: (1) money moved into a broader sector grant that the motion says covers the topic (for example a general "Sektorsbidrag till skolan och förskolan" replacing earlier targeted grants), and (2) a cut whose direction or topic match is uncertain. In those cases the verdict stays `not_assessable` or `unassessed` (or `partially_fulfilled` if other motions propose part of the promise), and the reasoning discloses the cut and the sector grant.

  **When the years conflict.** A contrary act in one year does not cancel proposals in another. If the party's own motions never propose the promise's measure in any year, the contrary act decides: `broken` (the cut stands even if later motions are silent, since later silence is not support). If a motion in another year proposes (part of) the measure, the verdict follows the proposals: `partially_fulfilled`, with the contrary motion linked as `contradicts` and the cut disclosed in the reasoning. An earlier contrary act is not weighed against a later proposal to reach `broken`.

#### Compound promises

A promise is split into one promise per commitment when the agreement text lists the parts as separate commitments that can be delivered independently, so each part can have its own verdict and `partially_fulfilled` is reserved for one commitment delivered in a weaker form. A package with a single goal (for example one review with three aims) stays one promise. The test is the agreement text, not the number of "och" in the title. Split promises share the same `source.page`, each carries its own quote, and evidence is linked again per part.

#### Documents that work against a promise ("Motverkar")

A document that works against a promise (the judge label `contradicts`) is stored as Riksdag evidence with `relevance: contradicts` and shown in the timeline with the label "Motverkar" (distinct colour, dashed outline). It never counts toward a verdict: `checkVerdictEvidence` ignores it, so it cannot qualify `in_progress` or `fulfilled`, and it cannot qualify `broken` except as an opposition party's own contrary `mot` entry on its own opposition-only budget promise ("Opposition promises"), or as the cited law (`sfs`) that does the opposite of a promise with a government or support party, or as the cited act a negative promise ruled out ("Negative promises"), and it does not fill a pipeline stage in the timeline (except that law (`sfs`) on a `broken` promise, which fills the law stage, and any contradicting entry on a `broken` negative promise). `apply-links` writes it on any eligible promise, but a promise whose only evidence works against it stays `unassessed`.

**Government acts never break an opposition-only promise.** A government act or law that does the opposite of a promise made only by opposition parties (any type) does not make it `broken`. Such a promise is judged on the party's own acts (its vote, reservation or motion). The contradicting document is shown as "Motverkar" and described in the reasoning.

### Evidence

A reference to an official document that bears on the promise.

| Field         | Type           | Notes                                                                                                                                                                                                                                      |
| ------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `kind`        | enum           | `dir` (kommittédirektiv), `sou`, `ds`, `prop`, `bet` (betänkande/riksdagsbeslut), `sfs`, `mot` (motion, mainly for opposition promises), `skr` (regeringens skrivelse, only added by hand; shown in the proposition stage of the timeline) |
| `dok_id`      | string         | Riksdag document ID, the stable key                                                                                                                                                                                                        |
| `designation` | string         | Human-readable reference, e.g. `Prop. 2022/23:45`, `SFS 2023:123`                                                                                                                                                                          |
| `title`       | string         | Document title (Swedish, as published)                                                                                                                                                                                                     |
| `date`        | ISO date       | Publication or decision date                                                                                                                                                                                                               |
| `url`         | URL            | Link to the document                                                                                                                                                                                                                       |
| `relevance`   | enum           | `full` (addresses the whole promise), `partial` (one part of it) or `contradicts` (works against it, "Motverkar", see above)                                                                                                               |
| `note`        | string \| null | Optional Swedish note, e.g. what part is covered or what was watered down                                                                                                                                                                  |
| `votes`       | object?        | For `bet` only: the parties' positions on the decision vote (see "Votes on bet evidence"). party → `yes` / `no` / `abstain` / `absent`                                                                                                     |
| `figures`     | array?         | For `bet` and `prop` only: prose budget intentions found in the text, see "Evidence figures" below                                                                                                                                         |

For `kind: sfs` (a law) the schema also checks the shape: `dok_id` is `sfs-<YYYY>-<N>` (e.g. `sfs-2025-625`), `designation` is `SFS <YYYY>:<N>` and must equal what the `dok_id` says, so the two cannot drift. `title` is the law's title (the SFS register's Rubrik), `date` is the **in-force date** (Ikraft; the earliest when several), not the publication date, and `url` is the official page `https://svenskforfattningssamling.se/doc/<YYYY><N>.html`. `relevance` says whether the law covers the whole promise (`full`) or part of it (`partial`), with the gap in `note`. Amendment acts count too ("Lag (2025:625) om ändring i ...").

The **stage** shown on the site comes from the latest evidence `kind` (dir → sou/ds → prop → bet → sfs), so it isn't stored separately.

#### Agreement evidence

A second evidence kind, `agreement`, records how a government agreement (Tidöavtalet, later the 2026–2030 agreement) treated a promise made elsewhere, typically a party's election manifesto. It is a separate branch of the evidence union (discriminated on `kind`): it has none of the Riksdag fields above (`dok_id`, `designation`, `title`, `url`, `relevance`, `votes`), so code that reads those must narrow on `kind` first.

| Field      | Type           | Notes                                                                                            |
| ---------- | -------------- | ------------------------------------------------------------------------------------------------ |
| `kind`     | `agreement`    |                                                                                                  |
| `source`   | slug           | Id of the agreement's source file in `src/data/sources/` (kind `government_agreement`)           |
| `date`     | ISO date       | The agreement's date                                                                             |
| `promises` | slug[]         | Ids of the agreement's promise files that correspond to this one; empty only for `not_addressed` |
| `outcome`  | enum           | How the agreement treated the promise (below)                                                    |
| `note`     | string \| null | Optional Swedish note                                                                            |

| Outcome         | Swedish label    | Meaning                                                                                                  |
| --------------- | ---------------- | -------------------------------------------------------------------------------------------------------- |
| `included`      | Med i avtalet    | The agreement contains the promise                                                                       |
| `weakened`      | Urvattnat        | The agreement contains a weaker version                                                                  |
| `strengthened`  | Skärpt           | The agreement goes further than the promise                                                              |
| `contradicted`  | Motsägs          | The agreement says the opposite                                                                          |
| `not_addressed` | Saknas i avtalet | The agreement does not mention it (this also covers "negotiated away", which the text alone cannot show) |

Rules:

- **The outcome is not a verdict.** It describes the agreement text and never sets or implies the verdict, which stays a separate call. Agreement evidence alone is never enough for `in_progress` or `fulfilled` (to be enforced with the other evidence-to-verdict constraints in `hemsida-bzj.7`).
- **Agreement is not a pipeline stage.** Stage derivation (dir → sou/ds → prop → bet → sfs) ignores it.
- **References, not copies.** `promises` holds ids only. Riksdag evidence of the linked Tidö promises is not copied onto the manifesto promise; the site shows the linked promise's timeline inline.
- **Schema checks:** `promises` is empty if and only if the outcome is `not_addressed`, and a promise has at most one agreement entry per `source`. A data test checks that every id in `promises` is a promise file in the same term and that `source` is a `government_agreement` source file.

#### Budget evidence

A third evidence kind, `budget`, records a before/after comparison of one anslag (appropriation line) for promises about money. Like `agreement` it is its own branch of the union, strict, and has none of the Riksdag fields.

| Field            | Type              | Notes                                                                                                                                            |
| ---------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `kind`           | `budget`          |                                                                                                                                                  |
| `anslag.kod`     | string            | Restated anslag code as in `src/data/budget/expenditure.json`, with year suffix if discontinued                                                  |
| `anslag.namn`    | string            | Anslag name in that release, so a reader (and the data test) can see what the code meant                                                         |
| `anslag.release` | integer           | Last year of the ESV release the code was read from (`meta.years` max, e.g. 2025)                                                                |
| `years`          | `{from, to}`      | Years compared, `from` < `to`, within the data range                                                                                             |
| `amounts`        | `{before, after}` | mn kr, nominal (as in the budget data, not inflation adjusted); `before` is the `from` year, `after` the `to` year                               |
| `tier`           | enum?             | `ceiling` (voted appropriation, `budget` plus `andrad`) or `outcome` (ESV `utfall`). Optional; an entry without a tier never qualifies a verdict |
| `baselineNote`   | string?           | Swedish note on the baseline when it is not the 2022 outcome (one-offs such as covid or elpris money, discontinued anslag)                       |
| `date`           | ISO date          | Places the entry on the timeline, e.g. the date of the budget proposition                                                                        |
| `relevance`      | enum              | `full` or `partial`, as for Riksdag evidence                                                                                                     |
| `note`           | string \| null    | Optional Swedish note                                                                                                                            |

Rules:

- **Stable reference.** Anslag codes are only unique within one release of the ESV data (see `docs/budget-data.md`, Gotchas), so the entry stores `kod` plus `release` and not a route slug. A data test (`src/data/budget-links.test.ts`) checks that `kod` exists in the committed data for that release with the same `namn`; when the data is regenerated from a new release, entries must be re-checked and `release` bumped.
- **Verdicts.** An entry qualifies a verdict only through the budget verdict rule below; `broken` and `unfulfilled` are never set from it. It is ignored by stage derivation, like `agreement`.
- **Link to `/budget`.** The anslag page does not exist yet; the link is derived from `kod` at build time once the budget pages land (`hemsida-rn4`), so it is not stored in the data.
- **Rendering.** The detail page timeline shows the anslag name, the years, both amounts and the nominal change in Swedish; entries are ordered by `date` together with the Riksdag documents.

#### Statistic evidence

A fourth evidence kind, `statistic`, records a measured result from an official statistics series for promises about outcomes (`type: outcome`). The design and the worked examples are in `docs/outcome-promises.md`. It is its own strict branch of the union with none of the Riksdag fields, and `isRiksdagEvidence` is false for it. There is no `tier` field: every statistic is a measured result.

| Field           | Type             | Notes                                                                                                              |
| --------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------ |
| `kind`          | `statistic`      |                                                                                                                    |
| `series`        | slug             | Id of a series file in `src/data/<term>/statistics/` (same term as the promise)                                    |
| `baseline`      | `{period, v}`    | Normally 2022; `baselineNote` (Swedish) when it differs                                                            |
| `latest`        | `{period, v}`    | Latest period at the series' `fetched_at`; `latest.period` must be after `baseline.period`                         |
| `target`        | object           | `{type: "threshold", op: "gte"/"lte", value, byYear?}`, `{type: "direction", op: "up"/"down"}` or `{type: "none"}` |
| `relevance`     | `full`/`partial` | `partial` when the series is a proxy or covers only part of the promise                                            |
| `inflationNote` | string?          | Swedish note with the inflation-adjusted change; required (data test) when the series has a `priceBasis`           |
| `date`          | ISO date         | Release date of the latest period, places the entry on the timeline                                                |
| `note`          | string \| null   | Optional Swedish note                                                                                              |

A series file (`statisticSeriesSchema`) holds `id`, `source` (`scb`, `bra`, `migrationsverket`, `skolverket`, `socialstyrelsen`, `energimyndigheten`, `trafikanalys`, `polisen`, `other`), `table`, `selection` (the exact query, so it can be re-run), `label`, `unit`, `frequency`, `fetched_at`, an optional `priceBasis` (`nominal` or `real`) and `values` keyed by period. It is loaded as the `statistics` content collection.

Rules:

- **Data test** (`src/data/statistics-links.test.ts`, `statisticRefProblems` in `src/lib/statistic-evidence.ts`): the series exists in the same term, both periods exist in it and `baseline.v` and `latest.v` equal the file's values.
- **Verdicts, enforced** (`checkVerdictEvidence`): for an `outcome` promise with a government or support party, `partially_fulfilled` needs a `statistic` entry whose series moved from baseline to latest in the direction the target asks for plus a `prop`, `bet` or `sfs` entry that is not `contradicts`; `fulfilled` needs the same with `relevance: full`, the series moved in the promised direction, the target reached at `latest` (threshold level, or a direction target met), and a `byYear` no later than the end of the term. A law alone no longer settles an outcome promise. A statistic shows the result, not the cause, so the reasoning must say that and the action evidence must be there. `in_progress` is unchanged (a statistic alone never sets it).
- **Where allowed.** A `statistic` entry is only valid on a `type: outcome` promise (schema issue otherwise). Period keys are `YYYY`, `YYYY-Qn` or `YYYY-MM`, one format per entry that matches the series' `frequency`; `latest.period` must be the series' newest period (data test). A series whose unit is kr or öre per litre, kWh or kg must set `priceBasis`.
- **Moved means strictly moved.** `latest` must be strictly better than `baseline` in the promised direction, whatever the target. A baseline that already met a threshold counts as moved if the series kept improving (120 to 130 for gte 100), and an unchanged value never counts.
- **Never from a statistic:** `broken` (needs an explicit contrary act) and `unfulfilled` (individual assessment only: a specific act due in the term that clearly did not happen). A series moving against the promise qualifies nothing. Opposition-only promises are never qualified by a statistic.
- **Price series (fuel):** compare nominal against nominal (`priceBasis: nominal`, the entry shows "nominellt") and give the inflation-adjusted change (KPI, `TAB4352` in `macro.json`) in `inflationNote` and in the reasoning, because 2022 was a price spike. The data test fails an entry on a price series without `inflationNote`.
- **Rendering.** The promise page timeline shows the series label, baseline and latest with units, the change, the target and the notes in Swedish, and says that a statistic shows the outcome, not its cause (`StatisticEntry.astro`). Entries are ordered by `date` with the Riksdag documents.

#### Evidence figures and the three tiers

Money can be evidenced at three tiers, and they must not be mixed up:

1. **Binding ceiling**: the anslag appropriation voted by the Riksdag (budget evidence, `src/data/budget`).
2. **Actual outcome**: what was spent, ESV utfall (budget data).
3. **Stated intention**: a prose statement in a bet/prop text such as "För 2026 avsätts 1 000 000 000 kronor för ...". This is the `figures` field on Riksdag evidence.

Each figure: `year`, `amount` (mn kr nominal, like budget evidence), `scope` (the document's own Swedish wording of what the money is for), `tier` (always `intention`), `speaker` (`role` is one of `government`, `committee`, `reservation` or `statement` (see below), plus an optional `party`) and `quote` (the sentence it was read from). Example from bet 2024/25:SoU1: "För 2024 avsattes 1 600 000 000 kronor för förlossningsvård och kvinnors hälsa. För 2025 avsätts motsvarande belopp."

Speaker roles: `government` (the proposition's own wording), `committee` (the committee's own wording), `reservation` (a party's formal reservation, voted on) and `statement` (a party's särskilt yttrande, a statement attached to the betänkande that is not voted on; in budget betänkanden the opposition uses it to abstain from the vote and give its own budget alternative). The text parser's `SpeakerKind` `special_statement` (`tools/lib/eval-summary.ts`) corresponds to `statement`.

Figures are only allowed on `bet` and `prop` (enforced like `votes`) and never qualify a verdict: `checkVerdictEvidence` ignores them.

### Progress lists and analysis

Two optional model-written fields (bead `hemsida-jpgr`; presentation in `docs/design/analys-page.md`). Both are optional and **never backfilled**: a promise without them, which is every promise of an older term and every promise nobody has run the writer on, is valid unchanged and looks as it always has. They are written by `tools/write-analysis.ts` (helpers and checks in `tools/lib/analysis/`) on the local Claude login.

**Staleness.** Both carry `basis`, a 16-hex-digit fingerprint (`evidenceBasis`, `src/schema/basis.ts`) of the verdict value and reasoning, the source reference and each evidence entry (for Riksdag documents only `kind`, `dok_id`, `relevance` and `note`, so filling in votes changes nothing). When the promise changes, the stored basis no longer matches (`isCurrent`) and the site treats the field as absent until it is written again. The schema does not reject a stale field: staleness is a display rule, not a data error.

#### `progress` (Klart / Återstår / Motverkar)

```json
"progress": {
  "basis": "0313fb0121fc2ba9",
  "date": "2026-12-26",
  "by": "ai",
  "model": "claude-sonnet-5-5",
  "done": [],
  "remaining": [{ "text": "En sänkning av elskatten. …", "cites": ["HE0334"] }],
  "against": []
}
```

`done`, `remaining` and `against` hold at most four lines each; a line is `{ text, cites }`. A cite is a Riksdag `dok_id`, `budget:<anslag kod>` or `statistic:<series>` of the promise's own evidence (`progressCiteId`); agreement entries are not citable. `by` is `ai` or `human`; `model` is required for `ai`.

Rules enforced by the schema (`progressIssues`, `src/schema/progress.ts`):

| Verdict                                              | `done`                     | `remaining` | `against` |
| ---------------------------------------------------- | -------------------------- | ----------- | --------- |
| `unassessed`, `no_evidence`, `not_assessable`        | No `progress` field at all |             |           |
| `in_progress`, `unfulfilled`, `abandoned`, `expired` | 0–4                        | 1–4         | 0–4       |
| `partially_fulfilled`                                | 1–4                        | 1–4         | 0–4       |
| `fulfilled`                                          | 1–4                        | empty       | empty     |
| `broken`                                             | 0–4                        | empty       | 1–4       |

- Every cite is one of the promise's own evidence entries. `done` and `against` lines cite at least one; `done` cites only `full`/`partial` evidence, `against` only `contradicts`.
- A line is 20–220 characters, with no time words ("ännu", "än så länge", "hittills", "fortfarande", "inte hunnit", "återstår") and no judging words ("bara", "endast", "enbart", "äntligen", "tyvärr"). The site's heading carries the time (Återstår while the term runs, Inte genomfört after it), so a stored line stays true when the term ends.

Rules enforced by the writer's checks (`tools/lib/analysis/progress.ts`): the starting-point rule (`hemsida-k75u`: a change is measured from where things stood when the promise was made; a proposal or law with zero net change is never `done`, and the first `remaining` line says so; the model declares `net_change` and an answer with `none` and a `done` line is rejected); every figure in a line occurs in a document the line cites; a line that says something is missing cites the document; no verdict labels, document ids or talk about the material; no time criticism or "bara ett förslag" during a running term. **Opposition promises** (every party in opposition) get lists only when the party acted itself in the Riksdag (its own motion or a reservation it signed, `ownActs`); `done` then cites a `mot`, `bet` or `sfs`, and `remaining` never lists a step only a government can take.

#### `analysis` (the Analys page)

```json
"analysis": {
  "basis": "0313fb0121fc2ba9",
  "date": "2026-12-26",
  "model": "claude-sonnet-5-5",
  "meaning": { "by": "ai", "text": "…", "affected": [{ "group": "Hushåll", "text": "…", "cites": ["HE0334"] }], "cites": ["HE0334"] },
  "perspectives": { "by": "ai", "promise": { "positive": { "text": "…", "quote": { "text": "…", "source": "HE0334", "by": "Regeringen i propositionen" } }, "negative": { … } }, "execution": { "positive": { "text": "…" } } },
  "effects": { "by": "ai", "doc": "HE0334", "figures": [{ "value": "0,15", "unit": "mdkr", "text": "…", "quote": "…" }], "notes": ["…"] },
  "ideology": { "by": "ai", "liberalism": "…", "conservatism": "…", "socialism": "…", "ecologism": "…" }
}
```

Rules enforced by the schema (`src/schema/analysis.ts`, `src/schema/perspectives.ts`):

- Only on a promise with at least one Riksdag evidence document. Needs `meaning` or `perspectives`; every section is optional otherwise and its own `by` decides whether the site shows an AI tag on it. `model` is required when any section is `ai`.
- `meaning`: 60–700 characters, at least one cite; optional `affected` with 2–5 groups, each with a cite. Cites are the promise's Riksdag `dok_id`s or its source id.
- `perspectives`: the `promise` pair has both sides or is left out; the `execution` pair may have one side. Quotes on both sides of a pair or on neither, and a lone side carries none. A quote's `source` is a Riksdag `dok_id` of the promise's evidence or its source id.
- `effects`: `doc` is an attached `prop`, `sou` or `ds` that is not `contradicts`; up to three figures, each with a quote containing the figure, and up to four notes; at least one of the two.
- `ideology`: all four traditions, in the fixed order liberalism, conservatism, socialism, ecologism, or none.

Rules enforced by the writer's checks (`tools/lib/analysis/`): quotes verbatim in the cited document's full text or the source PDF text; every figure in the meaning and affected texts occurs in a cited document and every effects figure in the impact assessment (the model may not compute or convert); effects come only from the document's impact-assessment section (konsekvensanalys); the ideology texts use no figure that is not already in the meaning or effects texts, name no party, state no conclusion and stay within 30% of their mean length; no execution pair for an opposition party that has not acted; no time criticism in a negative perspective during a running term; the starting-point rule as for `progress`.

**Sample run (measured, 2026-12-26).** `claude-sonnet-5-5` on the local login, 21 current-term promises (government and opposition; `fulfilled`, `in_progress`, `unassessed`), including a rerun of the calls that failed their checks the first time: about 2.8 M tokens and 6.5 USD SDK-reported cost in all (perspectives 1.6, descriptive sections 2.7, progress 2.3), about 0.30 USD per promise. Every call gets the full material (about 40 000 characters), so the progress call costs about 0.10 USD, not the 0.01–0.03 the design assumed; a slimmer progress prompt is follow-up work before the incremental pipeline writes the lists.

### Rejected candidates

`src/data/<term>/rejected-candidates.json` holds `(promise_id, dok_id)` pairs that the matcher proposed and review rejected. The search skips these pairs, so the same document isn't proposed twice and promise files stay clean. Schema: `src/schema/rejected.ts`.

`tools/apply-links.ts` reads the same file: a listed document (or an `sfs-YYYY-N` law, which is how SFS evidence is keyed) never becomes evidence on that promise, entries already there are dropped, and a promise left without supporting dir/sou/ds/prop evidence stays `unassessed`. Add a row whenever a link is reverted as off topic or evidence is removed by hand, otherwise a rerun of `apply-links` promotes it again. No committed evidence entry may be on the list (`src/data/rejected-evidence.test.ts`): accepting a rejected pair means deleting its row. A dry run (`apply-links --dry-run`) prints each promise's evidence diff (`+dok_id` / `-dok_id`), so an empty list confirms the rejections hold.

```json
[
  {
    "promise_id": "tido-skarpta-straff-gangbrott",
    "dok_id": "HA03123",
    "reason": "Gäller ungdomsbrott, inte gängbrott",
    "rejected_at": "2026-01-02"
  }
]
```

| Field         | Type      | Notes                                     |
| ------------- | --------- | ----------------------------------------- |
| `promise_id`  | slug      | Promise filename without `.json`          |
| `dok_id`      | string    | Riksdag document ID, same key as evidence |
| `reason`      | string?   | Why it was rejected                       |
| `rejected_at` | ISO date? | When review rejected it                   |

The file is a flat array, one per term rather than one per promise: it is small, the matcher loads all of it at once, and a rejection is a one-line PR diff. A pair appears at most once. Accepting a previously rejected pair means deleting its row and adding the evidence.

## Edge cases

- **The promise is an inquiry.** Use type `inquiry`. It is `fulfilled` once the inquiry directive exists (a `dir` evidence entry judged `match` at `high` confidence); a later SOU is shown as evidence only. See "Inquiry promises" under the verdict rules (bead `hemsida-02a`).
- **A bill is watered down.** The law is written as `relevance: partial` (a weaker law is also `partial`, with the gap in `note`), the verdict is `partially_fulfilled`. The reasoning says what the law covers and that this is only part of the promise or a weaker variant, without naming what is left out; the gap is recorded in the entry's `note`.
- **Several laws for one promise.** Each law is its own evidence entry, typically `relevance: partial`. The verdict reflects the whole.
- **A promise not to do something** ("inte höja skatten"). Mark it `negative: true`. Such a promise is met by not legislating, so there is no law to cite. It stays `in_progress` (or `unassessed`) until the term-end sweep (`expired`) or an individual assessment; `fulfilled` needs an `sfs` entry, so it cannot be set for a promise with no law. `broken` needs the contrary act with evidence, which on a negative promise may be a `contradicts` entry of any kind (see "Negative promises").
- **Reversed later.** Add the reversing document as evidence and move the verdict (e.g. `fulfilled` → `broken`); the earlier verdict stays in `history`.
- **One sentence holds several promises.** Split into separate promise files that share the same `source.page`.
- **A support party, not a government party.** `roles` records it (`SD: support`), so the site can distinguish "the government did not deliver" from "a support party voted against".
- **Manifesto promise vs agreement.** A manifesto promise is its own promise file with its own verdict. The agreement is evidence on it: add one `agreement` entry for the agreement, linking the Tidö promise ids that cover it. A manifesto promise the agreement left out gets `not_addressed` with empty `promises`; the verdict is still a separate call (`not_addressed` does not make it `broken` or `abandoned`).
- **Laws decided after the term** (`hemsida-vi01`). A law that the Riksdag elected at the end of the term decided does not deliver that term's promise: for 2018-2022, any law with a riksdagsskrivelse from 2022/23 or later. `apply-links` ignores such a law (`decidedAfterTerm`): no `sfs` evidence, no part in the verdict, and as an outside law it links no proposition. The last skrivelse counts, so a constitutional amendment adopted as vilande before the election is also late; without a skrivelse the betänkande's riksmöte is used. The proposition stays evidence. A 2018-2022 constitutional promise therefore cannot be delivered through a law adopted this way. An `sfs` entry already committed for such a law is dropped on the next run, with `--incremental` too; but `apply-links` keeps a `fulfilled` or `partially_fulfilled` verdict (and its evidence) unless `--allow-downgrade` is given. The judges are not told, so their results may still call such a law `full` or `partial`.
- **Betänkanden decided after the term** (`hemsida-rk7x`). The same holds for a `bet` from a riksmöte opened after the election (for 2022-2026, `Bet. 2026/27:…` or later): the next Riksdag's decision is not evidence on this term's promise, whether judged directly, added as the deciding betänkande of a proposition or already committed (`apply-links` drops it). The proposition stays evidence, the verdict rests on the rest, and the reasoning does not mention the later decision. `write-reasoning` and the schema do not check this, so a hand-added entry must follow it too.
- **Term ends.** Nothing is set by the clock. The rule-based term-end sweep (see `expired` above) turns `unassessed` and planning-only `in_progress` promises into `expired`; promises with a law, decision or statistic keep the verdict the evidence supports; `in_progress` promises that do not qualify for another verdict stay `in_progress` with their reason. `unfulfilled`, `broken` and `abandoned` are never set by the sweep. `unassessed` is never turned into a verdict by the passage of time alone (for the next term it again means "not yet judged").

## Decision: JSON, not YAML

Promise files stay JSON. The tooling reads and writes them without an extra dependency or formatting round-trip problems, oxfmt formats them, and PR diffs of single-field changes are already readable. YAML would only make long Swedish text slightly nicer to read.

## Open questions

1. Is `unfulfilled` (a specific act that was due did not happen) different enough from `broken` (did the opposite) to show separately? This draft says yes.
2. Should verdict reasoning be required for `no_evidence`? Yes: the schema enforces a recorded search (see the constraint table). It is not required for `unassessed`.
3. The four Almedalen 2024 KD promises (`hemsida-bzj.5`): migrate them with `source.kind: speech`, or drop them to keep the dataset Tidö-only for now?

## Area vocabulary

`area` is a fixed list of 20 Swedish areas in `src/schema/areas.ts` (the schema rejects anything else). Free-text labels from extraction are mapped onto it with `tools/area-mapping.json` (grouped by target area) via `node --experimental-strip-types tools/map-areas.ts [--term T] [--apply]`, which also proposes an area from the committee for unmapped labels. Reuse the same list and mapping for 2026-2030; add new areas deliberately.

## Votes on bet evidence

`votes` on a `bet` evidence entry records how each party voted on the committee's proposal in the **sakfråga** (the decision), never the motivfråga. "yes" is a yes to the committee's proposal, which can be to adopt or to reject something (read the point's `rubrik`). The point is stored next to the votes as `vote_point` (`punkt`, `rubrik`, `votering_id`) and shown on the page; `vote_point` is only valid together with `votes`. A party whose members split evenly is left out, and the speaker's row is ignored.

Because evidence has no committee point, `tools/fill-votes.ts` picks it: the one point whose proposal text cites a proposition from the promise's own `prop` evidence ("bifaller riksdagen proposition 2023/24:19"). Proposition lists after "punkterna ..." are not followed, which errs on the side of reporting. Several points citing the proposition (even if only one is voted), zero candidate points, `partial` evidence (it delivers only part of the promise), a point decided by acklamation, or an unclear vote kind are reported in `tools/out/fill-votes-report.json` and left unfilled, never guessed. Also left unfilled: a point whose `rubrik` mentions _vilande_ or whose proposal says "som vilande" (a first reading of a constitutional change, or a vilandeförklaring, is not the adoption of the law); a budget frame vote (`rubrik` starting with "Utgiftsram" or containing "rambeslut", since a whole-budget vote says little about one promise); and an ändringsbudget point ("ändringsbudget" or "ändrade ramar för utgiftsområden" in `rubrik` or the proposal text). Promises without `prop` evidence are not filled.

```text
node --experimental-strip-types tools/fill-votes.ts --dry-run [--term T] [--id-prefix tido-] [--id <promise>] [--refresh]
```

Requests are cached in `tools/out/votes-cache/` (`--refresh` re-evaluates entries that already have votes but does not bypass that cache; delete the directory to refetch) and paced at 1 per second. Votes never change a verdict: `broken` still needs an explicit contrary act (see the verdict rules). The promise page shows them under the Riksdag document ("Så röstade partierna") with party chip, a symbol and the word per vote; colours are the `--vote-*` variables in `globals.css`, contrast-tested.
