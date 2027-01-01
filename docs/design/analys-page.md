# Analys page and Klart / Återstår (hemsida-jpgr)

Design for two things the owner approved from the clickable mockup on 2026-12-26: a short
**Klart / Återstår** list in the verdict box on the promise page, and a separate **Analys** page
per promise. It builds on the perspectives prototype in draft PR #579 (`hemsida-feou`,
`docs/design/perspectives.md` on branch `feat/hemsida-feou-perspectives`) and on the
starting-point verdict rule (`hemsida-k75u`).

I worked from the source, the mockup's HTML in the session scratchpad and the classes in it. I
did not view the pages in a browser. Spacing values below come from the Tailwind classes in the
code, not from a rendered screenshot.

## Binding decisions (owner, 2026-12-26)

- Promise page: verdict, short Klart / Återstår lists, a link to Analys.
- Analys page, in this order: **Vad betyder det?**, **Perspektiv** (Om löftet, then Om
  genomförandet; stacked, no tabs; a small AI tag to the right of the heading, no other AI text),
  **Kostnad och effekter** (from the impact assessment; hidden when there is nothing to say),
  **Ideologiska perspektiv**. No table of contents. No related-promises section, because the
  promise page already has "Liknande löften från andra partier".
- Backfill only the current term (2026–2030), and only promises with Riksdag documents (about
  103). Sources: the attached evidence and the source manifesto or agreement, no extra Riksdag
  search.
- During a running term no text faults time or says something is "only a proposal". Delivery is
  measured against what was promised. Quotes on both sides of a pair or on neither. "Om löftet"
  only when both sides exist. No "Om genomförandet" for opposition promises unless the party
  acted itself.
- **Klart / Återstår is backwards compatible:** an optional field, no backfill of the database. A
  promise without it looks exactly as it does today.
- **Lists only when part is decided and part is not (owner, 2026-12-26, `hemsida-144y`):** the
  box shows the lists only for a `partially_fulfilled` promise, or an `in_progress` one with a
  decided part, and always with something under Återstår. Klart means a part that is actually
  decided or delivered: an issued law, a Riksdag decision (betänkande) or a decided appropriation.
  A directive, an inquiry, a proposal or a motion is never Klart. Every other verdict gets no
  lists, `fulfilled` and `broken` included; the verdict and its reasoning say it all there.
- **Starting-point rule (`hemsida-k75u`):** a change is measured from where things stood when the
  promise was made. Zero net change is not delivery, and the text says so first. Exceptions:
  promises to stop or cancel an increase (measured against what would otherwise have happened)
  and promises to restore a level. So the electricity tax example has **nothing under Klart**.

## Goal

A visitor who lands on a promise wants a quick, trustworthy answer: what has been done, what is
left. Today the answer sits in a paragraph of reasoning. On the electricity tax promise that
paragraph is accurate, but the one fact that matters most (the proposal keeps the tax at the
level it had when the promise was made) comes third. Klart / Återstår puts the answer first in a
form you can scan, and the starting-point rule decides what may go under Klart.

Depth (what the promise means in practice, the strongest arguments on both sides, what it costs,
how political traditions see it) goes to a separate page. That keeps the promise page factual,
and the angled and model-written texts stay one click away instead of mixed into the evidence.

## Findings

### Spacing between the title and the first heading

| Where                                                           | Title to first heading                                                                | Notes                                                                                             |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Mockup analys view (`extra.css` `.m-sec`)                       | `h1 mt-1`, then `.m-sec{margin-top:48px;padding-top:4px}`: **52 px**, nothing between | The gap the owner found too large. 52 px is more than the 40 px the site uses _between_ sections. |
| Promise page `src/pages/lofte/[id].astro:182-221`               | h1, description `mt-4` (16 px), quote `mt-8`, verdict box `mt-8`                      | Fine: content sits between. The `h2` sections after the box use `mt-10` (40 px, line 283).        |
| Agreement page `src/components/pages/AgreementPage.astro:52-58` | h1, lead `mt-2`, first section `mt-6` (24 px)                                         | The closest match to an analys page: a title, then sections.                                      |
| Facit `src/components/pages/FacitPage.astro:48-66`              | h1, lead `mt-3`, block `mt-8`                                                         |                                                                                                   |
| Om metoden `src/pages/om-metoden.astro:71-80`                   | `space-y-10` on the article: 40 px from the lead to the first `h2`                    | Has a lead in between, so it reads fine.                                                          |

No real page puts a section heading straight under the title with more than 32 px. The fix for
the analys page is 24 px (`mt-6`) from the title block to the first section and 40 px (`mt-10`)
between sections, as the promise page does.

### Other findings

1. **Reasoning order.** `val2026-c-sank-elskatten.json`: the reasoning opens with the 2026 rate,
   then the index increase, and only in its third sentence says the proposal returns the tax to
   the 2026 level. A reader who stops after the lead (`splitReasoning`, `src/lib/promise-page.ts`)
   gets the facts but not the conclusion. The starting-point rule fixes the data; Klart / Återstår
   fixes the presentation.
2. **The AI popup assumes a verdict.** `AI_TAG_WARNING` in `src/components/ui/ai-tag.tsx:4` says
   "Den här bedömningen är gjord av en AI-modell". On the analys page the tag sits on texts, not
   on a verdict. It needs a second wording (see Visual spec).
