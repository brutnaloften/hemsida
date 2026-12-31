# Riksdag open data API (data.riksdagen.se)

Exploration notes for epic `hemsida-4np` (bead `hemsida-4np.1`). Everything below was observed by running real requests against `https://data.riksdagen.se` on 2026-10-27, with small page sizes and about one request per second. Items marked **UNVERIFIED** were not confirmed. The API is read-only and needs no key. Where behaviour is inferred rather than shown, the text says so.

Responses are trimmed in the examples. Counts (`@traffar`) are live numbers from the day of exploration and will drift.

## Overview of endpoints

| Purpose                            | URL pattern                                                       | Verified                                               |
| ---------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------ |
| Search/list documents              | `/dokumentlista/?doktyp=...&utformat=json`                        | yes                                                    |
| One document with status and links | `/dokumentstatus/{dok_id}.json`                                   | yes                                                    |
| One document, same payload         | `/dokument/{dok_id}.json`                                         | yes (identical byte size to the `dokumentstatus` call) |
| Document full text                 | `/dokument/{dok_id}.html`, `.text`, `.xml`                        | yes (HTTP 200; see notes)                              |
| Votes, per member or aggregated    | `/voteringlista/?rm=...&bet=...&punkt=...&utformat=json`          | yes                                                    |
| One vote with per-member rows      | `/votering/{votering_id}` (XML) or `/votering/{votering_id}.json` | yes                                                    |

All paths are relative to `https://data.riksdagen.se`.

Notes:

- Default output format is XML. Add `utformat=json` to `dokumentlista` and `voteringlista` to get JSON. The `.json` suffix works on `dokumentstatus`, `dokument` and `votering`. Other list formats (`csv`, `html`) were **UNVERIFIED**.
- For `dokument/{id}.text` the observed `Content-Type` was `text/xml` (1,053,440 bytes for `HB03167`, same size as `.xml`), so `.text` is not plain text in practice. `.html` is `text/html`.
- URLs inside responses sometimes use `http://` or protocol-relative `//data.riksdagen.se/...`. Normalise to `https://`.
- Unknown id: `GET /dokument/NOSUCH.json` returns HTTP 404 `text/html`. An unknown `doktyp` in `dokumentlista` returns HTTP 200 with `@traffar: "0"` and no `dokument` key, so zero hits is not an error and the `dokument` key must be treated as optional.

## dokumentlista: search and list

Base: `/dokumentlista/`

### Response envelope

Observed for `?doktyp=prop&rm=2023%2F24&utformat=json&sz=2`:

```json
{
  "dokumentlista": {
    "@ms": "341.0",
    "@version": "3.9.0",
    "@q": "sz=2&utformat=json&doktyp=prop&rm=2023%2f24",
    "@datum": "2026-10-27 21:00:28",
    "@nasta_sida": "http://data.riksdagen.se/dokumentlista/?sz=2&utformat=json&doktyp=prop&rm=2023%2f24&p=2",
    "@sida": "1",
    "@sidor": "98",
    "@traff_fran": "1",
    "@traff_till": "2",
    "@traffar": "196",
    "facettlista": null,
    "dokument": []
  }
}
```

All numbers are strings. Behaviour of `@nasta_sida` on the last page and paging past the end were not tested (**UNVERIFIED**), so drive paging from `@sidor` and `p`. Empty strings stand in for missing values; `null` appears for some fields.

### Fields of a `dokument` item

Observed on a `prop` item (`HB03167`): `traff`, `domain`, `database`, `datum`, `id`, `rdrest`, `slutdatum`, `rddata`, `plats`, `klockslag`, `publicerad`, `systemdatum`, `undertitel`, `kalla`, `kall_id`, `dok_id`, `dokumentformat`, `dokument_url_text`, `dokument_url_html`, `dokumentstatus_url_xml`, `inlamnad`, `motionstid`, `tilldelat`, `lang`, `url`, `relurl`, `titel`, `rm`, `organ`, `relaterat_id`, `doktyp`, `typ`, `subtyp`, `beteckning`, `tempbeteckning`, `nummer`, `status`, `score`, `sokdata` (object), `summary`, `notisrubrik`, `notis`.

The fields a tracker needs are `dok_id`, `doktyp`, `subtyp`, `rm`, `beteckning`, `nummer`, `datum`, `publicerad`, `titel`, `organ`, `status` and the `dokument_url_html` / `dokumentstatus_url_xml` links. `sokdata.statusrad` is a tab-indented HTML fragment (committee report link, decision summary); it is presentation HTML, so use `dokumentstatus` instead of parsing it.

Meaning of `organ` varies by type: department for `prop` (`Finansdepartementet`) and `dir` (`Ju-dep`, `U-dep`), committee abbreviation for `bet` (`SfU`), party for `ip` (`S`, `SD`), empty for `sou` and `ds`.

### Parameters verified

