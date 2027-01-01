# Term report card ("Facit") per party

Bead: `hemsida-9ugw.9`. Related: `hemsida-9ugw.4` (start page entry point and the "Löpt ut" split), `hemsida-9ugw.7` (share images), `hemsida-9ugw.6` (Partier table on mobile).

Status: design only. Nothing here is built. I read the page sources and computed the numbers below directly from `src/data/`; I did not view the site in a browser, so every visual statement is a specification, not an observation.

## Goal

A voter or journalist arrives with one question: what happened to the promises party X made for a term? Today the answer is spread over a bar on the Start card, a sentence on the Partier table and a box above a 250-row list on the party page. None of those is a page you can link to as "the result", none breaks the result down by policy area, and none says clearly what the numbers can and cannot support.

The report card is one static page per party and term that gives, in this order:

1. the result in counts (delivered, partly, still open, ran out, broken, not assessable),
2. what "ran out" hides (work existed in the Riksdag record or nothing was linked),
3. the same result by policy area,
4. the caveats a reader needs before quoting it,
5. a way to cite and share it.

It must work for the finished term (a final record) and for an ongoing term (an interim record), with the same layout and different framing.

## Findings

Numbers are manifesto promises ("vallöften") per party, term 2022-2026, as of the data on `main` at 1db2fe08.

| Party | Vallöften | Uppfyllt | Delvis | Pågår | Löpt ut (with docs / without) | Brutet | Ej bedömbart | Inte bedömt |
| ----- | --------: | -------: | -----: | ----: | ----------------------------- | -----: | -----------: | ----------: |
| M     |       256 |       15 |     37 |    47 | 151 (55 / 96)                 |      0 |            4 |           2 |
| KD    |        59 |        1 |     11 |     6 | 39 (19 / 20)                  |      0 |            2 |           0 |
| L     |       233 |       12 |     40 |    38 | 115 (50 / 65)                 |      0 |           27 |           1 |
| SD    |       254 |        8 |     27 |    51 | 121 (53 / 68)                 |      0 |           47 |           0 |
| S     |       109 |        5 |     17 |    21 | 55 (25 / 30)                  |      0 |           11 |           0 |
| V     |        61 |        2 |     12 |     5 | 28 (11 / 17)                  |      0 |           14 |           0 |
| C     |       105 |        1 |     17 |    13 | 45 (17 / 28)                  |      1 |           28 |           0 |
| MP    |       113 |       13 |     17 |    10 | 58 (18 / 40)                  |      0 |           15 |           0 |

"With docs" = at least one Riksdag evidence entry whose relevance is not `contradicts`. `no_evidence`, `unfulfilled` and `abandoned` are zero for every party.

What this means for the design:

1. **"Löpt ut" is the largest outcome for every party (43 to 66 percent).** A report card that leads with green and red would misrepresent the record. The page has to explain "Löpt ut" before the reader meets the number, and split it. `src/lib/party-stats.ts:109` only has the phrase "löpte ut"; no split exists anywhere on the site.
2. **The split the data supports is not "never started" vs "proposal but no law".** Of the 710 expired promises in the term, 137 have no evidence at all and 244 have only agreement or statistic entries. Their reasoning often says the promise could not be tracked in Riksdag documents at all (an instruction to an agency, a promise not to do something), for example `tido-aktivera-alla-kraftanlaggningar` and `tido-bevara-bromma-flygplats`. "Aldrig påbörjat" would be a claim about the world that the data does not make. For opposition parties a linked `bet` is usually the committee report that handled their own motion, so "förslag fanns" would also overstate. The honest two-way split is: Riksdag documents linked to the promise, or none linked.
3. **"Brutet" is 1 of 1 190.** A site called Brutna Löften with a report card showing "Brutet: 0" needs one sentence on why, or it reads as either a clean bill or a broken tool. No page says this today (`hemsida-9ugw.4` asks for it on Start).
4. **"Pågår" still holds 191 manifesto promises in a term that has ended.** The data model keeps them `in_progress` on purpose (a proposition or committee report exists, no law; the sweep lists them as "keep, needs a decision"). The label "Pågår" on a finished term reads as a contradiction. Presentation must explain it without renaming the verdict.
5. **Party sizes differ by a factor of four (59 to 256)** and the share that is "Ej bedömbart" differs from 2 percent (M) to 27 percent (C). Any percentage league table would mostly measure how a manifesto was written. `VerdictBar` (`src/components/VerdictBar.astro:30`) normalises every party to full width, so the Start cards and the Partier table already invite that comparison without stating the denominators next to each other.
6. **"Finished" is decided in three different ways.** `StartPage.astro:40`, `PartyPage.astro:32` and `PartierPage.astro:32` each use "no promise is `unassessed`" to switch to the "utfall" wording. M has 2 and L has 1 unassessed promise in 2022-2026, so M's party page says "Vallöften och bedömningar" while KD's says "Vallöften och utfall" for the same ended term. `isTermEnded` (`src/lib/terms.ts:62`) is the right test and is only used for the period bar subtitle.
7. **Area cells are small.** Every party except SD and MP has at least one area with a single promise; V's largest area has 9. A full-width bar for one promise shows "100 percent uppfyllt". Area rows must encode the count, not only the mix.
8. **Opposition verdicts mean something different.** Per `docs/data-model.md` ("Opposition promises"), a legislative promise by an opposition party is `fulfilled` when a law on the topic was passed, whoever proposed it, and a budget promise is `fulfilled` when the party proposed all of it in its own motion. The party page does not say this anywhere near the counts.
9. **No deep link from a count to the promises behind it.** `PartyList.tsx` keeps its filter state in memory only; `LofterList.tsx:103` reads the URL but lists agreement points alongside manifesto promises, so `lofter?parti=M&bedomning=expired` would not show the same 151 promises. A report card whose numbers cannot be clicked through is harder to trust.
10. **Share previews are generic.** `src/layouts/Layout.astro:41` uses one `og-image.png` for every page. Until `hemsida-9ugw.7` lands, the title and description have to carry the result.
11. **Hardcoded agreement name on the method page** (`src/pages/om-metoden.astro:57,104,107`). Out of scope here (`hemsida-9ugw.3`), noted because the report card links there for its definitions.