3. **The mockup's Klart marker used the verdict colour** (`.m-done` takes `--verdict-fulfilled-bg`).
   A green tick next to a "Pågår" badge reads as a second verdict. Klart is not a verdict and must
   not borrow verdict colours.
4. **PR #579 puts the perspectives in the promise page** (`PerspectivesBlock` between the verdict
   box and the timeline, `src/pages/lofte/[id].astro` on the branch). With the analys page that
   block moves off the promise page entirely.
5. **The mockup's Återstår for the electricity tax** listed "Riksdagen har inte röstat om
   förslaget" first and "Sänkningen tar bara bort 2027 års uppräkning" second. Under the
   starting-point rule the second is the main point and the first is moot: voting through a
   zero-change proposal would still deliver nothing.
6. **Timeline entries have no anchors** (`<li>` in `src/pages/lofte/[id].astro:291`), so a Klart
   line cannot point to the document it cites on the same page.

## Proposal

### Information architecture and URLs

| Page                     | URL                  | Exists when                                                                             |
| ------------------------ | -------------------- | --------------------------------------------------------------------------------------- |
| Promise page (unchanged) | `lofte/<id>/`        | Always                                                                                  |
| Analys page (new)        | `lofte/<id>/analys/` | The promise file has an `analysis` field. Not linked from lists, search or party pages. |

Same unscoped pattern as the promise page (`promisePath` in `src/lib/timeline.ts`); add
`analysisPath(id)` beside it.

Navigation:

- **Promise to analys:** one link card right under the verdict box, shown only when the analysis
  is current (see Staleness). Nowhere else.
- **Analys to promise:** the back link at the top (`← <promise title>`, the same pattern as
  `← Centerpartiet` on the promise page) and a second one at the bottom of the page.
- Breadcrumb JSON-LD: Partier <term> / <party> / <promise title> / Analys.
- Header and footer unchanged. The analys page passes `term` to `Layout` like the promise page.
- `<title>`: `Analys: <promise title> – <party names> – Brutna Löften`. Meta description: the
  first sentence of "Vad betyder det?". `og:image`: the promise's existing `og/<id>.png`.

### Flows

```
Promise page, analysis current
  read verdict + Klart/Återstår ──click "Analys av löftet"──> Analys page
  Analys page ──"← <title>" (top) or "← Tillbaka till löftet" (bottom)──> Promise page

Promise page, analysis missing or stale
  no link card; page looks as today

Shared link to an analys page whose analysis has gone stale
  Analys page shows the header and one notice with a link back; noindex
```

### Promise page: the verdict box with Klart / Återstår

Rendered only when the promise has a current `progress` field that the page shows
(`shownProgressLists`, see "What the lists show" below). Without it, the box is exactly as today,
line for line.

```
┌───────────────────────────────────────────────────────────────┐
│ VÅR BEDÖMNING  [Pågår]  [AI]                                  │
│                                                               │
│ <reasoning.lead>                                              │
│ ───────────────────────────────────────────────────────────── │  border-t, pt-4, mt-4
│ ■✓ Klart                     │ ⬚ Återstår                     │  2 columns from sm (640px)
│  • line            Prop. X   │  • line            Prop. X     │  stacked below
│  • line            Bet. Y    │  • line                        │
│                              │                                │
│ ◇ Motverkar   (only with contradicting evidence)              │  full width, below both
│  • line            Bet. Z                                     │
│                                                               │
│ ▸ Hela motiveringen          (details: reasoning.details)      │  mt-4, closed
│ Bedömt 2026-12-21                                             │
│ <ReviewBlock …>                                               │
└───────────────────────────────────────────────────────────────┘
┌───────────────────────────────────────────────────────────────┐  mt-4, link card
│ Analys av löftet                                            → │
│ Vad det betyder, perspektiv, kostnad och effekter.            │
└───────────────────────────────────────────────────────────────┘

Vad har hänt?                                                     mt-10, unchanged
```

- With `progress` present, `reasoning.details` move into a closed `<details>` "Hela
  motiveringen" (no JavaScript). The lead stays visible. Without `progress`, details stay as
  today.
- The "Varför Uppfyllt?" line (`whyFulfilled`) stays where it is.
- Each line's citation is the document's designation, linked to its timeline entry on the same
  page (`#belagg-<dok_id>`; add that `id` to the timeline `<li>`). A budget or statistic citation
  links to `#belagg-budget-<n>` or `#belagg-statistik-<series>` the same way.
- The link card's second line lists only the sections the analysis has, in page order, joined
  with commas and "och".

#### What the lists show, per verdict and term state