| Param               | Example                          | Effect (observed)                                                                                                                                                                             |
| ------------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `doktyp`            | `doktyp=prop`                    | Document type filter. A comma-separated list works: `doktyp=prop,bet` returned both.                                                                                                          |
| `rm`                | `rm=2023%2F24`                   | Riksmöte. Format is `2023/24` for most types and a plain year (`2023`) for `dir`, `sou`, `ds`, `sfs`. Repeating `rm=` unions the values (`2022/23` 173 hits + `2023/24` 196 hits = 369 hits). |
| `sok`               | `sok=k%C3%A4rnkraft`             | Full-text search. A quoted phrase (`%22Ny+k%C3%A4rnkraft%22`) is accepted, but the top hits did not obviously contain the phrase in their titles, so phrase semantics are **UNVERIFIED**.     |
| `from`, `tom`       | `from=2024-01-01&tom=2024-01-31` | Date range, `YYYY-MM-DD`, on `datum`. Verified with `sfs`: 3 hits, all dated 2024-01-25.                                                                                                      |
| `utskott`           | `utskott=SfU`                    | Committee filter for `bet`. `doktyp=bet&utskott=SfU&rm=2023/24` returned 18 hits, all `SfU`.                                                                                                  |
| `org`               | `org=FiU`                        | Also filters on committee: `doktyp=bet&org=FiU&rm=2023/24` returned 36 hits, all `FiU`.                                                                                                       |
| `organ`             | `organ=FiU`                      | Does not filter. 320 hits across MJU, CU and others. Use `org` or `utskott`.                                                                                                                  |
| `sort`, `sortorder` | `sort=datum&sortorder=asc`       | `sort=rel` (with `sok`), `sort=datum`, `sortorder=asc` and `desc` all worked; `asc` gave the earliest first (`2023-09-14` for `prop` 2023/24). Other sort keys **UNVERIFIED**.                |
| `sz`                | `sz=2`                           | Page size. `sz=1000` returned only 200 items (`@traff_till: 200`, `@sidor: 160` for `prop`), so the cap is 200 per page.                                                                      |
| `p`                 | `p=2`                            | Page number, 1-based.                                                                                                                                                                         |
| `utformat`          | `utformat=json`                  | `json`; otherwise XML.                                                                                                                                                                        |
| `facets`, `avd`     | `facets=1`, `avd=dokument`       | Accepted, but `facettlista` stayed `null` with `facets=1`. Effect **UNVERIFIED**. Party and category filters were not tested.                                                                 |

### Document types (`doktyp`) and example queries

Counts are `@traffar` with no other filter (2026-10-27).

| `doktyp`           | What                                           | Total                   | `rm` format | `dok_id` examples      | `organ` holds |
| ------------------ | ---------------------------------------------- | ----------------------- | ----------- | ---------------------- | ------------- |
| `dir`              | Kommittédirektiv                               | 6,476                   | `2023`      | `HBB11`, `HEB1122`     | department    |
| `sou`              | Statens offentliga utredningar                 | 4,958                   | `2023`      | `HBB3103`, `HEB363`    | empty         |
| `ds`               | Departementsserien                             | 1,653                   | `2023`      | `HBB432`, `HEB416`     | empty         |
| `prop`             | Propositioner (and regeringens skrivelser)     | 31,825                  | `2023/24`   | `HB0319`, `HB03167`    | department    |
| `bet`              | Utskottens betänkanden                         | 74,849                  | `2023/24`   | `HB01NU5`, `HE01SfU4`  | committee     |
| `sfs`              | Svensk författningssamling                     | 11,567                  | `2024`      | `sfs-2024-7`           | department    |
| `rskr`             | Riksdagsskrivelser                             | 283 in 2023/24          | `2023/24`   | `HB0K283`              | empty         |
| `mot`              | Motioner                                       | 258,140                 | `2026/27`   | `HE02179`, `HB022751`  | empty         |
| `votering`         | Votes as list items                            | 15,828                  | `2026/27`   | `HD19UU24p3`           | committee     |
| `ip`, `fpm`, `frs` | Interpellation, EU fact memo, written question | 15,757 / 2,721 / 43,098 | -           | `HD10591`, `HE06FPM10` | party / empty |

Government skrivelser are not a separate `doktyp`: `doktyp=skr` returned zero hits. In `dokumentstatus` references they appear as `ref_dok_typ: prop` with `ref_dok_subtyp: skr` (e.g. `HB0389`, "Skrivelse 2023/24:89").

About `dok_id`: the prefix looks like it encodes the riksmöte (`HB` = 2023/24, `HC` = 2024/25, `HD` = 2025/26, `HE` = 2026/27) followed by a type code (`03` prop, `01` bet, `02` mot, `0K` rskr). That is inferred from the ids seen, not documented. Treat ids as opaque and always take them from the API.

Example queries. Each was actually run with `utformat=json` appended; the indented line is a trimmed real result (`dok_id | doktyp | rm | beteckning | datum | organ | title`).

