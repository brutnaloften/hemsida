# Nation / Region / Kommun: top-level tabs

Epic `hemsida-iemu`. Proposal of 2026-12-31, updated with the owner's decisions of 2027-01-01: where
the tabs sit and how they look (sections 1 and 2; tabs above the header were rejected), older periods,
when the tabs go live, and the marked places. The tabs are built behind a flag (`hemsida-iemu.1`,
`src/lib/local-levels-config.mjs`; `PUBLIC_LOCAL_LEVELS=true` turns them on in a preview); the pages
they lead to are their own beads.

## Mockups

Outside the repo, in `/home/andreas/projects/brutnaloften/saved-mockups-2027-01-01-tabs/`
(`mocks/` HTML, `shots/` screenshots). The chosen design:

| View    | Kommun                      | Nation                             |
| ------- | --------------------------- | ---------------------------------- |
| Desktop | `desktop-2-shared-row.html` | `nation-desktop-2-shared-row.html` |
| Phone   | `mobile-alt2-kommun.html`   | `mobile-alt2-nation.html`          |

The other files are rejected alternatives or older page mocks (the pickers, the place and meeting
pages); where those show tabs or a place bar, sections 1 and 2 below win. The mocks' stylesheet is
an old copy of the site's, so take sizes and corners from the current site, not from them.

## Goal

A visitor who cares about their own kommun or region gets to it in two steps (tab, then place) and
sees what its council decides. A visitor who came for national politics notices nothing except
three cells at the period picker, and every existing URL still works.

## Findings

What the current code and the research mean for this design:

1. **The header is `fixed`** (`src/components/Navbar.astro:43-44`) with a spacer above it. A
   row added inside it would stay pinned on a phone screen. The tabs therefore sit under the
   header, with the period bar, and scroll away with it; the header does not change.
2. **Navigation assumes one level.** `Navbar.astro:27-41` and `navTermHrefs`
   (`src/lib/terms.ts`) build every link from the base and the term. `segments[0] === 'lofte'` and
   `'motion'` fail for a page under `/kommun/<x>/`.
3. **Parties are a closed list of eight** (`PARTIES`, `src/schema/promise.ts:20`), and Göteborg
   alone has a ninth in the council (Demokraterna, 6 of 81 seats). Uppsala, Malmö and others have
   local parties too.
4. **Council decisions rarely have a vote.** In the Borås minutes of 14 December 2026 no
   decision shown in the mocks has a recorded vote (some say "utan omröstning", some say nothing), and the parties' positions show only as
   reservations. The national row, built around a vote bar, would be empty most of the time.
5. **Volume.** Botkyrka has 1,073 council items over 2023-2026, about 270 a year. At that rate 200
   kommuner give about 54,000 items a year. One page per decision, as for the Riksdag, would run
   into the 1 GB limit of GitHub Pages. One page per meeting is about 2,000 pages a year (assuming
   ten meetings each).