## Proposal

### Routes

| Route                   | Content                                             | Count      |
| ----------------------- | --------------------------------------------------- | ---------- |
| `/[term]/facit`         | Term overview: all parties, grouped by role         | 1 per term |
| `/[term]/facit/[party]` | One party's report card                             | 8 per term |
| `/[term]/facit.csv`     | The overview numbers as CSV (later, see priorities) | 1 per term |

- Add `'facit'` and `'partyFacit'` to `PageKind` (`src/lib/terms.ts:11`) and `termPagePath`, so the period bar switches term in place. Period bar subtitle on the party route: the party's role in each term, as on the party page.
- The word in the URL and navigation is "Facit" for every term. The page heading changes with the term's state (see copy). "Ended" is `isTermEnded`, never "no unassessed promises".
- A party with no manifesto promises in the term still gets the route, with the empty state.
- Navbar: no new top-level item. Four items already fill the header at 320px. Entry points are the Start page, the Partier page and the party page (below).

Flow:

```
Start (ended term)  --"Se facit för perioden"-->  /[term]/facit
Start (default term) --"Facit för {previous term}"--> /[previous]/facit
/[term]/facit  --party card-->  /[term]/facit/[party]
/[term]/partier/[party]  --"Se partiets facit"-->  /[term]/facit/[party]
/[term]/facit/[party]  --count or area row-->  /[term]/partier/[party]?bedomning=..&omrade=..   (needs the PartyList URL bead)
/[term]/facit/[party]  --"Så läser du facit"-->  same page, #lasanvisning
search / shared link  -->  /[term]/facit/[party]
```

### What is counted