```text
# dir (183 hits for 2023), earliest first
/dokumentlista/?doktyp=dir&rm=2023&utformat=json&sz=3&sort=datum&sortorder=asc
  HBB11 | dir | 2023 | 1 | 2023-01-12 | Ju-dep | Tilläggsdirektiv till Biometriutredningen (Ju 2021:05)

# sou (108 hits for 2023)
/dokumentlista/?doktyp=sou&rm=2023&utformat=json&sz=2
  HBB3103 | sou | 2023 | 103 | 2024-01-01 | | Areella näringar vid vatten
# rm=2023%2F24 returns 0 hits for sou: the rm format differs per type.

# ds (34 hits for 2023)
/dokumentlista/?doktyp=ds&rm=2023&utformat=json&sz=2
  HBB432 | ds | 2023 | 32 | 2023-12-21 | | Säkerhetsdeposition vid hyresavtal

# prop (196 hits for 2023/24)
/dokumentlista/?doktyp=prop&rm=2023%2F24&utformat=json&sz=2
  HB03167 | prop | 2023/24 | 167 | 2024-09-09 | Finansdepartementet | Justeringar vad gäller ...

# prop with full-text search, by relevance (47 hits)
/dokumentlista/?sok=Tid%C3%B6avtalet&doktyp=prop&utformat=json&sz=3&sort=rel
  HC0375 | prop | 2024/25 | 75 | 2025-03-18 | Statsrådsberedningen | Riksdagens skrivelser till regeringen ...

# bet by committee (SfU, 2023/24: 18 hits)
/dokumentlista/?doktyp=bet&utskott=SfU&rm=2023%2F24&utformat=json&sz=3
  HB01SfU18 | bet | 2023/24 | SfU18 | 2024-05-23 | SfU | Anmälan av föreskrifter ...

# sfs in a date range (3 hits)
/dokumentlista/?doktyp=sfs&from=2024-01-01&tom=2024-01-31&utformat=json&sz=3
  sfs-2024-7 | sfs | 2024 | 2024:7 | 2024-01-25 | Justitiedepartementet L4 | Lag (2024:7) om preventiva vistelseförbud

# several types plus text (3 hits)
/dokumentlista/?doktyp=prop,bet&sok=g%C3%A4ngbrott&utformat=json&sz=3&sort=datum&sortorder=desc
  HD03218 | prop | 2025/26 | 218 | 2026-04-09 | Justitiedepartementet | Dubbla straff för brott i kriminella nätverk ...
  HD01JuU16 | bet | 2025/26 | JuU16 | 2026-03-27 | JuU | Polisfrågor

# rskr
/dokumentlista/?doktyp=rskr&utformat=json&sz=2&rm=2023%2F24
  HB0K283 | rskr | 2023/24 | 283 | 2024-06-19 | | Riksdagsskrivelse 2023/24:283

# text plus date range over all types (413 hits)
/dokumentlista/?sok=k%C3%A4rnkraft&utformat=json&sz=3&sort=rel&from=2023-01-01&tom=2023-12-31
  HB01NU5 (bet, "Ny kärnkraft i Sverige"), HB0319 (prop, "Ny kärnkraft i Sverige - ett första steg"), ...
```

## dokumentstatus: the cross-document links

`GET /dokumentstatus/{dok_id}.json` returns one object `dokumentstatus` whose keys vary by type. This is the endpoint that connects documents into a chain (prop, motions, bet, vote, rskr).

Keys observed:

- `bet` (`HB01SfU18`): `dokument`, `dokutskottsforslag`, `dokaktivitet`, `dokuppgift`, `dokbilaga`, `dokreferens`
- `prop` (`HB0319`): `dokument`, `dokforslag`, `dokaktivitet`, `dokintressent`, `dokuppgift`, `dokbilaga`, `dokreferens`
- `dir` (`HBB11`): only `dokument`
- `sfs` (`sfs-2024-7`): `dokument`, `dokumentuppgift`, `dokuppgift`
- vote (`votering/{id}.json`): `dokument`, `dokbilaga`, `dokvotering`

`dokument` holds the metadata (`dok_id`, `rm`, `beteckning`, `doktyp`, `organ`, `datum`, `titel`, `status`, ...) and the full document body as `html`. Payloads are large (48 KB for a small `bet`, 183 KB for `HB0319`, 927 KB for `HB03167`), so fetch them sparingly and drop `html` immediately.

An `sfs` document (`sfs-2024-7`) has `subtyp: sfst`, `beteckning: 2024:7`, `titel: Lag (2024:7) om preventiva vistelseförbud`, `subtitel: t. o. m. SFS 2025:565` (the consolidated version indicator) and `organ: Justitiedepartementet L4`.

### `dokreferens.referens[]` (document links)

Observed on prop `HB0319` ("Ny kärnkraft i Sverige - ett första steg"), as `referenstyp | ref_dok_id | ref_dok_typ | ref_dok_bet`:

```text
behandlas_i | HB01NU5 | bet | NU5     <- the committee report that handled it
följdmotion | HB022751 | mot | 2751
följdmotion | HB022754 | mot | 2754
(2 more följdmotion)
```

Observed on bet `HB01NU5`:

```text
behandlar          | HB0319          | prop    | 19        <- the proposition handled
behandlar          | HB02153 ...     | mot     | 153 ...   <- 14 motions
beslut_id          | HBC320231129NU5 | kammakt | NU5       <- the chamber decision
protokolldebatt    | HB0937          | prot    | 37
protokollbeslut    | HB0938          | prot    | 38
rskr               | HB0K45          | rskr    | 45        <- riksdag letter to the government
föredragningslista | HB0I37          | f-lista | 37
```

Each reference has `referenstyp`, `uppgift`, `ref_dok_id`, `ref_dok_typ`, `ref_dok_rm`, `ref_dok_bet`, `ref_dok_titel`, `ref_dok_subtitel`, `ref_dok_subtyp` and `ref_dok_dokumentnamn`. Whether `referens` collapses to a bare object when there is exactly one is **UNVERIFIED**, but `dokutskottsforslag.utskottsforslag` does flip between object (one point) and array (several) in this JSON conversion, so a client should normalise every nested list with `[].concat(x)`.