6. **Two kommuner get the same slug.** Habo (Jönköpings län) and Håbo (Uppsala län) both become
   `habo`. It is the only collision among the 290 (checked against SCB's list).
7. **Gotland is in both lists** but has one council, so two pages would show the same content.
8. **"i" is not always right.** It is "på Gotland" and "på Lidingö", so the preposition has to be
   data, not a template.
9. **Row layout.** `src/components/DecisionRow.tsx` puts date, committee, number, result, bar,
   figures and chips inline, against the owner's layout rule. The local rows follow layout A from
   `hemsida-kw8y` instead.

## Proposal

### 1. The tabs

Three cells, Nation, Region and Kommun, under the header. The header keeps its layout, with the
logo first. They are links in `<nav aria-label="Nivå">` with `aria-current="true"`, not ARIA tabs,
since each loads a page.

The period picker stays exactly as `src/components/PeriodBar.astro` has it today: segments on
desktop, a dropdown on phones, and no "Period" label on phones.

The tabs are part of the period bar, so a page without one (a promise, Budget, Om metoden) has no
tabs. National pages of older terms have none either.

- **Wide screens (from 1024 px):** the three cells are on the right of the period bar, separated by
  vertical lines.
- **Narrower:** a full-width row of three equal cells under the period row, with lines between them.
  Three periods and the cells do not fit on one row below 1024 px.

| Property        | Value                                                                      |
| --------------- | -------------------------------------------------------------------------- |
| Bar, unselected | the muted grey (`bg-muted`), `muted-foreground` text, a line at the bottom |
| Selected        | white (the page background), `foreground` text, **no** line under it       |
| Flows into      | the place row, also white; on Nation (no place row) the page itself        |
| Size            | 150 px wide (128 px below 1280 px), at least 61 px; stacked, 48 px high    |
| Text            | 15 px, weight 500, selected 600                                            |
| Corners         | 4 px as everywhere on the site; the mocks' cells are divided by lines only |
| Contrast        | unselected text 6.3:1 light, 7.4:1 dark                                    |
| When scrolling  | the cells scroll away with the period bar, the header stays as today       |

"White" means the page background token, so dark mode follows; the chosen design was not mocked in
dark. Without colour, the selected cell is told apart by its weight and the missing line under it.

Nation goes to `/`, Region to `/region/`, Kommun to `/kommun/`. The Kommun cell always opens the
picker, also from inside a kommun.

**Older periods** (owner 2027-01-01). Local data covers the current term only. A region or kommun
page still lists the same periods as a national page, and an older one leads to the place's own page
for that term (`/kommun/boras/2022-2026/`), which says we have no data for it. It is not a redirect to
Nation and not a 404, and the period picker there leads back. The pickers work the same way
(`/kommun/2022-2026/`). The tabs and the place row stay on those pages; that part is the architect's
reading, since the owner only named Nation pages as losing the tabs.

### 2. Header, period bar and place row

```
desktop
 Brutna Löften                              Beslut  Motioner  Om metoden  (tema)
 PERIOD  2022-2026  [2026-2030]            | Nation | Region | Kommun |
 KOMMUN Borås  Byt kommun

phone
 Brutna Löften      (tema) (meny)
 [2026-2030 ... v]
 |   Nation   |   Region   |   Kommun   |
 Borås  Byt kommun
```

- **The header links belong to the level.** Nation keeps today's links unchanged. Inside a place
  they are only the sections that place has: Löften, Beslut, Motioner, then Om metoden. On the
  pickers only Om metoden is left.
- **The place row** is its own white row under the period bar (and, on phones, under the cells),
  with a line at the bottom. It is on every page of a place, and the place name links to its
  overview. "Byt kommun" links to the picker, so no script is needed. The label in front of the
  name ("Kommun") shows on desktop only. Nation has no place row.
- **"Föreslå ett löfte" is hidden** on Region and Kommun pages until the submission flow can take a
  place. Otherwise a local proposal ends up in the national pipeline.
- The logo always goes to `/`.

Details the mocks do not settle, for the implementation:

- The shared desktop row with three terms needs roughly 1000 px, and the mocks, which switch layout
  at 768 px, were not checked in between. It starts at 1024 px.

### 3. Picking a place

**Region:** a plain list of 21 names, three columns on desktop and one on a phone. No search.

**Kommun:** a search field, then the kommuner that have decisions, then all 290 grouped by region.

| State        | What the visitor does | Result                                                                                                          |
| ------------ | --------------------- | --------------------------------------------------------------------------------------------------------------- |
| Start        | types "sk"            | the lists are replaced by Skurup, Skellefteå, Skinnskatteberg, Skara, Skövde, each with its region to the right |
| Start        | types "goteborg"      | Göteborg; å, ä, ö and é match without the marks                                                                 |
| Start        | types "skåne"         | all 33 kommuner in Skåne (region names match from three letters)                                                |
| Typed        | nothing matches       | "Ingen kommun matchar sökningen."                                                                               |
| Start, phone | opens "Skåne"         | the region unfolds to two columns                                                                               |
| Start        | has no JavaScript     | the full list, all regions unfolded                                                                             |

Matching is on the start of a word. Regions are `<details open>`, and a small inline script folds
them below 768 px, which makes 21 rows instead of 290. The section "Med beslut eller motioner" goes
away once more than about 40 kommuner have data. No map: it is slow to use on a phone and hard to
make accessible. No location request and no remembered place.

**Marked places** (owner 2027-01-01). Places we may not fetch from are marked red in the picker, with
text or a symbol too, never colour alone, and their page says why: Region Skåne's site refuses
automated access, and the regions Blekinge, Sörmland, Uppsala and Västra Götaland publish through
OpenGov, whose `robots.txt` disallows automated clients. The page must not say that the second kind
blocks us. They are not ingested until the owner says otherwise.

A marked place has a page even without seats or a link to its minutes (five kommuner today), so that
the picker can lead to the reason.

**Gotland** is in both lists, and both lead to `/region/gotland/`. Both tabs are active there, the
place row says "Region och kommun", and it has both "Byt region" and "Byt kommun".

### 4. What a place page shows

The page grows with the data. A section that has nothing is left out, without a heading or a
"kommer snart".

| Stage        | Heading (h1)                        | Content                                          | Search engines                |
| ------------ | ----------------------------------- | ------------------------------------------------ | ----------------------------- |
| 1. Facts     | Så styrs Göteborg                   | seats, one sentence, link to the minutes, region | `noindex`, not in the sitemap |
| 2. Decisions | Beslut och motioner i Borås         | 5 decisions, 5 motions, then how it is governed  | indexed                       |
| 3. Promises  | Löften, beslut och motioner i Borås | the same, with Löften after Motioner             | indexed                       |

```
stage 2, desktop                                      phone: one column, same order
 Beslut och motioner i Borås
 Senaste besluten            Alla beslut   | Så styrs Borås
 Budget 2027    Fullmäktige säger ja       | ====----
 14 dec 2026    Utan omröstning            | Styre       37  M SD KD L
                Reserverar sig S V C MP    | Opposition  36  S V C MP
 ---------------------------------------   |
 Senaste motionerna          Alla motioner | Region
 En stad med…   Väntar på svar             | Källa
 1 dec 2026     Från V
```

- Stage 1 also works without seats: the heading is then just the place name.
- A region page lists its kommuner, and a kommun page links to its region.
- Stage 1 is worth a page because it answers "vem styr här?" and sends the visitor to the source.
  A place with neither seats nor a link to its minutes is plain text in the picker, not a link,
  unless it is marked (section 3).
- Promises come last on the page until most places have them. They use the same verdict badges
  and row as the national pages.

**Rows** (layout A, `hemsida-kw8y`): title and date to the left, outcome in a fixed 16 rem column to
the right, below the title on phones. One fact per line.

| Case                        | Right column                                                            |
| --------------------------- | ----------------------------------------------------------------------- |
| No vote                     | Fullmäktige säger ja / Utan omröstning                                  |
| No vote, reservations       | the same, then "Reserverar sig" and chips                               |
| Vote                        | Fullmäktige säger ja, bar, then Ja / Nej / Avstår with figure and chips |
| Minutes silent about a vote | only "Fullmäktige säger ja"                                             |
| Motion without an answer    | Väntar på svar / Från + chips                                           |
| Motion with an answer       | Fullmäktige säger ja / nej, or "Besvarad" / Från + chips                |

A reservation is not a no vote and is never drawn as one. Elections to posts, adjournments and
appointing people to check the minutes are left out of the lists.

Chips are filled for the parties that govern and outlined for the opposition, as nationally. A
local party gets a chip with its abbreviation, and the chip grows to fit up to four characters. The
full name is in `title` and screen reader text.

### 5. The meeting page

One page per meeting instead of one per decision. It lists every decision with its paragraph number
as an anchor, then the motions handed in. Every row on the overview and in "Alla beslut" links to
its anchor, which is marked with the yellow highlighter. A motion without an answer links to the
document at the kommun; one with an answer links to the decision.

### 6. URLs

The rule is one prefix in front of the national path. National URLs do not change.

| Page                   | URL                                                               |
| ---------------------- | ----------------------------------------------------------------- |
| National (all)         | unchanged: `/`, `/2026-2030/beslut/`, `/lofte/<id>/` …            |
| Pickers                | `/region/`, `/kommun/`                                            |
| Overview, default term | `/kommun/boras/`, `/region/skane/`                                |
| Overview, other term   | `/kommun/boras/2022-2026/`                                        |
| Decisions, motions     | `/kommun/boras/2026-2030/beslut/`, `…/motioner/`                  |
| Promises (stage 3)     | `/kommun/boras/2026-2030/lofter/`, `/kommun/boras/lofte/<id>/`    |
| Meeting and decision   | `/kommun/boras/mote/2026-12-14/`, `…/#p182`                       |
| Gotland                | `/region/gotland/`; `/kommun/gotland/` is a `Redirect.astro` stub |

- Slugs: lower case, å and ä to a, ö to o, é to e, space to hyphen. No "Region" or "kommun" in the
  slug: `vastra-gotaland`, `jamtland-harjedalen`, `upplands-vasby`.
- `habo-jonkoping` and `habo-uppsala` for Habo and Håbo. `/kommun/habo/` is not used.
- A second meeting on the same date gets `-2`.
- `/region/stockholm/` and `/kommun/stockholm/` are different councils; the prefix tells them apart.
- No `/nation/`. It would only duplicate `/`.

### 7. Swedish copy

| Where                | Text                                                                                                                    |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Tabs                 | Nation · Region · Kommun                                                                                                |
| Pickers, h1          | Välj region · Välj kommun                                                                                               |
| Search label         | Sök kommun                                                                                                              |
| Picker sections      | Med beslut eller motioner · Alla kommuner                                                                               |
| Place row            | Kommun · Region · Byt kommun · Byt region                                                                               |
| Overview sections    | Senaste besluten · Senaste motionerna · Så styrs {plats} · Region · Källa                                               |
| Section links        | Alla beslut · Alla motioner                                                                                             |
| Seats                | Styre · Opposition                                                                                                      |
| Seats, screen reader | Styret har {n} av {m} mandat                                                                                            |
| Stage 1              | Vi har inte lagt in några beslut från {plats} ännu.                                                                     |
| Source link          | Läs protokollen på {domän} · Protokoll på {domän}                                                                       |
| Region page          | Kommuner i regionen                                                                                                     |
| Meeting, h1          | Kommunfullmäktige i Borås 14 december 2026                                                                              |
| Meta, stage 2        | Se vad kommunfullmäktige {i plats} beslutar, vilka motioner partierna lägger fram och vilka partier som reserverar sig. |

## Cut or merge

- **No page per local decision and no page per local motion** to begin with. The meeting page
  carries both.
- **No "Budget" and no "Partier"** in the local header until there is something behind them.
- **No local search across all places.** A search over 290 councils needs its own design.
- **No numbers in the picker** (decisions per kommun). They would measure our ingest, not politics.
- **No tabs above or inside the header.** The owner rejected them; the cells share the period bar
  on desktop.

## Data requests

Needs a schema bead; nothing here is decided by this document.

- A place record: SCB code, level, name, official name, slug, region, "i"/"på" form, link to the
  minutes, seats per party and governing parties per term.
- Local parties with abbreviation and full name, outside `PARTIES`.
- On a decision: reservations per party, "no vote" versus "not stated", and a flag for procedural
  items.

Seats should come from Valmyndigheten and the governing parties from one national list, not from
290 separate sites. Whether such a list exists in usable form for 2026 is not checked.

## Priority list

1. **Level cells.** `PeriodBar.astro`, new `LevelTabs.astro`, `Navbar.astro` (links per level), a
   pure `src/lib/level.ts` (level and place from a path) with tests. Behind the flag until go-live.
2. **Place records and slugs.** Schema, content collection, the 290 + 20 records, a test for
   unique slugs. Includes the source for seats and governing parties.
3. **Pickers.** `src/pages/region/index.astro`, `src/pages/kommun/index.astro`,
   `src/lib/place-search.ts` with tests, the Gotland stub.
4. **Place page, stage 1.** `src/components/pages/PlacePage.astro`, `PlaceBar.astro`,
   `SeatSplit.astro`, `src/pages/{region,kommun}/[place]/index.astro`,
   `src/lib/sitemap-filter.mjs` and `noindex`.
5. **Local decisions: schema and one kommun** (Borås is among the easiest in the research).
6. **Meeting page and place page, stage 2.** `[place]/mote/[date].astro`, rows shared with
   `hemsida-kw8y`.
7. **Decision and motion lists per place.** `[place]/[term]/beslut.astro`, `motioner.astro`.
8. **A section "Regioner och kommuner" in Om metoden.** `src/pages/om-metoden.astro`; local
   headers link straight to it.
9. **Stage 3, promises.** Own design pass when the first local promises exist.

The row work in `hemsida-kw8y` should land first; the 4 px corners are already on main (#690). 1-4 need no
ingest from any council site.

## Go-live

Owner, 2027-01-01: the tabs are switched on when all regions and the 10 biggest kommuner (Stockholm,
Göteborg, Malmö, Uppsala, Linköping, Västerås, Örebro, Helsingborg, Jönköping, Norrköping) are in.
"In" means council decisions with votes, plus motions where the place publishes a list; local
promises can come later. A marked place counts as covered by its marked page. Until then everything
is behind the flag (`hemsida-iemu.30` turns it on).

## About the mock data

- Borås decisions, reservations, motions and seats are from the minutes of 14 December 2026, the
  vote list of 17 June 2026 and the research notes. Borås seats per party are from preliminary
  results. Seats for Göteborg and Västra Götaland are from the research notes.
- Huddinge, Nacka and Sundsvall under "Med beslut eller motioner" are placeholders. The governing
  parties in the 2022-2026 vote mock (S, C, L, MP) come from a search result and are not verified.
- The Nation mocks are the live start page with the cells added.