`Återstår` is the heading while the term is running. Once the term has ended (`isTermEnded`) the
same list is headed **Inte genomfört**. The stored lines never contain time words ("ännu", "än så
länge", "inte hunnit"); the heading carries the time, so a line stays true when the term ends.

The lists show only when part of the promise is decided and part is not (`hemsida-144y`,
`shownProgressLists` in `src/schema/progress.ts`):

| Verdict                                                                                                     | Lists shown                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `partially_fulfilled`, `in_progress`                                                                        | Only with at least one decided Klart line (`isDecidedLine`: cites a law, a betänkande that decided a linked proposition, or a tiered budget entry, relevance `full`/`partial`; no motion; no proposal text) and at least one Återstår line. Motverkar under them if it has lines. |
| `fulfilled`, `broken`, `unfulfilled`, `abandoned`, `expired`, `unassessed`, `no_evidence`, `not_assessable` | Never.                                                                                                                                                                                                                                                                            |

Klart lines that are not decided (resting on an inquiry, a directive, a proposal, a motion or a
vilande decision, or worded as a proposal) are not shown. So Klart is never empty and there is no empty line for it, and a fulfilled promise
has no "Inget." or in-force line: the box shows the verdict and its reasoning only. A `progress`
record written under the earlier, wider rules (lists on `fulfilled`, `broken` and the rest, or a
Klart line citing a proposal) stays valid data; the page simply does not show it, and
`tools/write-analysis.ts` removes it on its next run over the promise. Before this rule, 14
current records showed lists; after it, 1 does (the two that still passed the first version of
the rule were rewritten under v6: one now has a decided Klart line, the other is `omitted`).

**Opposition promises** (every party in opposition): Klart lists only what is decided on the
matter (a law, or a Riksdag decision on a linked proposition), never the party's own motion or a
reservation it signed: those are proposals (`hemsida-144y`).
Återstår lists only gaps in the party's own steps measured against its promise. It never lists
steps that only a government can take ("Regeringen har inte lagt fram något förslag"), because the
party is not judged by them. An opposition promise where the party has not acted gets no
`progress` field.

#### Rules for a line (enforced by the schema where possible, the rest by the generator)

1. **Klart** lines state a part that is decided, measured with the starting-point rule. Every
   line cites at least one decided document (an issued law, a betänkande that decided a linked
   proposition and is not vilande, a tiered budget appropriation) with relevance `full` or
   `partial` (`hemsida-144y`), cites no motion and does not describe a proposal ("föreslår"); a
   line resting only on a directive, an inquiry, a proposal or a motion is rejected and the step
   goes under Återstår. A `contradicts` document is never cited under Klart. A proposal that changes
   nothing from the starting point goes under Återstår, not Klart.
2. **Återstår** lines state a concrete step or result still missing for the promise to be met
   ("Elskatten behöver sänkas under 36,0 öre per kilowattimme, nivån när löftet gavs.",
   "Riksdagen behöver besluta om lagen."). The first line is the biggest gap. No commentary on
   what a document does or does not change, no consultation bodies' or critics' wishes, no line
   that repeats another (owner feedback, 2026-12-26; `remainingLineProblems` in
   `tools/lib/analysis/checks.ts`). A line that says something is missing from a document ("finns inte
   med", "saknas") must cite that document and pass `tools/audit-absence-claims.ts`, like verdict
   reasoning (`hemsida-6vh`).
3. **No lists that only repeat** (owner rule, 2026-12-26): when the lists would only repeat the
   verdict reasoning or restate the promise (a single-part promise with nothing done), the
   generator writes `progress` with `omitted: true` and no lines, and the box shows no lists. The
   lists are worth showing when the promise has several parts or concrete steps, some done and
   some not.
4. **Motverkar** lines cite a `contradicts` entry. Same wording as the timeline's "Motverkar".
5. **Order:** no text opens with a conclusion such as "propositionen ändrar inte skatten". What is
   proposed or decided comes first (from what level, to what, from when), then what it means
   against the level when the promise was made; a change measured only against what would
   otherwise have applied (the indexed level) must also say that the level is the same as when the
   promise was made (`conclusionFirstProblems`, `startingPointProblems`).
6. Plain statements, 20–220 characters, no verdict labels, no adjectives of judgement ("bara",
   "endast", "äntligen", "tyvärr"), no "förslaget är bara ett förslag", no criticism of timing
   during a running term. A figure in a line must appear in the cited document's text.

#### The electricity tax example under the starting-point rule

Under the `hemsida-144y` rule this promise shows **no lists** at all: nothing is decided, so
the box is the verdict and its reasoning only. The sketch below is the earlier design, kept for
the starting-point wording of the Återstår lines.

```
VÅR BEDÖMNING  [Pågår]  [AI]
Regeringen har föreslagit att elskatten ska vara lika hög som när löftet gavs.
Det är ingen sänkning.                              (reasoning after hemsida-k75u)
──────────────────────────────────────────────
■✓ Klart                          ⬚ Återstår
Dokumenten visar inget som är      • En sänkning av elskatten. Förslaget håller
genomfört ännu.                      skatten på 36,0 öre per kilowattimme, samma
                                     nivå som 2026.              Prop. 2026/27:34
                                   • Den årliga uppräkningen efter
                                     konsumentprisindex ligger kvar.   Prop. 2026/27:34
```

The second Återstår line is an absence claim about the proposition and passes the absence audit
only if the proposition's text supports it; otherwise the generator drops it. "Riksdagen har inte
röstat om förslaget" is left out: the vote would not deliver the promise either way.

Superseded for this promise by the owner's rules of 2026-12-26 (rules 2, 3 and 5 above): the
lines above are commentary, not steps still missing, and a single-part promise with nothing done
gets `omitted: true` and no lists; the reasoning above the box carries the answer.

### Analys page template

```
article  container mx-auto max-w-3xl px-4 py-8 md:px-6 md:py-12

← Sänk elskatten                                         text-sm muted
                                                          mt-6
(C) Centerpartiet · Vallöfte 2026 · [Pågår] · Analys      meta row, text-sm muted
                                                          mt-4
Sänk elskatten                                            h1
                                                          mt-6  (24 px)
Vad betyder det?                                   [AI]   h2 + tag right
<text>                                                    mt-3
VEM PÅVERKAS?                                             h3 label, mt-6
 Hushåll           <text>                                 dl, mt-2
 Industri och …    <text>
                                                          mt-10 (40 px)
Perspektiv                                         [AI]
Om löftet                                                 h3, mt-3 (first) / mt-8
┃━━━━━━━━━━━━━━━━━━━━━━━┃ ┃━━━━━━━━━━━━━━━━━━━━━━━┃       columns from md, stacked below
+ Positivt perspektiv     − Negativt perspektiv          h4
<text>                    <text>
│ "quote"                 │ "quote"
 Remissinstanser · Prop.   Reservation (S) · Bet.
Om genomförandet                                          h3, mt-8
… same …
                                                          mt-10
Kostnad och effekter                               [AI]
Ur regeringens konsekvensanalys i prop. 2026/27:34.       text-sm muted, mt-3
━━━━━━━━━  ━━━━━━━━━  ━━━━━━━━━                           3 columns from sm, 1 below
0,15 mdkr  0,10 mdkr  44 kr
<text>     <text>     <text>
• <effect sentence>                                       list, mt-6
                                                          mt-10
Ideologiska perspektiv                             [AI]
Så kan politiska idétraditioner se på löftet. …        text-sm muted, mt-3
Texterna beskriver tankesätt, inte vad partierna tycker.
 Liberalism    <text>                                      dl, 9rem label column from sm
 Konservatism  <text>
 Socialism     <text>
 Ekologism     <text>
                                                          mt-12
← Tillbaka till löftet                                    text-sm
```

The meta row reuses `PartyChip size="inline" decorative` and `VerdictBadge`, the same as the
promise page's top row; "Analys" is the last item. The verdict badge is context, not a link.

### Visual spec

All values are existing classes on the promise and agreement pages.

| Element                                 | Classes                                                                                                                                                                                                                                     |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Page width                              | `max-w-3xl` (no sidebar; a reading column)                                                                                                                                                                                                  |
| h1                                      | `font-serif text-3xl font-bold tracking-tight md:text-4xl [overflow-wrap:anywhere]` (promise page line 182)                                                                                                                                 |
| Meta row to h1                          | `mt-4`                                                                                                                                                                                                                                      |
| h1 to first section                     | `mt-6` (24 px). Not 48–52 px as in the mockup                                                                                                                                                                                               |
| Between sections                        | `mt-10` (40 px), as "Vad har hänt?"                                                                                                                                                                                                         |
| Section h2                              | `font-serif text-2xl font-semibold`, in `flex items-center justify-between gap-3`, `AiTag` last                                                                                                                                             |
| h2 to content                           | `mt-3`                                                                                                                                                                                                                                      |
| h3 pair heading (Om löftet)             | `font-serif text-lg font-semibold`; `mt-3` when first in its section, `mt-8` after a pair                                                                                                                                                   |
| h3 label (Vem påverkas?)                | `mt-6 text-xs font-semibold uppercase tracking-wider text-muted-foreground` (the `sideTitle` style)                                                                                                                                         |
| h4 side heading                         | `font-serif text-base font-semibold` with the mark `+` or `−` in `font-mono`                                                                                                                                                                |
| Side column                             | `border-t-4 border-foreground pt-3`; grid `gap-6 md:grid-cols-2`                                                                                                                                                                            |
| Quote                                   | `mt-3 border-l-4 border-foreground pl-4 font-serif italic`; caption `mt-1 text-sm text-muted-foreground`, designation linked to the document URL                                                                                            |
| Figure                                  | `font-serif text-4xl font-bold leading-none` with the unit `text-lg font-semibold`; column `border-t-4 border-foreground pt-2 text-sm`                                                                                                      |
| Body                                    | base size; secondary `text-sm text-muted-foreground`                                                                                                                                                                                        |
| Klart / Återstår heading (promise page) | `h3`, `text-sm font-semibold`, marker `size-5` before it                                                                                                                                                                                    |
| Klart / Återstår lines                  | `mt-2 grid gap-2 text-sm`; citation `text-xs text-muted-foreground underline underline-offset-2 whitespace-nowrap`                                                                                                                          |
| Link card                               | `mt-4 flex min-h-11 items-center justify-between gap-3 border-2 border-foreground p-4 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring`; title `font-semibold`, second line `text-sm text-muted-foreground`, arrow `aria-hidden` |

**State markers, never verdict colours.** They reuse the shapes of the timeline markers
(`src/components/ui/timeline-marker.tsx`), so the same concept looks the same on the page:

- Klart: a filled `bg-foreground` square with a tick in `text-background`.
- Återstår / Inte genomfört: a dashed square, `border-2 border-dashed border-[var(--dashed)]`,
  like the timeline's "missing" marker.
- Motverkar: the timeline's `against` marker (dashed, rotated, `--evidence-contradicts-border`).

Markers are `aria-hidden`; the headings carry the meaning. Perspective sides use `+` / `−` and no
colour at all. Every colour comes from existing tokens, so dark mode needs nothing new; check the
dashed border against `--background` in both modes with `src/lib/contrast.test.ts`.

**AI tag.** One small tag on the right of each analys section heading, and nothing else about AI
on the page. Shown only when that section was written by a model (`by: "ai"`); a hand-written
section has no tag. The popup needs its own text, so `AiTag` gets a `kind` prop (`verdict`
default, `text`) and `Layout.astro` renders a second shared tooltip element:

> Den här texten är skriven av en AI-modell (Claude) och har inte granskats av en människa. Den
> kan innehålla fel. Läs dokumenten och gör din egen bedömning.

**320 px.** Everything stacks: list columns below `sm`, perspective columns below `md`, figures
below `sm`, the ideology `dl` puts the label above the text below `sm`. Long designations wrap
(`[overflow-wrap:anywhere]` on the citation, not `nowrap`, below `sm`). Run
`tools/check-mobile-overflow.mjs` on one promise page and one analys page.

**No client JavaScript.** Everything is static HTML; `<details>` for "Hela motiveringen".

### Sections: content, inputs, grounding, empty state

Common to every section: input is only the promise's source page (manifesto or agreement text,
`tools/out/<source-id>.txt`), its verdict and reasoning, its agreement entries and its Riksdag
evidence documents (cached full text), wrapped as untrusted data. No search, no news. Quotes are
verbatim and checked against the full text of the cited document. Every figure in a text must
occur in a cited document. Banned everywhere: verdict labels, document ids in prose, words about
"underlaget"/"utdrag", em dash, time criticism during a running term, and absence claims without
a cited document. The starting-point rule applies: any text that describes a change states the
net change from when the promise was made first.

| Section                    | Shows                                                                                                                                                        | Grounding                                                                                                                                                                                                                                                                                                                                                                                                 | Missing / empty                                                                                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Vad betyder det?**       | 60–700 characters explaining in plain words what the promise and, if any, the proposal or law mean in practice. Optional "Vem påverkas?" list of 2–5 groups. | Describes, never evaluates. `cites` lists the documents it uses (at least one). Each "Vem påverkas?" line cites a document and its figures must occur there; no group may be invented from general knowledge.                                                                                                                                                                                             | Section hidden. A page needs this section or at least one Perspektiv pair, otherwise no `analysis`.                                                                  |
| **Perspektiv**             | From PR #579: "Om löftet" pair (both sides or none), then "Om genomförandet" pair (one side may be missing).                                                 | PR #579's rules unchanged: verbatim quotes on both sides or neither, `ownActs` gate for opposition, execution measured against the promise only, no unquoted absence claims in the execution pair.                                                                                                                                                                                                        | Section hidden when neither pair exists. A missing execution side shows one muted line: "Dokumenten ger inget underlag för ett negativt perspektiv." (or "positivt") |
| **Kostnad och effekter**   | Up to 3 figures (value, unit, one sentence) and up to 4 effect sentences.                                                                                    | Only from the impact assessment (konsekvensanalys) of an attached `prop`, `sou` or `ds` with relevance `full` or `partial`. Every figure carries a verbatim quote containing that number from the cited document. The lead line names who made the estimate: "Ur regeringens konsekvensanalys i prop. …" / "Ur utredningens konsekvensanalys i SOU …". The model may not compute, add or convert figures. | Section hidden: no such document, or the document's assessment says nothing about this promise. Never "Inga uppgifter".                                              |
| **Ideologiska perspektiv** | One or two sentences each for up to four traditions.                                                                                                         | See below. Has no document source.                                                                                                                                                                                                                                                                                                                                                                        | Each reading on its own (hemsida-7gt3). Section hidden when none.                                                                                                    |

#### Traditions without a reading (hemsida-mu5g, prototype)

All four traditions are accounted for wherever the section shows. A tradition that is divided on
the promise may have a short note in `ideology.divided.<tradition>`, shown quieter in its place.
Every other tradition without a reading (no connection, reading or note screened out, writer
failure) is named in one computed line at the end, "Vi har ingen läsning för …", which is
never stored. A promise with no reading and no note has no section. The notes are written and
screened by `tools/lib/analysis/divided.ts`; a dropped note is rewritten once.
`write-analysis --notes-only` adds them to a current analysis without touching anything else.

#### Can "Ideologiska perspektiv" be kept honest?

Not in the sense the other sections are. Every other text on the site can be checked against a
document. An ideological reading cannot: no document says what conservatism thinks of an
electricity tax cut. The choice of traditions is itself an editorial choice, and whichever
tradition reads as kindest to a promise will read as the site's view. I think it can be made fair
and harmless, but not grounded. That is the bar this section can meet:

- **A fixed set, shown in a fixed order on every page**: Liberalism, Konservatism, Socialism,
  Ekologism (the traditions Swedish civics teaching uses). The order never changes with the
  promise.
- **Each reading on its own; silence over stretching** (owner decision 2026-12-26, hemsida-7gt3,
  replacing the earlier "all four or none"). A tradition is included only when it has a direct,
  non-forced stake in what the promise does, built from its own core concerns. A reading that
  dresses a generic argument for or against the promise (often the negative perspective's) in a
  tradition's name, or adds a "samtidigt kan ..." hedge for balance, is left out. With none left
  the section is dropped. Forcing all four made the weak ones stretch; an empty slot is better.
  After the deterministic checks, a second model call (`tools/lib/analysis/ideology-screen.ts`,
  Sonnet by default) reads each reading against the promise, the meaning, effects and perspective
  texts, and can only drop readings, never add or rewrite one. It names four faults (borrowed from a
  document or party, balanced, restates the promise, generic) and keeps a reading only without any.
  Silence over stretching.
- **No facts of its own.** Every factual claim in it must already be on the page in "Vad betyder
  det?" or "Kostnad och effekter"; the generator checks figures and named measures against those
  two sections. No party names, no politicians, no "partiet".
- **Describes reasoning, never a conclusion.** "Den som … kan …" and "En liberal läsning lägger
  vikt vid …", not "Liberaler är emot". A text may name both what the tradition would value and what
  it would question, but only when both follow from the tradition's own values; no tension is
  added for balance.
- **Similar length:** the texts given within ±30% of each other in characters.
- **One framing line** (not about AI): "Så kan politiska idétraditioner se på löftet. Bara
  traditioner med en tydlig koppling till löftet tas med. Texterna beskriver tankesätt, inte vad
  partierna tycker."

**Silence over stretching in the other sections** (hemsida-lhcx). The perspectives writer stays
on the promised measure and leaves a side empty rather than crediting a neighbouring step or
naming a shortfall that is none; effects figures are of the part that does what the promise says.
`meaning` and `affected` may not say how far the work has got ("hittills", "än så länge", "ännu",
"fortfarande", "återstår") while the term runs. After the checks a second model call
(`tools/lib/analysis/stretch-screen.ts`, Sonnet by default) reads each fresh side, figure and note
against the same material and can only drop it (faults: elsewhere, unsupported, beside). The pair
rules then apply: the promise pair goes when one side does, and a lone execution side loses its
quote (or goes too, if it says something is missing). If the call fails, the stored `analysis` is
left unchanged and the run is `incomplete`. It costs about 0.06–0.10 USD a promise, inside
`--max-cost` (in CI, `--analysis-max-cost`), so a capped run rewrites fewer analyses.

Measured with `tools/eval-stretch-screen.ts` on 27 promises of PR #603 (one run; `tune` cases were
read while writing the instructions, `held` ones only scored): stretched items shown 3 of 22 (tune)
and 1 of 15 (held), smaller stretches 0 of 7, unfaulted items still shown 40 of 52 and 14 of 25,
some of those lost with their pair. The labels come from a review that only named faults, so an
unfaulted item is not proven good.

Shipping rule: the owner reads it on the sample run before backfill. If any of the sample texts
reads as an opinion about the promise, cut the section rather than tune the prompt.

### Data shape

Two new optional top-level fields in the promise file, each with its own Zod schema in
`src/schema/` and wired into `promiseSchema`. Both are optional, so every existing file is valid
unchanged and no backfill is needed.

```json
"progress": {
  "basis": "0313fb0121fc2ba9",
  "date": "2026-12-26",
  "by": "ai",
  "model": "claude-sonnet-5-5",
  "done": [],
  "remaining": [
    { "text": "En sänkning av elskatten. Förslaget håller skatten på 36,0 öre per kilowattimme, samma nivå som 2026.", "cites": ["HE0334"] }
  ],
  "against": []
},
"analysis": {
  "basis": "0313fb0121fc2ba9",
  "date": "2026-12-26",
  "model": "claude-sonnet-5-5",
  "meaning":     { "by": "ai", "text": "…", "affected": [{ "group": "Hushåll", "text": "…", "cites": ["HE0334"] }], "cites": ["HE0334"] },
  "perspectives":{ "by": "ai", "promise": { "positive": {…}, "negative": {…} }, "execution": {…} },
  "effects":     { "by": "ai", "doc": "HE0334", "figures": [{ "value": "0,15", "unit": "mdkr", "text": "…", "quote": "…" }], "notes": ["…"] },
  "ideology":    { "by": "ai", "liberalism": "…", "conservatism": "…", "socialism": "…", "ecologism": "…" }
}
```

Schema checks:

- `progress` (schema, unchanged by `hemsida-144y` so older records stay valid; which records the
  page shows is the stricter display rule in "What the lists show"): not allowed on `unassessed`,
  `no_evidence` or `not_assessable`; `fulfilled` needs `done` ≥ 1 and
  `remaining` and `against` empty; `partially_fulfilled` needs `done` ≥ 1 and `remaining` ≥ 1;
  `broken` needs `against` ≥ 1; at most 4 lines per list; every `cites` entry is a `dok_id` (or
  budget/statistic reference) of the promise's own evidence; `done` cites only `full`/`partial`,
  `against` only `contradicts`; `done` and `against` lines need at least one cite.
- `analysis`: at least `meaning` or a `perspectives` pair; `perspectives` keeps the rules of
  `src/schema/perspectives.ts` from PR #579; `effects.doc` is an attached `prop`/`sou`/`ds`;
  `ideology` has one to four of the tradition keys; `analysis` only on a promise with a Riksdag evidence document
  (stricter than #579's `hasPerspectiveMaterial`, which also allowed agreement-only promises; the
  owner limited the backfill to promises with Riksdag documents).
- `by` is `"ai"` or `"human"`; `model` is required when any section is `"ai"`.

### Staleness

Both fields carry `basis`, PR #579's fingerprint (`perspectivesBasis`, renamed `evidenceBasis`
and moved to `src/schema/basis.ts`): verdict value and reasoning, source reference, and each
evidence entry (for Riksdag documents only `kind`, `dok_id`, `relevance`, `note`, so filling in
votes does not count as a change).