- **Primary record: the party's manifesto promises**, exactly `manifestoOnly()` + `promisesForParty()` as on the Start cards and Partier table. A promise shared by several parties counts in full for each.
- **Agreement points** the party stands behind are a second, separate block with their own counts (source = an agreement the term record lists, party in the source's `parties`). Never added to the manifesto total. The block is omitted when the term has no agreement or the party stands behind none.
- **Mid-term pledges** (sources that are neither manifesto nor agreement) are not counted. One line links to them on the party page when any exist.

### Outcome groups

The verdict values and labels are unchanged. The report card orders them into five groups; a group heading is presentation only.

| Group heading       | Verdicts (label as everywhere)                      | Shown when                              |
| ------------------- | --------------------------------------------------- | --------------------------------------- |
| Genomfört           | Uppfyllt, Delvis uppfyllt                           | always (0 shown)                        |
| Inte avgjort        | Pågår; Löpt ut with its two sub-rows                | Pågår always; Löpt ut when > 0 or ended |
| Inte hållet         | Brutet always; Ej uppfyllt, Övergivet only when > 0 | Brutet always (0 shown)                 |
| Går inte att bedöma | Ej bedömbart                                        | always (0 shown)                        |
| Återstår            | Inte bedömt, Inga framsteg                          | only when > 0                           |

Always showing "Brutet" at 0 is deliberate: it is the question in the site's name, and hiding the row would look like evasion. The explanation sits directly under it.

### Data derivation (existing data only)

All in one pure, tested module, `src/lib/facit.ts`, reusing `verdictCounts`, `manifestoOnly`, `promisesForParty`, `agreementPointStats`, `termParties`, `isTermEnded`.

```
expiredSplit(promises) -> { withDocuments: number, onlyAgainst: number, withoutDocuments: number }
  for each promise with verdict.value === 'expired':
    withDocuments    if evidence.some(e => isRiksdag(e) && e.relevance !== 'contradicts')
    onlyAgainst      else if evidence.some(isRiksdag)
    withoutDocuments otherwise
```

- `isRiksdag` is the existing guard in `src/lib/timeline.ts` (kinds dir, sou, ds, prop, bet, sfs, mot, skr). Agreement, budget and statistic entries do not count as "documents" here: an agreement entry describes the agreement text, not work done.
- A promise whose only Riksdag entries are `contradicts` goes to `onlyAgainst`, which has its own sub-row, shown when above 0.
- Put `expiredSplit` in `src/lib/party-stats.ts`, not `facit.ts`: `hemsida-9ugw.4` needs the same split on the Start page and the two must not drift.

```
buildPartyFacit(term, terms, party, sources, promises) -> {
  party, role, ended,                    // ended = isTermEnded
  total, counts, expired: {withDocuments, withoutDocuments},
  areas: [{ area, total, counts }],      // sorted by total desc, ties in AREAS order
  maxAreaTotal,
  agreements: [{ id, name, points, counts, expired }],
  otherPledges: number,
  dataDate: string                       // latest verdict.date among the counted promises
}
buildTermFacit(term, terms, sources, promises) -> { ended, groups: [{ role, label, parties: PartyFacit summary[] }], agreements }
shareText(facit) -> string               // the og:description / citation sentence
```

- `dataDate`: the latest `verdict.date` among the party's counted promises. If `src/data/freshness.json` has a `riksdag-<term>` entry, the page also shows its `latestPeriod` as "Riksdagsdokument till och med …". No new data.
- Percentages: `Math.round(n / total * 100)`, computed only for the party total rows and only when `total >= 20`. No percentage anywhere for areas or agreement blocks under 20.

### Page template: party report card `/[term]/facit/[party]`

Container `max-w-3xl` (a reading page, not a dashboard). Single column at every width; nothing sits side by side, so 320px needs no separate layout.

```
+--------------------------------------------------------------+
| Period [2022-2026 Regeringsparti] [2026-2030 Regeringsparti] |  PeriodBar
+--------------------------------------------------------------+
  <- Facit för alla partier

  [M]  Moderaterna                                    (h1)
       Facit 2022-2026 · Regeringsparti
       Mandatperioden är slut. 256 vallöften.

  +----------------------------------------------------------+
  | [AI] Bedömningarna är gjorda av en AI-modell och har     |
  |      inte granskats av en människa. Läs så här ↓         |
  +----------------------------------------------------------+

  Vad hände med vallöftena?                           (h2)
  [=====|=========|===========|#################|.]   VerdictBar h-4, role=img

  Genomfört                                           (h3, eyebrow style)
    (Uppfyllt)                15    6 %   >
    (Delvis uppfyllt)         37   14 %   >
  Inte avgjort
    (Pågår)                   47   18 %   >
      Arbete hade påbörjats, men ingen beslutad lag fanns.
    (Löpt ut)                151   59 %   >
      varav med riksdagsdokument kopplade     55
      varav utan riksdagsdokument kopplade    96
      Perioden tog slut utan avgörande bedömning. Det säger
      inte att löftet har svikits.
  Inte hållet
    (Brutet)                   0
      Brutet kräver ett belagt agerande i motsatt riktning ...
  Går inte att bedöma
    (Ej bedömbart)             4    2 %   >
  Återstår
    (Inte bedömt)              2    1 %   >

  Andelar är av partiets 256 vallöften. Jämför inte andelar
  mellan partier utan att läsa "Så läser du facit".

  Per område                                          (h2)
  Kriminalpolitik                              70 löften  >
  [====|======|=======|##############]
  9 uppfyllda, 14 delvis uppfyllda, 12 pågår, 35 löpte ut
  Skola och utbildning                         31 löften  >
  [==|===|####]                (bar length = 31/70 of row)
  ...
  [v Visa alla 20 områden]                    <details>

  Punkter i Tidöavtalet                               (h2, name from sources)
  [bar]  same row list, compact
  -> Se överenskommelsen

  Så läser du facit                    (h2, id="lasanvisning")
  five short paragraphs (copy below)

  Citera eller dela                                   (h2)
  "Moderaterna 2022-2026: 256 vallöften ..."  (selectable text)
  https://.../2022-2026/facit/m
  Uppgifterna gäller den 21 december 2026.

  -> Alla 256 vallöften i en lista
  -> Jämför med övriga partier
```

(Area figures in the sketch are illustrative; the header numbers are M's real counts.)

Structure and behaviour:

- **Header**: `PartyChip size="header"`, `h1` = party name, one line "Facit {term} · {role label}", one status sentence. No hero number, no score, no grade letter.
- **AI notice**: a bordered box directly under the header, before any number. Contains the `AiTag` and one sentence, with an in-page link to `#lasanvisning`. It is visible text, not a hover tooltip, because this page is the one most likely to be screenshotted.
- **Headline bar**: existing `VerdictBar` with `class="h-4"`, not decorative (`role="img"` with `verdictAriaLabel`). One segment for "Löpt ut"; the split is in the rows, not in the bar, so no new colour token is needed.
- **Outcome rows**: a `<table>` with a visually hidden caption and three columns (Bedömning, Antal, Andel). Group headings are `<tbody>` sections each with a `<th scope="rowgroup" colspan="3">`. Each verdict cell is the existing `VerdictBadge`. Sub-rows for "Löpt ut" are indented rows with `<th scope="row">` text "varav …". Explanatory sentences are a full-width row under their verdict in `text-sm text-muted-foreground`. Counts are `tabular-nums`, right-aligned. On 320px the Andel column stays (three short columns fit; badge 26px high, numbers 3 to 4 characters).
- **Row links**: the count links to the party page filtered to that verdict. Until the PartyList URL bead is done, rows are plain text; do not link to `lofter?parti=…` because that list also contains agreement points and the numbers would not match.
- **Per område**: a `<ul>`, one `<li>` per area the party has promises in, sorted by number of promises. Each item: area name (link, same condition as above), "N löften", a `VerdictBar` wrapped in a div whose width is `max(N / maxAreaTotal, 0.04) * 100%` so a one-promise area is a short stub instead of a full bar, and a label/figure grid (`CountGrid` with `verdictRows`). The bar is `decorative`; the grid carries the numbers. The first 8 areas are visible; the rest sit in a native `<details>` ("Visa alla N områden"). With 8 or fewer areas there is no `<details>`.
- **Agreement block**: one per agreement the party stands behind that has points. Heading "Punkter i {agreementName(source)}", one sentence, `VerdictBar` + the same outcome table without the Andel column and without group explanations (they are already on the page), link to the agreement page.
- **Reading guide**: plain paragraphs with bold lead-ins, not an accordion. It is the honesty content; it must be visible in print and to in-page search.
- **Cite or share**: the sentence from `shareText`, the canonical URL as visible text, and the data date. No share buttons, no JavaScript. Optional progressive enhancement later: a "Kopiera länk" button hidden without JS.
- **Meta**: `title` = "{Party}: facit {term} — Brutna Löften"; `description` = `shareText`; `canonical` set. When `hemsida-9ugw.7` has a build-time image pipeline, add one image per party and term (follow-up bead).

Ongoing term (not `isTermEnded`): same template. Differences: status sentence and h2 use the interim copy; "Löpt ut" row is omitted when 0; "Inte bedömt" is expected to be the largest row, and its explanation is shown; the "Pågår" explanation uses the ongoing wording; a line under the header says the record is not final.

Roles pending: the role part of the header line is dropped. The opposition and government paragraphs in the reading guide are both replaced by the pending paragraph.

Empty state (no manifesto promises for the party in the term): header, then "Inga vallöften insamlade för {party} under {term}." and a link to the party's report card in the latest other term that has promises (same rule as `PartyPage.astro` `otherTerm`). No bars, no tables.

### Page template: term overview `/[term]/facit`

Container `max-w-[1200px]`, as the Partier page.

```
  Facit 2022-2026                                     (h1)
  Mandatperioden är slut. Så här gick det för partiernas
  vallöften, enligt riksdagens dokument.

  [AI notice box, same component as on the party card]

  Antalet löften skiljer sig mycket mellan partierna ...   (one paragraph)

  REGERING                                            (h2 eyebrow)
  +--------------------------+  +--------------------------+
  | [M] Moderaterna          |  | [KD] Kristdemokraterna   |
  | 256 vallöften            |  | 59 vallöften             |
  | [bar]                    |  | [bar]                    |
  | Uppfyllt            15   |  | Uppfyllt             1   |
  | Delvis uppfyllt     37   |  | Delvis uppfyllt     11   |
  | Pågår               47   |  | Pågår                6   |
  | Löpt ut            151   |  | Löpt ut             39   |
  |   talar för         55   |  |   talar för         19   |
  |   utan dokument     96   |  |   utan dokument     20   |
  | Brutet               0   |  | Brutet               0   |
  | Ej bedömbart         4   |  | Ej bedömbart         2   |
  | Inte bedömt          2   |  |                          |
  | Se partiets facit ->     |  | Se partiets facit ->     |
  +--------------------------+  +--------------------------+
  STÖDPARTI ...
  OPPOSITION ...

  Överenskommelser                                    (h2)
  Tidöavtalet · 295 punkter                           ->
  [bar]
  Uppfyllt            58
  Delvis uppfyllt     59
  ...

  Så läser du facit                                   (h2)
  Ladda ner siffrorna (CSV)
```

- Cards: `grid-cols-1 sm:grid-cols-2 lg:grid-cols-4`, grouped by role in term-record order, never sorted by result. Each card is an `<article>` with the party name as `h3`; the numbers are a `<dl>`; one link at the bottom (the whole card is not a link, so the text stays selectable for journalists).
- **Counts only on the overview, no percentages.** Each card states its own total as the first line. This is the page where cross-party comparison happens, so it is the page where percentages would do the most damage.
- The bar on each card is `decorative`; the `<dl>` carries the numbers.
- No table variant. Eight cards with identical row order are scannable on desktop and need no horizontal scroll on a phone; the CSV serves anyone who wants a grid.
- Agreement section: one row per agreement in the term record that has points, linking to the agreement page. Omitted for a term with none.

### Start page entry point

Coordinate with `hemsida-9ugw.4`, which owns the Start page changes. The report card needs exactly these:

1. **Ended term's Start page** (`/[term]/` where `isTermEnded`): a band directly under the hero, above "Så styrdes landet".

   ```
   +----------------------------------------------------------+
   | FACIT                                                    |
   | Mandatperioden 2022-2026 är slut                  (h2)   |
   | Se vad som hände med varje partis vallöften.             |
   | [ Se facit för perioden ]   (primary button, h-11)       |
   +----------------------------------------------------------+
   ```

2. **Default (ongoing) term's Start page**: one linked line in the status strip ("Var vi står just nu"), only when an earlier term is ended and has promises: "Förra mandatperioden är slut. Se facit för {previous term}." The previous term id comes from the term records; no name is hardcoded.
3. **Party cards on Start** keep linking to the party page. For an ended term, add a second text link inside the card footer is not possible (the card is one `<a>`); instead the party page links on (next point). Do not change the card target.
4. **Party page**: in the "Vallöften och utfall" box, a link "Se partiets facit" under the legend.
5. **Partier page**: one link above the table, "Se facit för perioden".

### Visual spec

Existing tokens and primitives only.

| Element                 | Spec                                                                                   |
| ----------------------- | -------------------------------------------------------------------------------------- |
| h1                      | `font-serif text-3xl md:text-4xl font-bold tracking-tight` (as Partier)                |
| Header line             | `text-muted-foreground`, base size                                                     |
| h2                      | `font-serif text-2xl font-semibold`, `mt-10`                                           |
| Group heading (h3 / th) | eyebrow: `text-[13px] font-semibold uppercase tracking-[0.08em] text-muted-foreground` |
| Outcome row             | min height 44px, `border-t`, badge left, count `text-lg font-semibold tabular-nums`    |
| Sub-row ("varav")       | `pl-6 text-sm`, count `tabular-nums`, no badge                                         |
| Explanation             | `text-sm text-muted-foreground max-w-[60ch]`                                           |
| AI notice               | `border border-foreground p-4`, `AiTag` + text `text-sm`; no colour fill               |
| Bars                    | `VerdictBar`; headline `h-4`, area rows `h-2.5`, cards `h-2.5`                         |
| Cards                   | `border p-4`, as Start party cards                                                     |
| Links in rows           | underline on the count/name, `min-h-11` tap target, visible `focus-visible` outline    |

- **Colour meaning** is the existing verdict palette (`--verdict-*-bar`, `--verdict-*-bg/fg`), already contrast-tested. No new colour. Colour is never the only carrier: every bar has the counts as text next to it, every row has its label.
- **Dark mode**: nothing new; the tokens switch. The AI notice uses `border-foreground` so it stays visible in both.
- **Headings**: one `h1`; `h2` per section; group headings inside the table are `th`, not headings, so the outline stays flat.
- **Screen readers**: headline bar `role="img"` with `verdictAriaLabel`; all other bars `aria-hidden`. Table has a `<caption class="sr-only">` "{Party}: vallöften per bedömning, {term}". Area `<details>` uses a real `<summary>`.
- **Print**: the page is linear and has no hidden content except the area `<details>`; add `details[open]`-independent print CSS only if a print bead is filed. Not required for this bead.
- **320px**: longest fixed strings are "Delvis uppfyllt" badge + "151" + "59 %" in one row (fits in 288px content width) and area names up to "Landsbygd och regional utveckling" (wraps; the count sits on the first line, `flex-wrap`). Run `tools/check-mobile-overflow.mjs` on both routes.
- **Loading / error states**: none; static HTML, no island.

### Swedish copy

Placeholders in braces come from data (`partyName`, term id, `ROLE_LABELS`, `agreementName`). Nothing names an agreement or a term.

Headings and status:

| Where                 | Ended term                                                                                                | Ongoing term                                                                                                                         |
| --------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Overview h1           | Facit {term}                                                                                              | Läget hittills {term}                                                                                                                |
| Overview lead         | Mandatperioden är slut. Här redovisas vad som hände med partiernas vallöften, enligt riksdagens dokument. | Mandatperioden pågår. Här redovisas hur långt partiernas vallöften har kommit hittills. Siffrorna ändras när nya dokument kommer in. |
| Party header line     | Facit {term} · {roll}                                                                                     | Läget hittills {term} · {roll}                                                                                                       |
| Party status sentence | Mandatperioden är slut. {N} vallöften.                                                                    | Mandatperioden pågår. {N} vallöften. Detta är inget slutresultat.                                                                    |
| Party first h2        | Vad hände med vallöftena?                                                                                 | Hur långt har vallöftena kommit?                                                                                                     |
| Back link             | Facit för alla partier                                                                                    | Läget för alla partier                                                                                                               |

AI notice (both pages):

> Bedömningarna är gjorda av en AI-modell och har inte granskats av en människa. De kan innehålla fel. Varje bedömning har en motivering och länkar till dokumenten den bygger på. [Så läser du facit]

Size notice (overview only):

> Partierna har olika många vallöften och formulerar dem olika konkret. Ett löfte som flera partier står bakom räknas för varje parti. Därför visas antal, inte andelar, och partierna står i samma ordning som i riksdagens roller, inte efter resultat.

Group headings: Genomfört · Inte avgjort · Inte hållet · Går inte att bedöma · Återstår

Row explanations:

| Row                       | Copy                                                                                                                                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pågår (ended)             | Arbete hade påbörjats, till exempel en utredning eller en proposition, men ingen beslutad lag fanns när mandatperioden tog slut.                                                                  |
| Pågår (ongoing)           | Arbete pågår, till exempel en utredning eller en proposition, men ingen beslutad lag finns ännu.                                                                                                  |
| Löpt ut                   | Mandatperioden tog slut utan att löftet fick en avgörande bedömning. Det säger inte att löftet har svikits.                                                                                       |
| varav (with documents)    | varav med riksdagsdokument som talar för löftet, men utan beslutad lag                                                                                                                            |
| varav (without documents) | varav utan kopplade riksdagsdokument                                                                                                                                                              |
| under the two sub-rows    | Att inga dokument är kopplade betyder inte säkert att inget gjordes. Vissa löften gäller sådant som inte syns i riksdagens dokument, till exempel regeringsbeslut eller uppdrag till myndigheter. |
| Brutet                    | Brutet används bara när det finns belägg för att partiet gjorde tvärtemot löftet eller röstade emot det. Att något inte blev av räknas inte som brutet.                                           |
| Ej bedömbart              | Löftet är för vagt formulerat för att kunna bedömas mot dokument.                                                                                                                                 |
| Inte bedömt               | Löftet har inte bedömts ännu. Det säger ingenting om huruvida det hålls.                                                                                                                          |

Short forms on the overview cards: "dokument som talar för löftet" / "bara dokument som motverkar löftet" / "utan dokument" under "Löpt ut".

Percent footnote (party page):

> Andelar är av partiets {N} vallöften och avrundade till hela procent.

When `total < 20` instead:

> Partiet har {N} vallöften. Med så få löften visas inga andelar.

Per område:

- h2: Per område
- Lead: Områden med flest löften först. Stapelns längd visar hur många löften området har.
- Row: {område} · {n} löften (singular: 1 löfte)
- Summary: Visa alla {n} områden

Agreement block:

- h2: Punkter i {avtalets namn}
- Lead: {Parti} står bakom {avtalets namn} tillsammans med {övriga partier}. Punkterna är gemensamma och räknas här för sig, inte som partiets vallöften.
- Link: Se {avtalets namn}

Mid-term pledges line (when any): `{n} övriga utfästelser under perioden räknas inte här. Se dem på partiets sida.`

Reading guide, h2 "Så läser du facit" (ongoing term: "Så läser du siffrorna", also the AI notice link):

> **Vad räknas.** Här räknas löftena i partiets valmanifest inför valet {valår}. Ett löfte som flera partier står bakom räknas för varje parti.
>
> **Vem har bedömt.** En AI-modell har läst riksdagens dokument, kopplat dem till löftena och satt bedömningarna. Ingen människa har granskat dem. Varje bedömning har en skriftlig motivering på löftets sida, och den kan vara fel.
>
> **Regering och stödparti.** (shown for `government` and `support`) Ett löfte räknas som uppfyllt när en lag eller ett beslut som motsvarar löftet finns. En beslutad lag räknas även om den träder i kraft senare.
>
> **Opposition.** (shown for `opposition`) Ett oppositionsparti styr inte vad som blir lag. Uppfyllt betyder här att en lag som motsvarar löftet beslutades under perioden, oavsett vem som föreslog den. För löften om pengar betyder det att partiet självt föreslog hela satsningen i riksdagen. Det betyder inte att partiet genomförde löftet.
>
> **Roller ännu inte klara.** (shown while `rolesPending`) Regeringen är inte bildad. Hur ett löfte bedöms beror på partiets roll, och den läggs till när regeringsfrågan är avgjord.
>
> **Jämför med försiktighet.** Partierna har olika många löften, och olika stor del av dem är för vaga för att bedömas. En andel säger därför mer om hur ett manifest är skrivet än om vem som höll flest löften. Jämför hellre enskilda löften än procent.
>
> **Mer om metoden.** [Om metoden]

Cite or share, h2 "Citera eller dela":

- `shareText`, ended: `{Parti} {term}: {N} vallöften. {outcomeBreakdownText}. Bedömt av en AI-modell, inte granskat av en människa. Källa: Brutna Löften, {datum}.`
- `shareText`, ongoing: `{Parti} {term}, läget {datum}: {N} vallöften. {outcomeBreakdownText}. Mandatperioden pågår. Bedömt av en AI-modell, inte granskat av en människa. Källa: Brutna Löften.`
- Below: `Länk: {canonical URL}` and `Uppgifterna gäller den {datum}.` and, when freshness has it, `Riksdagsdokument till och med {datum}.`

Entry points:

- Start band (ended): eyebrow "Facit", h2 "Mandatperioden {term} är slut", text "Se vad som hände med varje partis vallöften.", button "Se facit för perioden".
- Start strip (ongoing): "Förra mandatperioden är slut. [Se facit för {term}]."
- Party page: "Se partiets facit" (ended) / "Se läget hittills" (ongoing).
- Partier page: "Se facit för perioden" / "Se läget för perioden".
- Overview card link: "Se partiets facit" / "Se partiets läge".

Empty state: `Inga vallöften insamlade för {Parti} under {term}.` + `Se {Parti} {annan term}`.

Page titles: `{Parti}: facit {term} — Brutna Löften` / `{Parti}: läget hittills {term} — Brutna Löften`; overview `Facit {term} — Brutna Löften` / `Läget hittills {term} — Brutna Löften`.

### Components

Reused unchanged: `Layout`, `PeriodBar`, `PartyChip`, `VerdictBadge`, `VerdictBar`, `AiTag`, `outcomeBreakdownText`, `verdictAriaLabel`, `agreementName`, `partyName`, `ROLE_LABELS`, `ROLE_GROUP_LABELS`, `formatDate`.

New (all Astro, no client JS):

| File                                        | Purpose                                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------- |
| `src/lib/facit.ts` (+ test)                 | `buildPartyFacit`, `buildTermFacit`, `shareText`, copy selection by state |
| `src/components/pages/FacitPage.astro`      | term overview body                                                        |
| `src/components/pages/PartyFacitPage.astro` | party report card body                                                    |
| `src/components/facit/OutcomeTable.astro`   | grouped verdict rows, with `showShare` and `compact` props                |
| `src/components/facit/AreaRows.astro`       | length-scaled area list with `<details>` overflow                         |
| `src/components/facit/AiNotice.astro`       | the visible AI notice box (also usable on Partier and Start later)        |
| `src/pages/[term]/facit/index.astro`        | route                                                                     |
| `src/pages/[term]/facit/[party].astro`      | route, `termPartyPaths()`                                                 |

## Cut or merge

1. **Stop deciding "finished" from "no unassessed promises".** Replace the three local `complete` flags (`StartPage.astro:40`, `PartyPage.astro:32`, `PartierPage.astro:32`) with `isTermEnded` for wording. Keep `isTermComplete` only for the "Alla N löften har granskats" sentence.
2. **Do not ship the "never started" label** that `hemsida-9ugw.4` describes. Use "utan kopplade riksdagsdokument" on Start as well; the data cannot support the stronger claim (finding 2).
3. **No percentages on any cross-party surface** (overview cards, Start cards, Partier table). Percentages appear only on a single party's own page, with the denominator in the same line.
4. **No score, grade, ranking or "best/worst" ordering**, anywhere. Parties are always in term-record role order.
5. **Shrink the party page summary box** once the report card exists: keep the sentence, the bar and the link "Se partiets facit"; drop the badge legend (`VerdictCounts.astro` `<ul aria-label="Förklaring">`), which repeats the sentence above it. The party page is then the list; the report card is the summary.
6. **Do not add a comparison table to the overview.** The Partier page already has one and `hemsida-9ugw.6` is reworking it for mobile; a second table would be a second thing to keep consistent.
7. **Do not link counts to the Löften page** with party and verdict filters. The numbers will not match (agreement points are in that list). Link to the party page once it can read filters from the URL, and to nothing before that.

## Priority list

Each item is one bead. 1 to 4 are the feature; the rest are follow-ups.

1. **`expiredSplit` and `facit.ts` view models, with tests.** Files: `src/lib/party-stats.ts`, `src/lib/party-stats.test.ts`, `src/lib/facit.ts`, `src/lib/facit.test.ts`, `src/lib/terms.ts` (PageKind, `termPagePath`), `src/lib/terms.test.ts`. Tests cover: ended and ongoing term, roles pending, a term with no agreement, an agreement with another name, a party with no promises, `contradicts`-only evidence, total under 20.
2. **Party report card route.** Files: `src/pages/[term]/facit/[party].astro`, `src/components/pages/PartyFacitPage.astro`, `src/components/facit/OutcomeTable.astro`, `AreaRows.astro`, `AiNotice.astro`. Depends on 1.
3. **Term overview route.** Files: `src/pages/[term]/facit/index.astro`, `src/components/pages/FacitPage.astro`. Depends on 1 and 2 (shared components).
4. **Entry points.** Files: `src/components/pages/StartPage.astro`, `PartyPage.astro`, `PartierPage.astro`. Overlaps `hemsida-9ugw.4` on `StartPage.astro`: do them in sequence, or fold the Start band into `.4`.
5. **Use `isTermEnded` for the "utfall" wording** on Start, Partier and Party. Files: the three page components, `src/lib/start-page.ts`, `src/lib/partier-table.ts` and their tests.
6. **Party page list reads filters from the URL** (`bedomning`, `omrade`), reusing the parsing in `src/lib/lofter-filter.ts`; then turn the report card counts and area names into links. Files: `src/components/PartyList.tsx`, `src/lib/party-page.ts` (+ test), `OutcomeTable.astro`, `AreaRows.astro`.
7. **Sitemap and canonical for the new routes.** Coordinate with `hemsida-9ugw.1`. Files: whatever `.1` introduces.
8. **CSV endpoint.** Files: `src/pages/[term]/facit.csv.ts`, `src/lib/facit.ts` (+ test). Columns: term, party, role, total, one per verdict, expired_with_documents, expired_without_documents, data_date, expired_contrary_documents_only.
9. **Share image per party and term**, after `hemsida-9ugw.7` has chosen the build-time image approach. Files: decided by `.7`.
10. **Method page section "Facit"** that defines the groups and the expired split, so the report card can link to a stable anchor. Coordinate with `hemsida-9ugw.3`. File: `src/pages/om-metoden.astro`.

## Open questions

1. **Name.** "Facit" for an ended term reads as "the answer key", which is stronger than what an AI-set, unreviewed record supports. The design keeps the word (it is short and what people search for) and surrounds it with the notice. Alternative: "Slutläge {term}". Which?
2. **"Pågår" on an ended term.** The design keeps the verdict label and explains it in the row. The cleaner fix is a data decision: the 243 promises still `in_progress` in 2022-2026 (191 of them manifesto promises) are the sweep's "keep, needs a decision" group. Should a schema or data bead resolve them (for example to "Löpt ut"), or is the explanation enough?
3. **Remaining `unassessed` in the ended term** (3 manifesto promises: M 2, L 1; plus 1 agreement point). They show as "Inte bedömt" on a page headed "Mandatperioden är slut". Leave visible (design default) or resolve in data first?
4. **Three-way split of "Löpt ut"?** The data could separate "utredning eller direktiv" from "proposition eller betänkande". I chose two groups because a `bet` for an opposition party is usually the handling of its own motion and would read as more progress than it is. Is two enough?
5. **Agreement points on the party card.** Shown as a separate block per party (design default). Since the points are joint, the same numbers repeat on every signing party's card. Keep, or show them only on the overview and the agreement page?
6. **Navigation.** No Navbar item is proposed. If the report card should be a top-level destination after the election cycle, "Partier" is the item to rename or replace, not a fifth item.
7. **Percentages on the party page.** Kept, with the denominator and a 20-promise floor. If any percentage is judged too easy to lift out of context, drop the Andel column entirely; the layout does not depend on it.