Laws (`sfs`) did not appear among the references of the props and bets inspected. How to get from a proposition to the resulting `sfs` document is **UNVERIFIED** (candidates: `sok` on the law title, or other `dokuppgift` entries; not tested).

### `dokutskottsforslag.utskottsforslag` (committee points and votes)

For bet `HB01NU5` there are four points:

```text
punkt 1 | röstning    | votering_id 2c198cdf-3a9c-4318-a678-e6aff5c2c68a | vinnare utskottet
punkt 2 | röstning    | votering_id 46b018b4-3f64-4613-883c-f160032658be | vinnare utskottet
punkt 3 | acklamation | (empty id)
punkt 4 | acklamation | votering_id 86CD7737-A18E-4E06-B804-336656E8B507
```

Fields: `punkt`, `rubrik`, `forslag` (HTML), `beslutstyp`, `motforslag_nummer`, `motforslag_partier`, `votering_id`, `votering_sammanfattning_html`, `votering_url_xml`, `rm`, `bet`, `vinnare`, `voteringskrav`, `beslutsregelkvot`, `beslutsregelparagraf`, `punkttyp`. Point 4 is `acklamation` yet has a `votering_id`, so do not assume an id means a recorded roll call. For NU5 the id on that point (86CD7737) returns real roll-call totals (154 Ja, 20 Nej, 127 Avstår) from `voteringlista`; check the totals rather than the `beslutstyp`.

### `dokuppgift.uppgift[]` and `dokaktivitet.aktivitet[]`

`dokuppgift` items are `{kod, text, ...}`. Codes seen on bet `HB01SfU18`: `beslutdatumtid`, `beslutssammanfattningusk`, `debattdatumtid`, `notis`, `notisrubrik`, `rdbeslut` ("Kammaren biföll utskottets förslag."), `statustext` ("Ärendet är avslutat"), `utsknotis`, `utsknotisrubrik`, `arendestatuskammaren`. On prop `HB0319`: `inlamnatav`, `statustext`, `tilldelat`. Useful for a human-readable status line.

`dokaktivitet` items are `{kod, namn, datum, status, ordning, process}`, e.g. `UBE / Beredning / 2024-05-02 / inträffat`. They give the date trail through the process.

### Motions

- A `mot` item of `dokumentlista` has `subtyp` `Partimotion`, `Kommittémotion` or `Enskild motion`, the signers as text in `undertitel` and the committee in `organ`. A riksmöte is listed with `doktyp=mot&rm=...` (2,000 to 4,200 motions, 200 per page).
- `dokumentstatus` of a motion has `dokforslag.forslag[]` (`nummer`, `lydelse`, `utskottet`, `kammaren`, `behandlas_i`; `behandlas_i_punkt` was empty), `dokintressent.intressent[]` (`namn`, `partibet`, `roll`) and `dokuppgift` with `motgrund` (what it answers). `forslag`, `intressent` and `referens` are bare objects when there is one.

## Voteringar

### voteringlista: per-member rows or aggregates

Base: `/voteringlista/` with `rm`, `bet`, `punkt`, `utformat=json`, optional `sz`, `gruppering`, `p`. The verified filter set is `rm`, `bet`, `punkt`; date and party filters were not tested (**UNVERIFIED**).

Envelope (`@villkor` echoes the filters, `@antal` is the row count):

```json
{
  "voteringlista": {
    "@gruppering": "",
    "@villkor": ": rm=2023/24 : bet=NU5 : punkt=1 ",
    "@antal": "349",
    "votering": []
  }
}
```

Without `gruppering` there is one row per member (349 for NU5 punkt 1, fetched with `sz=500`). **The endpoint caps at 500 rows**, and the `p` (page) and `avser` parameters are ignored, so a point with two votes (about 698 member rows for NU5 punkt 2) is cut off and cannot be read in full. Use `/votering/{votering_id}.json` below for per-member rows:

```text
/voteringlista/?rm=2023%2F24&bet=NU5&punkt=1&utformat=json&sz=500
```

```json
{
  "rm": "2023/24",
  "beteckning": "NU5",
  "punkt": "1",
  "votering_id": "2C198CDF-3A9C-4318-A678-E6AFF5C2C68A",
  "intressent_id": "0257612529618",
  "namn": "Kenneth G Forslund",
  "valkrets": "Västra Götalands läns västra",
  "parti": "S",
  "rost": "Nej",
  "avser": "sakfrågan",
  "votering": "huvud",
  "dok_id": "HB01NU5",
  "systemdatum": "2023-11-29 16:04:27"
}
```

Other keys on each row: `hangar_id`, `punkttyp`, `fornamn`, `efternamn`, `iort`, `banknummer`, `kon`, `fodd`, `votering_url_xml`. Values of `rost` seen as aggregate columns are `Ja`, `Nej`, `Frånvarande`, `Avstår`. Other `avser` values (for example counter-proposal votes) are **UNVERIFIED**.

`gruppering=parti` aggregates by party:

```text
/voteringlista/?rm=2023%2F24&bet=NU5&punkt=1&gruppering=parti&utformat=json&sz=500
parti "-" Ja 1 (the speaker), C Nej 21, KD Ja 16, L Ja 13, M Ja 59, MP Nej 15, S Nej 93, SD Ja 63, V Nej 20
```