- **`progress` stale:** the promise page renders the box exactly as today (reasoning lead and
  details, no lists, no "Hela motiveringen" disclosure). Nothing stale is shown and nothing
  breaks.
- **`analysis` stale:** the promise page hides the link card. The analys page is still built (a
  shared link keeps working) but shows only the header and this notice, with `noindex`:

  > Löftet har fått nya belägg eller en ny bedömning sedan analysen skrevs. Vi visar analysen
  > igen när den är omskriven. [← Tillbaka till löftet]

- A term ending does not by itself make a list stale; the heading switches from Återstår to Inte
  genomfört at build. The term-end sweep changes verdicts to `expired`, which does.

### How the lists get filled going forward

No backfill of the database. The fields are written:

1. **Once, for the backfill the owner approved:** the about 103 current-term promises with Riksdag
   documents get both `analysis` and `progress` in one run of the generator (PR 3).
2. **From then on, by the incremental pipeline:** `tools/riksdag-incremental.ts` gets a final step
   that runs the progress writer on every current-term promise whose `progress` is missing-but-
   eligible or stale after the run's verdict and evidence changes, under the run's `--max-cost`
   (one short call on a slimmed prompt: about 0.04 USD per promise on Sonnet in the
   `hemsida-agri` measurement, down from about 0.10 with the full material). The same step rewrites a stale `analysis`
   only for promises that already have one, under a separate cap; when the cap is hit it leaves
   the analysis stale, which the page handles.
3. The data-PR review (`tools/review-data-pr.ts`) sees the new lines in the diff and judges them
   against the line rules above, as it judges reasoning. When it reverts a promotion, the file
   revert takes the `progress` field with it, or the basis no longer matches; either way nothing
   wrong is shown.
4. **Older terms and promises nobody touches** keep no `progress` and look as today. The
   submission pipeline does not write it in this round (follow-up bead if wanted).

### Reusing draft PR #579

| From #579                                                                                                   | Fate                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `src/schema/perspectives.ts`, tests                                                                         | Keep as the `analysis.perspectives` sub-schema; move the fingerprint to `src/schema/basis.ts`                                     |
| `perspectives` top-level field in `promise.ts`                                                              | Replace with `analysis` (and add `progress`); `checkPerspectives` becomes `checkAnalysis`                                         |
| `src/lib/perspectives-view.ts`                                                                              | Keep `perspectivesView` (quote link resolution) for the analys page; drop `splitLead`/`lead`/`rest` (no teaser layouts)           |
| `VariantB.astro`                                                                                            | Basis of the Perspektiv section, with the radio tabs removed: both pairs in order, stacked                                        |
| `VariantA`, `VariantC`, `PerspectivesBlock`, `Header`, `?perspektiv=` switch, `PUBLIC_PERSPECTIVES_VARIANT` | Delete                                                                                                                            |
| `Quote.astro`                                                                                               | Keep                                                                                                                              |
| `tools/lib/perspectives.ts` (prompt, checks, `ownActs`, passages)                                           | Keep; becomes one section writer of `tools/write-analysis.ts`; its checks become the shared check set for every section           |
| `tools/write-perspectives.ts`                                                                               | Rename to `tools/write-analysis.ts` with `--sections meaning,perspectives,effects,ideology,progress`, `--stale-only`, `--dry-run` |
| The 13 sample promise files                                                                                 | Regenerate under the new field shape in PR 1                                                                                      |
| `docs/design/perspectives.md`                                                                               | Fold its generation and cost sections into `docs/data-model.md` or a short `docs/analysis.md`; point to this doc for presentation |