Each row is `{parti, Ja, Nej, Frånvarande, Avstår}` (strings, empty means 0). `gruppering=votering_id` aggregates a whole vote (with only `rm` and `bet` (no `punkt`) it returns one row per vote id for the whole betänkande: four rows for NU5, 2C198CDF, 46B018B4, 86CD7737 and D3D272A2; one of them, D3D272A2, is not among the vote ids listed under the committee points, so votes do not map one-to-one to points; the row shown below is the one for punkt 1):

```json
{
  "votering_id": "2C198CDF-3A9C-4318-A678-E6AFF5C2C68A",
  "Ja": "152",
  "Nej": "149",
  "Frånvarande": "48",
  "Avstår": ""
}
```

Per-member rows of a single vote come from `/votering/{votering_id}.json`, which is not capped:

```text
/votering/46B018B4-3F64-4613-883C-F160032658BE.json
```

It returns `{ votering: { dokument, dokbilaga, dokvotering: { votering: [...] } } }` with exactly the vote's own rows (349 for NU5 punkt 2, all `avser: "sakfrågan"`, about 285 KB). The rows have the same keys as the voteringlista member rows. The id must be the full id (a short prefix such as `46B018B4` returns an empty body with status 200). Resolving a point means taking the `votering_id` from its `utskottsforslag` and fetching this; `tools/lib/votes.ts` does so.

Other `gruppering` values are **UNVERIFIED**; the envelope carries slots `@grupp1` to `@grupp8`.

### votering/{votering_id}

`GET /votering/2C198CDF-3A9C-4318-A678-E6AFF5C2C68A` (XML, about 247 KB) or `.json` (about 285 KB). The JSON has `dokument` (the bet metadata, again with full `html`), `dokbilaga` and `dokvotering.votering[]` with the same per-member rows as `voteringlista` plus `valkretsnummer`, `källa` ("RIM-vot") and `datum`. For a point with a single vote, `voteringlista` with `gruppering=parti` is a cheaper way to get party totals (a few hundred bytes versus hundreds of KB). For a point with two votes it mixes them, so use this endpoint and aggregate per party.

Votes can also be listed as documents: `dokumentlista?doktyp=votering` returns items such as `HD19UU24p3 | votering | 2025/26 | UU24 | "Omröstning: betänkande 2025/26:UU24 ..."`. Details of these items beyond the list view are **UNVERIFIED**.

### Linking a vote to a promise's trail

1. `dokumentstatus/{bet}.json` gives `dokutskottsforslag.utskottsforslag[].votering_id`. Compare `votering_id` values case-insensitively: they are lowercase in `dokumentstatus` and uppercase in `voteringlista`.
2. `/votering/{votering_id}.json` for the chosen vote, aggregated per party (as `tools/lib/votes.ts` does). Only for a point with a single vote can `voteringlista?rm=...&bet=...&punkt=...&gruppering=parti` replace this; with two votes it mixes them.

## Rate limits, caching and etiquette

- No rate-limit headers were returned. Only `Cache-Control: private` was present among interesting headers (plus `Content-Type`, `Date`, `Strict-Transport-Security`).
- A burst of 25 sequential `dokumentlista` requests (`sz=1`, no delay, a new connection each) all returned HTTP 200, so no throttling was seen at that volume. That does not establish a limit and no documented limit was found. Whether heavier use is throttled or blocked is **UNVERIFIED**.
- Latency was 120 to 350 ms for small requests.
- Be polite: send a descriptive `User-Agent`, run requests sequentially with about 1 s between them in bulk jobs, cache raw responses on disk, and prefer `dokumentlista` (small) over `dokumentstatus` and `votering` (hundreds of KB because they embed the full HTML).
- Page size is capped at 200. Crawling one type takes `@traffar / 200` requests (`prop`: 31,825 hits, 160 pages), so restrict by `rm` and `from`/`tom` instead of crawling whole types.

## Practical notes for the tracker