Close #579 unmerged once PR 1 is open, linking to it.

## Analys on a decision (`hemsida-5l60.15`)

The decision page (`/beslut/<id>/`) gets its own purple Analys section, written by `tools/write-decision-analysis.ts` into the decision's text file (`docs/data-model.md`, "Decision texts"). It is the site drawing conclusions from the documents and the vote, not a second summary.

| Section                         | Says                                                                                                                           | Left out when                                                    |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| Vad beslutet betyder            | What changes, from what to what and from when; what the bill says it costs or does, as the government's estimate               | nothing survives the checks                                      |
| Löftena och rösterna            | The linked promises against how their parties vote: a vote against an own promise, how much of a promise the decision delivers | all that can be said is that the parties with promises voted yes |
| Vad oppositionen vill i stället | The alternatives in the reservations                                                                                           | nobody proposes an alternative                                   |

Rules: present tense, flowing text, no hedging, nothing the page already shows, no parties without a part, leave a section out rather than stretch it. The writer sees the decision file, the vote tables, the linked promises, passages of the proposition, its impact assessment and the committee's text, and every reservation and särskilt yttrande whole. The check sees the same and, besides, the whole betänkande and the bills without their annexes (a budget bill: the betänkande's utgiftsområde). The reservations and särskilda yttranden are cut out of the betänkande by their headings, since the shared paragraph annotator stops calling them reservations at "Förslag till riksdagsbeslut". The page shows it in a purple card between the riksdag's summary and the promises (`src/components/decision/DecisionAnalysis.astro`, view logic in `src/lib/decision-analysis-view.ts`, `hemsida-5l60.16`): the first section present titles the card, the cited documents are listed under the text, a stale, empty or absent record shows nothing, and on a decision that has ended the status line stands above the text.

## Cut or merge

- **Cut** the perspectives block from the promise page and all three layout variants; the
  perspectives live only on the analys page.
- **Cut** tabs, the table of contents and "Liknande löften" from the analys page.
- **Cut** "Riksdagen har inte röstat"-style step lines whenever the proposal would not deliver the
  promise anyway (starting-point rule). Step lines exist only where they describe the gap.
- **Cut** the verdict colour from the Klart marker.
- **Cut** agreement-only promises from the analysis scope (they came back empty in #579's run
  anyway).
- **Merge** the reasoning details into "Hela motiveringen" on promises that have lists, so the box
  does not grow.

## Priority list (three PRs)

### PR 1 — schema, generator and sample data

Files: `src/schema/basis.ts`, `src/schema/progress.ts`, `src/schema/analysis.ts` (with tests),
`src/schema/promise.ts`, `src/schema/perspectives.ts` (from #579), `tools/lib/schema.ts`,
`tools/write-analysis.ts`, `tools/lib/analysis/*.ts` (from #579's `perspectives.ts`, tests),
about 20 sample promise files, `docs/data-model.md` (field docs, line rules, starting-point rule
reference), `AGENTS.md` (command line).

Acceptance:

- Every existing promise file validates unchanged; `pnpm test` covers each schema rule above
  (verdict-dependent list rules, cite targets, all-four ideology, effects doc kind, Riksdag
  document required, `by`/`model`).
- `write-analysis --dry-run` builds prompts without network; the real run on ~20 current-term
  promises (mix of verdicts, government and opposition, including the electricity tax and the
  constitution promise) writes valid fields and a cost report.
- Checks reject: unverifiable quotes, figures not in the cited document, absence claims without a
  cite, time words in progress lines, ideology facts not on the page, a non-empty Klart for a
  zero-net-change promise (the electricity tax sample has `done: []`).
- Owner has read the sample output (including ideology) before PR 3; the site is unchanged in this
  PR.

### PR 2 — site: Klart / Återstår and the analys page

Files: `src/pages/lofte/[id].astro`, `src/pages/lofte/[id]/analys.astro` (new; or
`src/pages/lofte/[id]/analys/index.astro`), `src/components/analysis/*.astro` (Meaning,
Perspectives from VariantB, Effects, Ideology, Quote), `src/components/ProgressLists.astro`,
`src/components/ui/ai-tag.tsx`, `src/layouts/Layout.astro` (second tooltip),
`src/lib/timeline.ts` (`analysisPath`), `src/lib/progress-view.ts` (+ test: headings per term
state, empty lines, anchors), `src/lib/seo.ts` (analys title, breadcrumb).

Acceptance:

- A promise without `progress` renders byte-identical verdict-box markup to `main` (snapshot or
  diff of `dist/` for a sample of pages).
- With current `progress`: lists, markers, anchors to timeline entries, "Hela motiveringen"
  disclosure; heading "Inte genomfört" on an ended term; empty-state lines as specified.
- Analys page renders the four sections in order with the specified spacing (h1 to first section
  `mt-6`, sections `mt-10`), AI tag right of each h2 only for `by: "ai"` sections, text-variant
  popup; stale analysis shows the notice page with `noindex` and no link card on the promise page.
- No horizontal scroll at 320 px (`check-mobile-overflow.mjs`), light and dark; contrast test
  passes; no new client JavaScript.
- Copy review (`copy-reviewer`) on all new strings.

### PR 3 — backfill and keeping it current

Files: the ~103 current-term promise files, `tools/riksdag-incremental.ts` (final progress and
analysis step, cost caps, `--fake` coverage), `tools/lib/data-review/` (line rules in the review
prompt), `docs/riksdag-linking.md`.

Acceptance:

- Backfill run report: count written, skipped (`nothing_to_say`), failed, tokens and cost; every
  file validates; absence audit run on all progress and perspectives lines.
- The incremental pipeline in `--fake` mode writes `progress` for a changed promise and leaves an
  analysis stale when its cap is zero; `--dry-run` lists the planned writes.
- Data review judges progress lines; a reverted promotion leaves no stale lists shown.
- If the owner cut ideology after the sample, the section is removed from generator and schema
  here.

Follow-up beads (not part of the three): progress lines from the submission pipeline; a
section-level basis if whole-analysis staleness hides too much after weekly runs.

## Open questions for the owner

1. **Ideologiska perspektiv:** keep it after reading the sample, with the four traditions
   Liberalism, Konservatism, Socialism, Ekologism (or another set, e.g. adding feminism), all four
   or none? My view is that it can be fair but never grounded. (Later decided, 2026-12-26: kept, but each
   reading on its own and only where the tradition has a direct stake; see above.)
2. **Naming:** "Klart" (as in the mockup and bead) or "Färdigt"? And "Inte genomfört" for the
   list after the term ends?
3. **Stale analysis:** a notice page (proposed, keeps shared links working) or no page until it is
   rewritten?
4. **Kostnad och effekter:** only the government's or inquiry's own impact assessment (proposed),
   or also figures from reservations and motions, attributed?
5. **Going forward:** may the weekly pipeline spend on rewriting stale analyses (proposed: a
   separate small cap), or only on the progress lists? Current state: the pipeline ships with the
   proposed separate cap, 1 USD when neither the dispatch input nor `vars.ANALYSIS_MAX_COST_USD` is
   set (`resolveAnalysisMaxCostUsd`); setting the variable to 0 turns the rewrite off. Rewritten
   analyses are not judged by the data review yet (`hemsida-rwlq`).