- The Tidö term is riksmöten `2022/23` to `2025/26`. For `dir`, `sou`, `ds` and `sfs` use the calendar years 2022 to 2026, since their `rm` is a year.
- Date fields: `datum` is the document date, `publicerad` the publication timestamp, `systemdatum` the last system update. Whether `systemdatum` can be filtered server-side for incremental refreshes is **UNVERIFIED**.
- `status` strings vary by type (`Klar`, `Webbpublicering`, `planerat`, `Inkommen`, `Inte besvarad`); do not treat them as one lifecycle. In particular, do not read `status: "planerat"` on a `bet` as "not yet decided" or any other `status` value as "decided": a `bet` that has actually been voted on is told apart by a `dokuppgift` entry with `kod` `rdbeslut` and non-empty `text` (see "`dokuppgift.uppgift[]` and `dokaktivitet.aktivitet[]`" above and `tools/lib/decided-by.ts`'s `isBetDecided`, used by `apply-links.ts`; hemsida-itie). `beslutdatumtid` looks like the obvious signal (it is literally the decision date/time) but is NOT reliable on its own: a live-cache check found it can be recorded several days before the actual vote (e.g. `HA01AU10`, 5 days early; 14 of 1443 cached bets showed the same pattern), so `isBetDecided` keys on `rdbeslut` only.
- Treat numeric-looking fields as strings, handle `null` and `""`, normalise single-object versus array in nested lists, and treat a missing `dokument` key as an empty result.
- Not explored: member and speech endpoints (`personlista`, `anforandelista`), bulk dumps (exist as per-type archives, not used; see "Incremental ingest"), `sokdata` internals, and handling of `skr` beyond the `subtyp` observation.

## Candidate search (per-promise document search)

`tools/search-riksdag-candidates.ts` (logic in `tools/lib/riksdag-candidates.ts`) proposes Riksdag documents for each Tidö promise. Output is one file per promise, `src/data/<term>/riksdag-candidates/<promise-id>.json`, holding the queries used and up to 15 ranked documents (`dok_id`, `doktyp`, `rm`, `beteckning`, `datum`, `titel`, `organ`, `url`, `found_by`, `score`). It is data for the matcher only: it never touches promise evidence or verdicts. Pairs in `rejected-candidates.json` are dropped. A search replaces the candidate file, so for other promises than Tidö (`--id-prefix januari-`) run it before the local match, which adds to the file. `--since <date>`, on this tool, the local match and `widen-candidates.ts`, leaves out documents dated before it (Januariavtalet: `2019-01-11`). Run `--dry-run` to print the planned queries, `--limit N` for the next N unattempted promises, `--promise <id>` to re-search one. Attempted promises are tracked in `tools/out/riksdag-candidates.<term>.processed` and raw responses are cached in `tools/out/riksdag-cache/` (both gitignored). Requests run sequentially, one per second.

Strategy, from a smoke run on 10 promises (2026-10-28):

- Window: `from`/`tom` covering the term (`2022-09-01` to `2026-09-30`) instead of `rm`, because `rm` has a different format per document type. Types: `dir`, `sou`, `ds`, `prop`, `bet`. Motions, questions and votes are left out (noise, and votes are reached through the `bet`).
- One query per keyword (max 5), sorted by relevance. A keyword on its own is specific enough to find the topic. Multi-word keywords are quoted.
- One query with all keywords together. Multi-word AND queries are narrow (43 hits for four keywords against 72 for `reservkraft` alone), so it works as a precision signal, not as the only query.
- One `doktyp=bet&org=<committee>` query with all keywords, since the committee report is where the Riksdag decided on the topic.
- Ranking: the number of distinct queries that returned a document, then newest first. A document found by several keywords or by the committee query is nearly always the relevant betänkande or proposition (for example the activity-requirement promise ranks `Aktivitetskrav för mottagare av försörjningsstöd`, both the proposition and the SoU report, first).
- Weak spots: generic keywords (`investeringar`, `infrastruktur`, `väg`) return broad budget documents; promises about repealing or not doing something (`ökad anonymitet för poliser`) rank tangential documents because no document is titled after them; recurring documents such as `Riksdagens skrivelser till regeringen` and `Utgiftsområde` budget bets show up for many promises. The matcher is expected to discard these; better keywords on the promise file are the cheapest fix.
- Cost: 4 to 7 requests per promise, so about 272 promises in roughly 25 minutes at one request per second.

## Incremental ingest (local document store)

`tools/ingest-riksdag.ts` (logic in `tools/lib/riksdag-ingest.ts`) stores metadata for `dir`, `sou`, `ds`, `prop` and `bet` documents of a term in a local file, and `tools/match-riksdag-candidates.ts` (logic in `tools/lib/riksdag-match.ts`) scores them against the promises. It replaces the per-promise search (about 1,850 requests for a full backfill) with a one-time ingest of a few dozen requests plus a local match. The per-promise search still works and writes the same files.

### Decision: paged API, not bulk dumps (2026-10-28)

Bulk dumps do exist; my first version of this section wrongly said they did not. The Riksdag's open-data page (`riksdagen.se/sv/dokument-och-lagar/riksdagens-oppna-data/dokument/`) links archives per document type and period, for example `https://data.riksdagen.se/dataset/dokument/bet-2022-2025.json.zip` and `prop-2022-2025.json.zip` (the `bet` archive is about 90 MB; a header check returned 200). I guessed file names and paths that did not exist (the guesses all returned 404) and never looked at that page. No dump was downloaded.

Trade-off:

- **Dumps:** one request per type and period, but large (tens of MB each), they hold full documents and not just metadata, the periods (for example 2022-2025) do not line up with the Tidö term (September 2022 to September 2026), and they are snapshots. Incremental runs would still need the API for everything newer than the latest archive, so two code paths would be needed.
- **Paged search with a date window:** `dokumentlista?doktyp=<t>&from=<date>&tom=<date>&sort=datum&sortorder=asc&sz=200&p=<n>` works (verified for `bet` and `dir`: `@traffar`, `@sidor` and ascending dates behave). Each list item already carries the text needed for keyword matching: `summary`, `notisrubrik`, `notis` and `undertitel` were all present for every `bet` and `dir` item checked (240 of 240 items had text, 446 characters on average, e.g. "Riksdagen sa nej till cirka 80 förslag om arbetsmarknadspolitik ..."). No `dokumentstatus` or full-text fetch is needed for matching, and the same code serves the first run and later runs.

So: paged API stays the choice. A full backfill is `sum(@traffar / 200)` requests over five types, roughly 30 to 40, about one minute at one request per second, which is cheaper than downloading hundreds of MB. If the API ever becomes a problem, a dump could seed the first backfill: the store format (below) is simple enough to fill from one, after which normal incremental runs take over.

### Cursor and store

- Store: `tools/out/riksdag-store/<term>.json` (gitignored with the rest of `tools/out/`): `cursors` (latest `datum` per `doktyp`), a `documents` map by `dok_id` and a `next_seq` counter. Each stored document has `dok_id`, `doktyp`, `rm`, `beteckning`, `titel`, `datum`, `organ`, `url`, `text` (subtitle, notice heading, summary and notice joined, tags stripped, capped at 1,500 characters) and `seq`, the ingest order. About 750 bytes per document, so a full term is a few MB. That is too big for a tiny committed index, and it is derived data that anyone can rebuild, so it stays out of git. Candidate files (small, reviewable) are the committed output.
- Cursor: the filter is on `datum` (the document date), not `systemdatum`, because `from`/`tom` filter `datum` and filtering `systemdatum` server-side is still unverified. A run fetches from `cursor - 14 days` to the end of the term window, sorted ascending, and saves the store after every page, so an interrupted run resumes from the cursor. The 14 day overlap re-reads recent documents, which catches documents published late with an earlier `datum` and picks up edits (known documents are updated in place and keep their `seq`). Documents dated more than 14 days before the cursor but published after it would be missed; a periodic `--from <date> --store <other>` ingest or a fresh store is the way to audit that. Documents edited in place (counted as `updated` by the ingest) are not re-matched either; use `--rematch` after a run that reports updates you care about. The cursor never moves past today.
- `--from/--tom` need an explicit `--store`, so a small live check cannot move the real cursors.

### Matching

`match-riksdag-candidates.ts` evaluates the same "queries" as the API search, locally, over title and stored text: `keyword:<k>` per keyword, `all-keywords` when every keyword matches, and `committee:<c>` for a `bet` of the promise's committee when every keyword matches. The score and ranking are the same (distinct labels, then newest first, capped at 15) and the output is the same candidate file, so the matcher is unaffected. Keywords of five characters or more match anywhere in the text (Swedish compounds), shorter ones only at a word start. Local text is narrower than the API's full-text index, so expect fewer hits per keyword; the matcher judges the real relevance.

- New documents only: `tools/out/riksdag-store/<term>.match.json` holds the highest `seq` matched so far and a hash of each promise's keywords and committee. A normal run scores only documents with a higher `seq`. A promise whose hash changed (new keywords) is matched against the whole store; `--rematch` forces that for all promises.
- Existing candidate entries are kept exactly as they are (never reordered or evicted); new hits only fill free slots up to the cap of 15, so a full file never changes, pairs in `rejected-candidates.json` are never added, and a file is rewritten only when it gained a candidate. A promise without a file gets one on its first match, empty if nothing matched (an empty file means "matched, nothing found", as with the API search).
- The old backfill (`search-riksdag-candidates.ts`) is no longer needed: the first ingest followed by the first match is the backfill.

## SFS register (rkrattsbaser)

`data.riksdagen.se` cannot link a proposition to the law it produced. Its `doktyp=sfs` holds only new base acts (grundförfattningar, about 110 to 160 a year, consolidated); an amending act such as "Lag (2025:625) om ändring i skollagen" is not a document of its own, and `dokumentstatus` of an `sfs` document has no förarbeten (no prop, bet or rskr reference). No cached prop or bet XML has an `sfs` reference either. So `sfs` is not ingested. The source of truth is Regeringskansliets SFS-register at `rkrattsbaser.gov.se/sfsr`, which lists the Förarbeten of every base act and every amendment.

Verified 2026-11-11 (server-rendered HTML, no JSON):

- `GET /sfsr?bet=2010:800`: the register page of a base act. A header (`SFS-nummer`, title, Departement, Ikraft, Förarbeten) followed by one `result-inner-sub-box-container` per amendment: header `Ändring, SFS 2025:625`, then Rubrik, Omfattning (which provisions change), Ikraft and Förarbeten. A new base act's own page has the same header and no amendments (`/sfsr?bet=2025:1506`).
- `GET /sfsr/adv?fritext=2024/25:160`: free-text search; lists the base acts whose register mentions the string (`SFS-nummer: 2010:800` per hit, `Totalt N träffar`). It over-matches, because bet and rskr numbers contain the same text, so the entries must be filtered on `Prop. <rm>:<nr>` in Förarbeten. Three result shapes: no hits (`Inga träffar`); **exactly one hit, where the register answers with that act's register page itself** (marker `SFS-nummer ·`, `Post 1 av 1`, no `Totalt`), parsed like a `?bet=` page; and a list of **30 hits per page** with further pages at `&page=N` (`Totalt 262 träffar` means 9 pages; the page links shown only cover the next few pages, so the count comes from the total). The tool fetches every page and throws if a page cannot be classified or the number of listed hits differs from the total.
- Ikraft is `YYYY-MM-DD`, optionally followed by `överg.best.`; it can be absent or free text (`den dag regeringen bestämmer`), then `ikraft` is `null` (date unknown; 190 of 2,358 laws in the 2022-2026 store). Consumers must treat `null` as "not known to be in force". On an ended term `apply-links` and the term-end sweep count such a law from its issue date ("Utfärdad den ..." in its text in `tools/out/sfs-text`, `issuedDatesOfUndated`) when its text leaves the start to the government ("den dag som regeringen bestämmer") unless the register marks it cancelled ("utgår genom ..."; `docs/data-model.md`, "Term-end finalisation" (f)). The government sets such a start by an ikraftträdandeförordning, listed on the base act's page as its own entry (Rubrik `Förordning (2025:54) om ikraftträdande av lagen (2024:1313) ...`, Omfattning `ikrafttr.` or `ikrafttr. av 2024:1313`, spelled `ikraftr.`/`ikrafftr.` too, `såvitt avser ...` or `i förhållande till ...` when it starts only part); the register does not fill in the law's own Ikraft afterwards. `ingest-sfs` records these on the law as `start_set_by` and takes the ordinance's Ikraft as the law's when it covers all of it (SFS 2024:1313 gets 2025-02-10, the date the base act's Upphävd line gives too); a law with `start_set_by` is never counted as having an unset start. A repeal-only act (Omfattning `upph. …` and nothing else, SFS 2023:866) has no Ikraft line at all: its date is in its own text ("ska upphöra att gälla vid utgången av december 2023", so 2024-01-01). `ingest-sfs` reads it from the act's text in `tools/out/sfs-text/<key>.txt` when `fetch-sfs-text` has cached it (`--sfs-text <dir>`; `repealDateFromText` in `tools/lib/sfs-law-text.ts`) and lists the repeal-only acts it could not date; one that must stay dated where no text is cached (CI) goes in `tools/sfs-supplements.json`. Förarbeten is hand-typed free text: `Prop. 2024/25:160, bet. 2024/25:UbU21, rskr. 2024/25:226`, but also `Prop. 2024/25:143 och prop. 2024/25:160`, a shorthand continuation (`Prop. 2004/05:170 och 172`), a leading reference whose `Prop.` was dropped (`2023/24:164 och prop. 2023/24:166`), the same as a comma list (`Prop. 2023/24:99, 100 och 101`), the typo `rop.`, keywords without a dot (`bet 2024/25:NU6`), missing spaces (`rskr.2013/14:291`), EU directives and `utg.omr.` notes. The parser attaches each reference to the keyword before it (a leading reference without keyword is a proposition), so `rskr. 2024/25:160` is never a proposition.
- Official per-act page: `https://svenskforfattningssamling.se/doc/2025625.html` (SFS 2025:625), 2018 and later.
- Etiquette: no documented rate limit; the tool sends one request per second, sequentially, with a User-Agent that carries a contact URL and a 30 s timeout, and caches every raw page. An act can appear on several pages (its own and the `upph.` entry on the page of the act it replaced); the records are merged and the one where the act is its own base wins.

Some amending acts have no Förarbeten at all in the register, so no proposition reaches them (SFS 2026:253, the new 33 kap. brottsbalken of Prop. 2025/26:95). `tools/sfs-supplements.json` lists them by hand (`sfs-2026-253`: the law record without `url`, with `props` as riksdag store dok_ids and a `reason`; take `rskr`, `bet` and `prop` from the footnote of the SFS print). `ingest-sfs` adds them to the store, and `judge-sfs`, `apply-links` and `build-decisions` add them to any store they read, so a store built before the entry need not be rebuilt for them; `fetch-sfs-text` reads only the store, so rerun `ingest-sfs` before it. The law is judged like any other, or labelled in `tools/sfs-overrides.json`. To find candidates, `ingest-sfs` ends by listing amending acts with no Förarbeten whose number is within 5 of a linked law of the same year and in-force date. The list is a hint from the pages the run read: check the SFS print before adding an entry. The same file holds the laws no store can give: a law of a committee bill has no proposition, so its entry has empty `props` and names the betänkande in `bets` (SFS 2024:237 and 238, bet. 2023/24:SoU22; only `build-decisions` uses it), and a law issued after the register was last read for its proposition (the vilande constitutional amendments SFS 2026:1894-1896, whose footnote cites both betänkanden, so both decisions list them). A base act's number can carry a page (`1904:26 s.1`); the parser keeps it, since the register has nothing under `1904:26`.

`tools/ingest-sfs.ts` (parsers and store schema in `tools/lib/sfs-register.ts`, tested on trimmed real pages in `sfs-register.fixtures.ts`) takes every non-skrivelse proposition of the riksdag store (budget propositions too, `hemsida-m5q3`: the register lists the laws passed through a budget bill in their Förarbeten like any other, for example SFS 2025:1361, the 3:12 rules, under Prop. 2025/26:1; the bill's search returns hundreds of hits, 478 for 2025/26:1, so it takes ~16 pages, and only the entries citing exactly that reference are kept; the bill's utgiftsområde documents share its `rm:beteckning`, so the register is searched once and the laws are reachable from every document of it), searches the register for it, fetches each hit's page once and keeps the entries that cite exactly that proposition. Raw pages go to `tools/out/sfsr-cache/` (re-runs and interrupted runs only fetch what is missing); the result is `tools/out/sfs-store/<term>.json` (gitignored): `laws` keyed `sfs-2025-625` (`sfs`, `title`, `base_sfs`, `omfattning`, `ikraft` as the earliest date, `props` as riksdag store dok_ids, `bets`, `rskr`, `url`) and `byProp` (`HC03160` -> law keys). Options: `--term`, `--limit`, `--prop <dok_id>` (both skip writing the store), `--dry-run` (fetches nothing: with `--refresh` it reads the cached pages and reports how many it would refetch; a proposition whose pages are not cached is reported as not counted instead of as having no law), `--refresh` (refetch the cached searches of propositions that had no law in the previous store), `--riksdag-store`, `--cache`, `--out`, `--sfs-text`. The register is only as current as Regeringskansliet's updates; delete cache pages (or use `--refresh`) to have them re-read.
