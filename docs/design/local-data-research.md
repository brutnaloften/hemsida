# Local data research: municipalities and regions

Bead: `hemsida-iemu.2` (epic `hemsida-iemu`). Research done 2026-12-31 to 2027-01-01, research only: nothing is
ingested yet. The tab design that uses it is `docs/design/level-tabs.md`.

The question per place: where are the fullmäktige decisions, the motions and interpellations with their
answers, the party votes and the promises, and what would it take to ingest them?

The raw reports (one per place, with URLs and verified/guessed marks) are outside the repository, in
`../local-research-2027-01/` next to the main checkout. That folder is not versioned. This document is the
durable summary.

## Method and limits

- One AI agent per place, following a shared brief. The municipalities are the 200 largest by population
  (SCB 2024), the regions 20 region reports. A request cap of 100 per site; no accounts, forms or personal data.
- **All 200 municipalities and 20 regions have a report (220 places).**
- **Habo and Håbo collide.** Dropping å/ä/ö from the names gave both (ranks 172 and 113) the same report file
  name, so the first run kept only the Håbo report; Habo was researched separately as `habo-jonkoping.md`
  (`habo.md` is Håbo). Any ingest needs slugs that keep the two apart (for example with the county or the
  municipality code), and a check that a page or search hit belongs to the right one: they use different
  domains (habokommun.se is Habo, habo.se is Håbo).
- **Not independently verified.** Nobody has re-checked the reports. Agents mark their own claims as
  opened, seen only in search results, or guessed. Read the report before building on a row.
- **Effort ratings are judgement**, each by a different agent with no common calibration. Compare them roughly.
  The 15 largest had no single rating; theirs was assigned afterwards from each report's effort table
  (half steps rounded up), as were their other Facts fields.
- **The other fields are coarse.** `From` is the earliest year the agent found anywhere, sometimes in an old
  archive that a current adapter does not reach, and often without opening the years between. `Motion list`
  means the agent judged there is a browsable list or case search of motions; agents drew that line
  differently. `member` votes means a list with each member's vote was seen at least once, possibly only in an
  older year.
- **APIs are undocumented.** Where a row says `api` or `json`, it is normally the endpoint a site's own page
  calls. None was offered to us as a public interface, and any of them can change without notice.
- **"Sitevision" is a CMS, not a format.** Those places publish PDFs as file-share JSON endpoints, as JSON
  embedded in the page, or as ordinary links, with different folder and file naming per site. One name in the
  table does not mean one parser.
- The adapter only finds and fetches documents. Decisions, outcomes, reservations and votes are mostly inside
  PDFs (some scanned and needing OCR), so the protocol parser is the larger job and no adapter removes it.

Some values that look odd were checked against the report text:

- Mölndal "from 1971": old PDFs on the Sitevision site, known from the sitemap; the agent opened a 2022 one.
  The Ciceron diary that the row names starts in 2025.
- Vallentuna 1996: the 1996 file was opened; years between not sampled. Bollnäs 1997: only the year folder and
  one file header checked, and those files are old binary Word.
- Karlskrona 2000: year folders listed, nothing before 2015 opened. Orust 2000: the 2000 protocol has text,
  but older votes may be totals only.
- "None seen" votes: Stockholm (none in recent minutes; older per-member appendices seen in search only),
  Mjölby (three protocols read), Båstad (vote annexes exist, but no filled-in vote was found).
- Norrköping "totals": per-member annexes exist for 2023; none found for recent meetings.

## Summary counts

Counts come from the Facts block of each report.

### How documents can be fetched

| Value        | Municipalities | Regions | All |
| ------------ | -------------- | ------- | --- |
| api          | 94             | 6       | 100 |
| json-in-page | 23             | 1       | 24  |
| html         | 34             | 10      | 44  |
| pdf-only     | 49             | 3       | 52  |

### Earliest protocols found

| Value         | Municipalities | Regions | All |
| ------------- | -------------- | ------- | --- |
| before 2015   | 30             | 2       | 32  |
| 2015-2018     | 33             | 9       | 42  |
| 2019-2022     | 73             | 6       | 79  |
| 2023 or later | 64             | 3       | 67  |

### Effort (1 easy, 5 hard)

| Value | Municipalities | Regions | All |
| ----- | -------------- | ------- | --- |
| 2     | 104            | 8       | 112 |
| 3     | 92             | 11      | 103 |
| 4     | 4              | 0       | 4   |
| 5     | 0              | 1       | 1   |

## Adapters and build order

Grouping by where the meeting documents are fetched from. Halmstad, Ronneby and Vårgårda count as Ciceron,
Kungsbacka and Säffle as Sitevision, although their reports name two systems. The population share is of the
200 listed municipalities, not of Sweden.

| Group                     | Municipalities | Regions | All | Share of the listed municipal population | Median effort | `yes` motion list |
| ------------------------- | -------------- | ------- | --- | ---------------------------------------- | ------------- | ----------------- |
| Sitevision: HTML links    | 40             | 0       | 40  | 11.0 %                                   | 3             | 5                 |
| Netpublicator             | 34             | 6       | 40  | 14.6 %                                   | 2             | 19                |
| Ciceron                   | 32             | 1       | 33  | 15.4 %                                   | 2             | 10                |
| MeetingPlus               | 17             | 6       | 23  | 21.4 %                                   | 2             | 8                 |
| Sitevision: embedded JSON | 19             | 0       | 19  | 7.9 %                                    | 2             | 4                 |
| Sitevision: JSON endpoint | 16             | 0       | 16  | 6.5 %                                    | 2             | 3                 |
| Optimizely / Episerver    | 10             | 1       | 11  | 5.2 %                                    | 3             | 2                 |
| Evolution / DocumentWeb   | 10             | 0       | 10  | 3.0 %                                    | 2.5           | 7                 |
| Public 360 OpenGov        | 5              | 4       | 9   | 3.1 %                                    | 2             | 4                 |
| One-off                   | 6              | 2       | 8   | 9.3 %                                    | 3             | 3                 |
| WordPress                 | 7              | 0       | 7   | 1.2 %                                    | 2             | 3                 |
| Lex2                      | 4              | 0       | 4   | 1.3 %                                    | 2.5           | 1                 |

Suggested order: large groups with structured listings first, then the long tail. This is a proposal, not
a tested estimate of work.

| Step | Adapter                                                                           | Municipalities | Regions | Cumulative places | Cumulative share of listed municipal population |
| ---- | --------------------------------------------------------------------------------- | -------------- | ------- | ----------------- | ----------------------------------------------- |
| 1    | Netpublicator                                                                     | 34             | 6       | 40                | 14.6 %                                          |
| 2    | Sitevision file lists (JSON endpoint and embedded JSON)                           | 35             | 0       | 75                | 29.0 %                                          |
| 3    | Ciceron                                                                           | 32             | 1       | 108               | 44.4 %                                          |
| 4    | Generic link crawler with per-site rules (Sitevision HTML, WordPress, Optimizely) | 57             | 1       | 166               | 61.8 %                                          |
| 5    | MeetingPlus                                                                       | 17             | 6       | 189               | 83.3 %                                          |
| 6    | Lex2 and Evolution / DocumentWeb (two modules)                                    | 14             | 0       | 203               | 87.6 %                                          |
| 7    | Public 360 OpenGov (only with permission)                                         | 5              | 4       | 212               | 90.7 %                                          |
| 8    | One-off sites                                                                     | 6              | 2       | 220               | 100.0 %                                         |

- **Netpublicator** is one JSON(P) reader used the same way across sites; the best first adapter.
- **Sitevision file lists** are two discovery methods, with page and portlet ids to configure per site.
- **Ciceron** is one JSON-RPC backend with an anonymous session. Some installations keep only recent years
  (Helsingborg states two), so an archive has to be built up from the start.
- **MeetingPlus** is server-rendered HTML.
- **Public 360 OpenGov** covers Botkyrka, Kalmar, Sundbyberg, Värmdö, Upplands-Bro, Region Blekinge, Region Sörmland, Region Uppsala, Västra Götalandsregionen. Its shared host disallows all crawlers (see below), so it is
  last despite being a single platform.
- **One-off:** Göteborg, Norrköping, Nacka, Bollnäs, Nybro, Olofström, Region Jönköpings län, Region Skåne. Göteborg is large enough that its
  population may justify building it earlier than its step.

For a pilot, population matters more than count: Stockholm and Malmö are MeetingPlus, Uppsala is on
Optimizely / Episerver (built in step 4) and Göteborg has its own site.

## Votes and motions

### Votes

| Value      | Municipalities | Regions | All |
| ---------- | -------------- | ------- | --- |
| per-member | 186            | 18      | 204 |
| totals     | 11             | 2       | 13  |
| none-seen  | 3              | 0       | 3   |

- 204 of 220 places had a per-member list somewhere, but **votes are recorded only when votering is
  requested**. Most items are decided by acclamation. Then party positions exist only as yrkanden,
  reservations and särskilda yttranden in the protocol text.
- A party that did not reserve itself must not be shown as having voted yes.
- Lists are usually appendices or separate PDFs. Some mark the choice by column position, which plain text
  extraction loses.

### Motions and interpellations

| Value | Municipalities | Regions | All |
| ----- | -------------- | ------- | --- |
| yes   | 61             | 8       | 69  |
| no    | 139            | 12      | 151 |

- A "yes" is a list or case search, rarely with a dependable status field. Elsewhere, motions have to be
  followed from "anmälan" to "svar" across protocols, joined on diarienummer or title.
- Many places publish a periodic "unanswered motions" report to fullmäktige. It is a useful completeness
  check, not a register.
- Interpellation answers are often oral, so only the fact that it was answered is recorded.

## Promise sources

In rough order of usefulness. No counts: the reports' Facts blocks do not record which sources exist.

1. **The majority's adopted budget** with goals and assignments. Usually published with the meeting that
   adopted it, often with the opposition's alternative budgets beside it. The best local counterpart to the
   national promise sources.
2. **A written majority agreement or mandate-period programme.** Some places have one (for example
   Helsingborg, Linköping, Norrköping, Örebro); in many the budget is the de facto programme. It is written
   after the election, so it is not what voters were promised.
3. **2026 election manifestos.** On party sites, uneven: some parties have none that the agent found, formats
   differ, and pages move or vanish. Collect once, by hand or one-off script, and archive copies soon.

"Not found" in a report means a short search did not find it, not that it does not exist. Majorities are also
uneven evidence: several are minorities, election-technical pacts or marked "inferred" in the table. Verify
each before showing it.

## Blocked sites

Nothing behind a login, CAPTCHA or 403 was to be worked around, and tool refusals were to be respected.

| Site                                      | What happened                                                                                                                            |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| skane.se (Region Skåne)                   | 403 (Akamai) on robots.txt and front page. No meeting document was opened; the whole row rests on search snippets.                       |
| karlskrona.se                             | 403 including robots.txt. The meeting material was read from the public Netpublicator reader instead.                                    |
| vetlanda.se                               | 403. Nothing opened on the site; the row rests on search results.                                                                        |
| eksjo.se                                  | 403 to curl on the front page and robots.txt. The row rests on search results.                                                           |
| nassjo.se                                 | 403 to curl. The separate diary host diariet.nassjo.se was used.                                                                         |
| meetingsplus.vll.se (Region Västerbotten) | Timed out, so unexamined (not a refusal). Protocol PDFs on the region's own site were read.                                              |
| Vänsterpartiet local sites                | 403 or Cloudflare challenge; 59 reports mention it. Their manifestos need to be fetched by hand by a person or requested from the party. |

Smaller cases: web-TV hosts and local newspapers that answered 403 or 429 were left alone and are not ingest
sources. Sollefteå's site sets a cookie through a redirect before it serves pages (no challenge seen).

Two things to know about how the research itself went:

- Nyköping: some requests with Python's default user agent got 403, while curl's default user agent got 200
  and was used. Treat that site as needing the municipality's agreement before scheduled fetching.
- Linköping: one budget file was downloaded through a Google Drive path that robots.txt disallows for
  crawlers. A scheduled ingest must not use it.
- Method note: 37 of the reports cite an svt.se news page, mostly for who governs. SVT's robots.txt says AI
  assistants may not fetch its content, so confirm those majority entries from another source before the site
  uses them. SVT must not be ingested.

## Robots.txt, terms and licence

The owner's rule: robots.txt does not block a task that a person starts and follows, so research could read a
few pages. **An unattended scheduled ingest is a crawler and is judged per site.** Logins, CAPTCHAs, 403s and
tool refusals are never bypassed. The findings below are what the reports saw; re-check robots.txt on every run.

### Disallows that matter for a scheduled ingest

| Host                                  | Rule seen                                               | Affects                                                                                                                        |
| ------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| opengov.360online.com                 | `Disallow: /`                                           | Botkyrka, Kalmar, Sundbyberg, Upplands-Bro, Värmdö, Region Blekinge, Region Sörmland, Region Uppsala, Västra Götalandsregionen |
| varmdo.pj.360online.com               | `Disallow: /`                                           | Värmdö                                                                                                                         |
| kavlingekommun.opengov.360online.com  | `Disallow: /`                                           | Kävlinge (not its primary source)                                                                                              |
| umea.opengov.360online.com            | `Disallow: /`                                           | Umeå's diary only; council documents are on umea.se                                                                            |
| moten.lund.se, publikaarenden.lund.se | `Disallow: /`                                           | Lund, meeting documents and diary                                                                                              |
| diariet.hassleholm.se                 | `Disallow: /`                                           | Hässleholm's diary, its primary source                                                                                         |
| webbdiariet.harryda.se                | `Disallow: /`                                           | Härryda's diary; council PDFs are on harryda.se                                                                                |
| searchport.kumla.se                   | `Disallow: /`                                           | Kumla's diary, the source of its `yes` motion list                                                                             |
| rvn.se                                | `/api/` disallowed                                      | Region Västernorrland: the listing endpoint is there, the PDFs are not                                                         |
| trosa.se                              | `/app/uploads/` disallowed                              | Trosa: all protocol PDFs                                                                                                       |
| hoor.se                               | `/app/uploads/` disallowed                              | Höör: budget PDFs                                                                                                              |
| tanum.se                              | everything disallowed for ClaudeBot and other AI agents | Tanum                                                                                                                          |
| osthammar.se                          | `/dokument/` disallowed for AI agents                   | Östhammar: motion pages and document lists                                                                                     |

This list is what a search of the reports' Terms sections found; it may be incomplete, and many reports only
read part of a robots.txt. Most municipal sites disallow only query strings, print views and similar
technical paths, and several meeting hosts have no robots.txt at all. Neither is a permission. Some sites ask
for a `Crawl-delay` (30 seconds at regiongavleborg.se).

### Licence

- Few places state reuse terms for council documents. Where a report found open wording it was usually for
  open-data sets or web text (for example Gävle's CC0 open data, Trelleborg's CC BY-SA texts and images,
  Järfälla's "free to use with source"), and it is mostly unclear whether protocols are covered. Check each.
- Decisions and statements of authorities are generally exempt from copyright (9 § upphovsrättslagen). This is
  general knowledge, not legal advice; motions, attachments, party budgets and manifestos may be protected.
  Quote briefly and link.
- Protocols and vote lists name people with their political affiliation, which is sensitive personal data
  under GDPR. Store what concerns elected representatives in their role, preferably as party totals. Do not
  ingest citizens' proposals' authors or other private persons.

A scheduled ingest should identify itself, run at about one request per second or slower, cache, and fetch
only new or changed documents.

## Who to contact

Ask before scheduling anything against a host that disallows it, refuses clients or has an undocumented API.

| About                    | Contact recorded in the reports          |
| ------------------------ | ---------------------------------------- |
| Region Skåne (refused)   | region@skane.se (seen in search results) |
| Lund (robots)            | lunds.kommun@lund.se                     |
| Helsingborg (diary API)  | kontaktcenter@helsingborg.se             |
| Jönköping (reader API)   | kommunstyrelse@jonkoping.se              |
| Linköping                | kontakt@linkoping.se                     |
| Norrköping (diary API)   | kontakt@norrkoping.se                    |
| Umeå                     | kommunikation@umea.se                    |
| Ulricehamn               | kommun@ulricehamn.se                     |
| Härryda                  | kansli@harryda.se                        |
| Malmö (older protocols)  | kommunstyrelsen@malmo.se                 |
| Örebro (older protocols) | kommun@orebro.se                         |
| Region Östergötland      | registrator@regionostergotland.se        |

For the other blocked or disallowing places (Karlskrona, Vetlanda, Eksjö, Nässjö, Hässleholm, Kumla, the
OpenGov users and so on) write to the kommunkansli or registrator; no address was recorded. A vendor-wide
answer for OpenGov (Tietoevry) would not replace each owner's consent.

## Comparison table

Group is the adapter grouping above. Access: `api`, `json` (embedded in a page), `html`, `pdf`. From: earliest
year found. Votes: best form seen. Majority is as the agent reported it after the 2026 election and is not
verified; "inferred" and "minority" are the agent's words.

### Regions

| Region                     | Group                  | Access | From | Votes  | Motion list | Effort | Majority (seats/total)               |
| -------------------------- | ---------------------- | ------ | ---- | ------ | ----------- | ------ | ------------------------------------ |
| Region Blekinge            | Public 360 OpenGov     | html   | 2019 | member | no          | 2      | S+M+C, 35/57                         |
| Region Dalarna             | Netpublicator          | api    | 2019 | member | yes         | 3      | S+C+V+Dalarnas sjukvårdsparti, 43/83 |
| Region Gävleborg           | MeetingPlus            | html   | 2019 | member | no          | 2      | S, V, C, MP, 40/75                   |
| Region Halland             | MeetingPlus            | html   | 2017 | member | yes         | 2      | M+SD+KD+L, 40/71                     |
| Region Jämtland Härjedalen | MeetingPlus            | html   | 2016 | member | no          | 2      | M, C, KD, MP (minority), 26/55       |
| Region Jönköpings län      | One-off                | pdf    | 2018 | member | yes         | 3      | S+VD+V+C, 41/81                      |
| Region Kalmar län          | Netpublicator          | api    | 2024 | member | no          | 3      | S+C+V+MP, 34/67                      |
| Region Kronoberg           | Netpublicator          | json   | 2023 | member | no          | 3      | S+M+ViK, 35/61                       |
| Region Norrbotten          | Ciceron                | api    | 2018 | member | yes         | 3      | S+V+C+MP, 39/71                      |
| Region Skåne               | One-off                | pdf    | 2021 | totals | no          | 5      | M+SD+KD+L, 76/149                    |
| Region Stockholm           | Netpublicator          | html   | 2014 | member | yes         | 3      | S+MP+KD+C+L, 80/149                  |
| Region Sörmland            | Public 360 OpenGov     | html   | 2015 | member | yes         | 2      | M, SD, KD, VfP, 40/79                |
| Region Uppsala             | Public 360 OpenGov     | html   | 2016 | member | no          | 2      | S, V, C, MP, 56/101                  |
| Region Värmland            | Netpublicator          | api    | 2019 | member | no          | 3      | S+C+V+MP, 42/81                      |
| Region Västerbotten        | MeetingPlus            | pdf    | 2023 | member | no          | 3      | S, V (minority), 32/71               |
| Region Västernorrland      | Optimizely / Episerver | api    | 2021 | member | no          | 3      | S+M+KD, 38/71                        |
| Region Västmanland         | MeetingPlus            | html   | 2018 | member | yes         | 2      | M+KD+L+SD (SD samarbetsparti), 39/77 |
| Region Örebro län          | MeetingPlus            | html   | 2017 | totals | no          | 3      | S+C+KD+V, 36/71                      |
| Region Östergötland        | Netpublicator          | api    | 2015 | member | no          | 3      | S+V+C+MP, 51/101                     |
| Västra Götalandsregionen   | Public 360 OpenGov     | html   | 1998 | member | yes         | 2      | S+V+C+MP, 78/149                     |

### Municipalities

| #   | Municipality   | Pop.   | Group                     | Access | From | Votes     | Motion list | Effort | Majority (seats/total)                                                                                                                   |
| --- | -------------- | ------ | ------------------------- | ------ | ---- | --------- | ----------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Stockholm      | 995574 | MeetingPlus               | html   | 2018 | none seen | no          | 3      | S+V+MP, 53/101                                                                                                                           |
| 2   | Göteborg       | 608993 | One-off                   | html   | 2023 | member    | no          | 3      | S+V+MP, 43/81                                                                                                                            |
| 3   | Malmö          | 365644 | MeetingPlus               | html   | 2022 | member    | yes         | 2      | S+V+MP, 35/61                                                                                                                            |
| 4   | Uppsala        | 248016 | Optimizely / Episerver    | html   | 2010 | member    | no          | 2      | S+V+MP+L, 43/81                                                                                                                          |
| 5   | Linköping      | 168035 | Ciceron                   | api    | 2017 | member    | no          | 3      | S+LL+V+C, 40/79                                                                                                                          |
| 6   | Västerås       | 160634 | Sitevision: HTML links    | html   | 2006 | totals    | no          | 3      | S+V+C+KD, 31/61                                                                                                                          |
| 7   | Örebro         | 160140 | Sitevision: embedded JSON | json   | 2023 | member    | no          | 2      | S+M+C, 33/65                                                                                                                             |
| 8   | Helsingborg    | 152091 | Ciceron                   | api    | 2025 | member    | yes         | 3      | M+SD+KD+L, 33/65                                                                                                                         |
| 9   | Jönköping      | 147654 | Netpublicator             | api    | 2020 | member    | no          | 3      | M+KD+SD+L, 43/81                                                                                                                         |
| 10  | Norrköping     | 144980 | One-off                   | api    | 2007 | totals    | yes         | 2      | S+V+MP+C, 43/85                                                                                                                          |
| 11  | Umeå           | 134249 | Sitevision: embedded JSON | json   | 2020 | member    | yes         | 2      | S+MP (minority), 27/65                                                                                                                   |
| 12  | Lund           | 131590 | MeetingPlus               | html   | 2019 | member    | no          | 3      | S+M (minority), 29/65                                                                                                                    |
| 13  | Borås          | 114872 | Sitevision: embedded JSON | json   | 2019 | member    | yes         | 2      | M+KD+SD+L, 37/73                                                                                                                         |
| 14  | Huddinge       | 114304 | MeetingPlus               | html   | 2019 | member    | no          | 3      | S+V+MP+C, 32/61                                                                                                                          |
| 15  | Nacka          | 112112 | One-off                   | html   | 1998 | member    | no          | 3      | M+C+KD+L (minority), 30/61                                                                                                               |
| 16  | Eskilstuna     | 107203 | Netpublicator             | api    | 2022 | member    | no          | 2      | S+M+C, 36/65                                                                                                                             |
| 17  | Halmstad       | 106084 | Ciceron                   | api    | 2025 | member    | yes         | 2      | S, KD, C, MP, L, Halmstadpartiet, 37/71                                                                                                  |
| 18  | Gävle          | 103838 | MeetingPlus               | html   | 2017 | member    | yes         | 2      | S+M, 35/65                                                                                                                               |
| 19  | Södertälje     | 102911 | Ciceron                   | api    | 2017 | member    | no          | 3      | M, SD, KD, RP, L, 34/65                                                                                                                  |
| 20  | Haninge        | 100895 | Ciceron                   | api    | 2021 | member    | no          | 2      | S+V+C+MP, 32/61                                                                                                                          |
| 21  | Sundsvall      | 99048  | Sitevision: embedded JSON | json   | 2025 | member    | yes         | 2      | S+V+C, 34/71 seats, governing with MP (3), 37/71 together                                                                                |
| 22  | Växjö          | 98334  | Ciceron                   | api    | 2014 | member    | yes         | 2      | M+KD+C+L minority with SD support; 25/61 (32/61 with SD)                                                                                 |
| 23  | Karlstad       | 98084  | Netpublicator             | api    | 2019 | member    | yes         | 2      | S+C+MP minority 28/61, V in "valteknisk samverkan" (33/61 with V)                                                                        |
| 24  | Botkyrka       | 95905  | Public 360 OpenGov        | html   | 2014 | member    | no          | 3      | S, V, TUP, MP, 45/75                                                                                                                     |
| 25  | Järfälla       | 88950  | Netpublicator             | api    | 2013 | member    | no          | 2      | S+V+MP+C, 33/61                                                                                                                          |
| 26  | Kristianstad   | 86379  | Sitevision: JSON endpoint | api    | 2023 | member    | yes         | 3      | S+M+C, 35/65                                                                                                                             |
| 27  | Kungsbacka     | 85792  | Sitevision: JSON endpoint | api    | 2024 | member    | no          | 2      | M+C+L+KD, 33/61                                                                                                                          |
| 28  | Solna          | 85789  | Sitevision: HTML links    | html   | 2024 | member    | no          | 3      | S+V+C+MP, 34/61                                                                                                                          |
| 29  | Luleå          | 79645  | Sitevision: JSON endpoint | api    | 2018 | member    | yes         | 2      | S+C+MP (minority), 30/61                                                                                                                 |
| 30  | Skellefteå     | 78150  | Ciceron                   | api    | 2021 | member    | no          | 2      | S+V+MP, 35/65                                                                                                                            |
| 31  | Täby           | 77744  | Sitevision: JSON endpoint | api    | 2020 | member    | no          | 2      | M+L+KD, 37/61                                                                                                                            |
| 32  | Sollentuna     | 77624  | Ciceron                   | api    | 2019 | member    | no          | 3      | M+C+L+KD, 31/61                                                                                                                          |
| 33  | Kalmar         | 72704  | Public 360 OpenGov        | html   | 2023 | member    | yes         | 2      | S+M, 39/61                                                                                                                               |
| 34  | Mölndal        | 71420  | Ciceron                   | api    | 1971 | member    | yes         | 2      | S+M ("Samverkan för Mölndal"), 31/61                                                                                                     |
| 35  | Varberg        | 69070  | Sitevision: JSON endpoint | api    | 2024 | member    | no          | 2      | S, C, KD, V, MP, 32/61                                                                                                                   |
| 36  | Norrtälje      | 66585  | MeetingPlus               | html   | 2019 | member    | yes         | 2      | S, C, L, MP minority 28/61, with V support 31/61                                                                                         |
| 37  | Karlskrona     | 66301  | Netpublicator             | api    | 2000 | totals    | yes         | 2      | S+C+V+MP, 39/75                                                                                                                          |
| 38  | Östersund      | 64979  | Ciceron                   | api    | 2015 | member    | yes         | 2      | S+C ("Mittstyret"), 31/61                                                                                                                |
| 39  | Gotland        | 60971  | MeetingPlus               | html   | 2023 | member    | yes         | 2      | S+C+V, 40/71                                                                                                                             |
| 40  | Falun          | 59945  | Netpublicator             | json   | 2020 | member    | no          | 2      | S+M, 31/61                                                                                                                               |
| 41  | Trollhättan    | 59003  | Evolution / DocumentWeb   | api    | 2024 | member    | yes         | 2      | M+C+KD minority 23/61 (budget 2027 passed 31-30 with SD)                                                                                 |
| 42  | Nyköping       | 58344  | Netpublicator             | pdf    | 2018 | member    | no          | 3      | minority M+SD+KD+L 29/61 (33/61 counting election cooperation with C)                                                                    |
| 43  | Skövde         | 57995  | Optimizely / Episerver    | json   | 2024 | member    | no          | 2      | M, S, KD, 32/61                                                                                                                          |
| 44  | Uddevalla      | 57010  | Lex2                      | api    | 2020 | member    | yes         | 2      | SD+M+UP+KD+L, 31/61                                                                                                                      |
| 45  | Sundbyberg     | 56274  | Public 360 OpenGov        | html   | 2012 | member    | no          | 3      | S+V+MP, 31/61                                                                                                                            |
| 46  | Örnsköldsvik   | 55443  | Netpublicator             | api    | 2024 | member    | no          | 2      | S, NP, V, 31/61                                                                                                                          |
| 47  | Sigtuna        | 52767  | Netpublicator             | api    | 2009 | member    | yes         | 2      | M+SD+KD+L, 31/61                                                                                                                         |
| 48  | Hässleholm     | 52114  | Ciceron                   | api    | 2022 | member    | no          | 3      | S+M+L minority, 25/61 (budget 2027 passed with V and MP, 31/61)                                                                          |
| 49  | Borlänge       | 51425  | Netpublicator             | api    | 2019 | member    | yes         | 2      | S+M, 33/61                                                                                                                               |
| 50  | Upplands Väsby | 50323  | Netpublicator             | api    | 2019 | member    | no          | 2      | S+Väsbys Bästa+V+MP, 33/61                                                                                                               |
| 51  | Kungälv        | 50313  | Optimizely / Episerver    | pdf    | 2025 | totals    | no          | 2      | S+M+C, 31/61                                                                                                                             |
| 52  | Österåker      | 49787  | Sitevision: HTML links    | html   | 2011 | member    | no          | 3      | M+C+KD+L, 34/61                                                                                                                          |
| 53  | Tyresö         | 49179  | Lex2                      | api    | 2004 | member    | no          | 3      | S+M, 37/61                                                                                                                               |
| 54  | Enköping       | 48591  | MeetingPlus               | html   | 2024 | member    | no          | 2      | S+M+L, 31/61                                                                                                                             |
| 55  | Lidingö        | 48377  | Netpublicator             | json   | 2018 | member    | no          | 2      | Moderaterna + Lidingöpartiet, 31/61                                                                                                      |
| 56  | Falkenberg     | 47337  | Evolution / DocumentWeb   | pdf    | 2019 | member    | yes         | 3      | M, C, KD, L minority 27/61 (M and KD have a pact with SD, 9)                                                                             |
| 57  | Landskrona     | 47309  | Netpublicator             | api    | 2014 | member    | no          | 2      | L+M+MP, 32/61 (L 26, M 4, MP 2; inferred from kommunalråd posts, no published agreement found)                                           |
| 58  | Trelleborg     | 47269  | MeetingPlus               | api    | 2018 | member    | no          | 2      | S+M+C, 32/61                                                                                                                             |
| 59  | Värmdö         | 46635  | Public 360 OpenGov        | pdf    | 2011 | member    | yes         | 4      | M+SD+KD, 26/51                                                                                                                           |
| 60  | Ängelholm      | 45110  | Ciceron                   | html   | 2026 | member    | no          | 3      | M+C+L+KD (Alliansen, minority), 22/51                                                                                                    |
| 61  | Lerum          | 43570  | Netpublicator             | api    | 2018 | member    | yes         | 2      | M+S+L, 27/51                                                                                                                             |
| 62  | Motala         | 43505  | Ciceron                   | api    | 2023 | member    | no          | 3      | S+C+V+MP, 30/57                                                                                                                          |
| 63  | Alingsås       | 42722  | MeetingPlus               | html   | 2018 | member    | no          | 2      | S+V+C+MP, 26/51                                                                                                                          |
| 64  | Piteå          | 42447  | Optimizely / Episerver    | pdf    | 2022 | member    | no          | 3      | S+C+MP, 27/51                                                                                                                            |
| 65  | Partille       | 41060  | Netpublicator             | api    | 2026 | member    | yes         | 2      | S+MP+V+C, 26/51                                                                                                                          |
| 66  | Lidköping      | 40425  | Netpublicator             | api    | 2022 | member    | yes         | 2      | S, M, KD, C, 27/51                                                                                                                       |
| 67  | Vänersborg     | 40041  | Evolution / DocumentWeb   | api    | 2013 | member    | yes         | 2      | M, C, KD, L, 19/51 (minority)                                                                                                            |
| 68  | Härryda        | 40003  | Sitevision: HTML links    | html   | 2024 | member    | no          | 3      | M, C, L, KD, SOKP, 26/51                                                                                                                 |
| 69  | Strängnäs      | 39313  | Sitevision: HTML links    | html   | 2024 | member    | yes         | 2      | M+S, 30/55                                                                                                                               |
| 70  | Sandviken      | 38360  | Sitevision: JSON endpoint | api    | 2024 | member    | no          | 3      | M+SD+KD, 26/51                                                                                                                           |
| 71  | Vellinge       | 37816  | MeetingPlus               | html   | 2019 | member    | no          | 3      | M + C, 26/51 (inferred from the council's M+C electoral cooperation; no signed agreement found)                                          |
| 72  | Hudiksvall     | 37528  | Sitevision: HTML links    | pdf    | 2022 | member    | no          | 3      | S+C+V, 28/51                                                                                                                             |
| 73  | Västervik      | 36447  | Netpublicator             | api    | 2024 | member    | no          | 2      | S+C+V+MP, 29/57                                                                                                                          |
| 74  | Mark           | 35155  | Netpublicator             | api    | 2023 | member    | yes         | 2      | minority S+V+MP ("Tillsammans för Mark"), 18/51                                                                                          |
| 75  | Vallentuna     | 35119  | Sitevision: embedded JSON | json   | 1996 | member    | no          | 2      | M+C+L+KD, 28/51                                                                                                                          |
| 76  | Eslöv          | 34922  | WordPress                 | api    | 2020 | member    | yes         | 3      | S+M+L, 26/51                                                                                                                             |
| 77  | Värnamo        | 34542  | Sitevision: HTML links    | pdf    | 2023 | member    | no          | 3      | M, C, KD, L, 26/51                                                                                                                       |
| 78  | Katrineholm    | 34154  | Sitevision: HTML links    | pdf    | 2021 | totals    | no          | 3      | S+M, 28/51                                                                                                                               |
| 79  | Upplands-Bro   | 32868  | Public 360 OpenGov        | html   | 2018 | member    | no          | 3      | S+M+C, 30/51                                                                                                                             |
| 80  | Falköping      | 32806  | Sitevision: JSON endpoint | api    | 2023 | member    | no          | 2      | M+S+KD, 31/51                                                                                                                            |
| 81  | Ale            | 32576  | Sitevision: embedded JSON | json   | 2021 | member    | no          | 2      | S+V+C+MP+L, 26/51                                                                                                                        |
| 82  | Kävlinge       | 32477  | Netpublicator             | api    | 2016 | member    | yes         | 3      | M+SD+KD+L, 27/51                                                                                                                         |
| 83  | Danderyd       | 32425  | MeetingPlus               | pdf    | 2016 | member    | no          | 3      | M+L+KD, 28/51                                                                                                                            |
| 84  | Ystad          | 32106  | Sitevision: HTML links    | pdf    | 2024 | member    | no          | 2      | S+C+MP+V, 27/51                                                                                                                          |
| 85  | Karlshamn      | 31751  | Evolution / DocumentWeb   | api    | 2017 | member    | no          | 3      | S+C+V+MP, 27/51                                                                                                                          |
| 86  | Nässjö         | 31587  | Evolution / DocumentWeb   | api    | 2013 | member    | yes         | 2      | S, M, KD, 29/57                                                                                                                          |
| 87  | Nynäshamn      | 30579  | Sitevision: HTML links    | html   | 2024 | member    | no          | 3      | S+SN+V+MP+PPiN (minority), 20/41                                                                                                         |
| 88  | Karlskoga      | 30180  | Ciceron                   | api    | 2025 | member    | no          | 2      | M 23 + KD 2 + C 1 = 26/51 (L in the alliance, no seats)                                                                                  |
| 89  | Gislaved       | 28936  | Sitevision: JSON endpoint | api    | 2019 | member    | no          | 2      | MiG, S, V, WeP (Samverkan Gislaved), 25/49                                                                                               |
| 90  | Ekerö          | 28910  | Netpublicator             | api    | 2013 | member    | no          | 2      | M+SD+KD+L, 22/41                                                                                                                         |
| 91  | Ronneby        | 28741  | Ciceron                   | api    | 2015 | member    | yes         | 3      | S+C+L (minority, inferred from joint 2027 budget), 19/49                                                                                 |
| 92  | Mjölby         | 28695  | Netpublicator             | api    | 2026 | none seen | yes         | 2      | S+C+KD+L+MP ("Handslag för Mjölby"), 23/45                                                                                               |
| 93  | Höganäs        | 28430  | Sitevision: HTML links    | pdf    | 2022 | member    | no          | 3      | M+C+KD+MP, 26/41                                                                                                                         |
| 94  | Ljungby        | 28280  | Ciceron                   | api    | 2022 | member    | no          | 2      | M, KD, C, MP ("Maxialliansen"), 25/49                                                                                                    |
| 95  | Boden          | 28049  | Ciceron                   | api    | 2022 | member    | no          | 2      | S+C+BA+SJVP, 27/49                                                                                                                       |
| 96  | Stenungsund    | 27851  | Sitevision: HTML links    | pdf    | 2024 | member    | no          | 3      | M+S+KD, 26/51                                                                                                                            |
| 97  | Vetlanda       | 27528  | Sitevision: HTML links    | pdf    | 2019 | member    | no          | 4      | S+M+C, 24/45                                                                                                                             |
| 98  | Staffanstorp   | 27303  | Netpublicator             | api    | 2020 | member    | yes         | 2      | M, 22/41                                                                                                                                 |
| 99  | Oskarshamn     | 26923  | Optimizely / Episerver    | pdf    | 2026 | member    | no          | 3      | SD, M, KD, L, 27/49                                                                                                                      |
| 100 | Ludvika        | 26634  | Sitevision: HTML links    | pdf    | 2022 | member    | no          | 3      | S+M+KD, 27/45                                                                                                                            |
| 101 | Laholm         | 26595  | Sitevision: HTML links    | pdf    | 2024 | member    | no          | 3      | S, M, C, KD ("Ansvar för Laholm"), 24/41                                                                                                 |
| 102 | Bollnäs        | 26243  | One-off                   | json   | 1997 | member    | no          | 3      | S+BP+C, 24/45                                                                                                                            |
| 103 | Köping         | 25729  | Sitevision: embedded JSON | json   | 2016 | member    | no          | 3      | S+M+V+C, 30/49                                                                                                                           |
| 104 | Arvika         | 25547  | Sitevision: HTML links    | pdf    | 2021 | member    | no          | 3      | M+SD+KD, 20/49 (25/49 with support party Arvikapartiet)                                                                                  |
| 105 | Ulricehamn     | 24985  | Ciceron                   | api    | 2023 | member    | yes         | 3      | minority rule S+M+MP+KD+L, 23/49                                                                                                         |
| 106 | Lomma          | 24715  | Netpublicator             | api    | 2022 | member    | no          | 2      | an ex-M group, Fokus, SD, L (minority), 20/45                                                                                            |
| 107 | Mariestad      | 24583  | Sitevision: HTML links    | pdf    | 2024 | member    | no          | 3      | M+KD+SD, 27/49                                                                                                                           |
| 108 | Söderhamn      | 24545  | Ciceron                   | api    | 2019 | member    | yes         | 2      | S+C+V+MP, 28/49                                                                                                                          |
| 109 | Härnösand      | 24515  | Sitevision: HTML links    | pdf    | 2019 | member    | yes         | 3      | S+M 22/43, plus L in a technical cooperation (23/43)                                                                                     |
| 110 | Kristinehamn   | 23756  | Netpublicator             | api    | 2018 | member    | yes         | 2      | M+SD+L+KD, 23/41                                                                                                                         |
| 111 | Svedala        | 23581  | Optimizely / Episerver    | pdf    | 2014 | member    | no          | 3      | M, C, L, BP (fyrklövern), 17/45, minority                                                                                                |
| 112 | Lindesberg     | 23141  | Sitevision: embedded JSON | json   | 2017 | member    | no          | 2      | M, SD, KD, L (minority), 21/45                                                                                                           |
| 113 | Håbo           | 22973  | Sitevision: HTML links    | pdf    | 2004 | member    | yes         | 4      | S, M, C, KD, MP, 21/41                                                                                                                   |
| 114 | Sala           | 22843  | Evolution / DocumentWeb   | html   | 2013 | member    | yes         | 2      | SD, M, SBÄ, KD, 23/45                                                                                                                    |
| 115 | Kumla          | 22681  | Sitevision: JSON endpoint | api    | 2022 | totals    | yes         | 3      | M 8 + L 7 + C 4 + KD 2 with SD 7 (joint budget 2027), 28/45; formal status of SD not verified                                            |
| 116 | Kiruna         | 22426  | Ciceron                   | api    | 2019 | member    | no          | 2      | S, V, Sámelistu/Samelistan, Sjukvårdspartiet, 26/45                                                                                      |
| 117 | Avesta         | 22417  | Optimizely / Episerver    | pdf    | 2024 | member    | no          | 3      | S+C+V+MP, 21/41                                                                                                                          |
| 118 | Östhammar      | 22138  | Optimizely / Episerver    | html   | 2016 | member    | yes         | 2      | M, SD, KD, BoA, 26/49                                                                                                                    |
| 119 | Finspång       | 21623  | Sitevision: JSON endpoint | api    | 2018 | member    | no          | 3      | no governing majority; budget S+C+V+MP 21/45; election cooperation M+SD+L+KD 24/45 controls kommunstyrelsen; new styre due by 2027-02-28 |
| 120 | Knivsta        | 21193  | MeetingPlus               | html   | 2016 | member    | no          | 2      | Knivsta.Nu, SD, KD, L, 16/31                                                                                                             |
| 121 | Tierp          | 21104  | Sitevision: JSON endpoint | api    | 2024 | member    | no          | 3      | M+KD+SD+Tierpslistan, 21/41                                                                                                              |
| 122 | Mora           | 20540  | Sitevision: JSON endpoint | api    | 2015 | member    | no          | 2      | S+Morapartiet+KD, 21/41                                                                                                                  |
| 123 | Burlöv         | 20101  | Netpublicator             | api    | 2019 | member    | yes         | 3      | S+V+MP, 21/41                                                                                                                            |
| 124 | Nybro          | 19951  | One-off                   | html   | 2025 | member    | no          | 2      | M, KD, L, SD ("Nybrounionen", 20/41) with NLSP cooperation, 22/41                                                                        |
| 125 | Alvesta        | 19830  | WordPress                 | pdf    | 2022 | member    | no          | 2      | M+SD+KD+AA, 26/49                                                                                                                        |
| 126 | Sjöbo          | 19337  | Evolution / DocumentWeb   | api    | 2023 | member    | no          | 3      | SD+KD (minority rule), 19/41                                                                                                             |
| 127 | Simrishamn     | 18890  | Sitevision: HTML links    | pdf    | 2023 | member    | no          | 3      | M+SD+KD+L (Österlensamverkan, minority), 18/41                                                                                           |
| 128 | Skara          | 18707  | Netpublicator             | api    | 2020 | member    | no          | 3      | M+SD+KD, 24/45                                                                                                                           |
| 129 | Tranås         | 18604  | MeetingPlus               | html   | 2022 | member    | no          | 2      | S+M+KD, 23/41                                                                                                                            |
| 130 | Ljusdal        | 18445  | Sitevision: HTML links    | pdf    | 2012 | member    | no          | 3      | L, C, MP, LB ("Mittenstyret", composition inferred), 21/41                                                                               |
| 131 | Sollefteå      | 18396  | Sitevision: HTML links    | pdf    | 2023 | totals    | no          | 3      | C+M+KD minority, 16/39 (SD support, 21/39)                                                                                               |
| 132 | Eksjö          | 17792  | Sitevision: HTML links    | pdf    | 2022 | totals    | no          | 4      | S+M, 26/49                                                                                                                               |
| 133 | Klippan        | 17714  | Evolution / DocumentWeb   | api    | 2022 | member    | no          | 2      | S+M+C (support L, MP, V), 18/35                                                                                                          |
| 134 | Älmhult        | 17653  | Sitevision: embedded JSON | json   | 2023 | member    | no          | 2      | S+M, 22/41                                                                                                                               |
| 135 | Timrå          | 17521  | Sitevision: HTML links    | pdf    | 2023 | member    | no          | 3      | S+M+C, 22/41                                                                                                                             |
| 136 | Höör           | 17518  | Ciceron                   | api    | 2023 | member    | no          | 2      | M+C+L+KD, 18/41 (minority)                                                                                                               |
| 137 | Salem          | 17507  | Ciceron                   | api    | 2024 | member    | no          | 3      | M, SD, R, KD ("Samverkan för Salem"), 17/31                                                                                              |
| 138 | Kramfors       | 17491  | Sitevision: embedded JSON | json   | 2024 | member    | no          | 2      | Norrlandspartiet + Centerpartiet + Moderaterna, 19/35                                                                                    |
| 139 | Sölvesborg     | 17430  | Evolution / DocumentWeb   | api    | 2017 | member    | yes         | 3      | S+M+C+SoL, 25/49                                                                                                                         |
| 140 | Gällivare      | 17233  | Sitevision: embedded JSON | json   | 2019 | totals    | no          | 3      | M+KD+SD, 18/35                                                                                                                           |
| 141 | Skurup         | 17099  | Sitevision: HTML links    | pdf    | 2025 | member    | no          | 3      | M+SD+KD, 25/39                                                                                                                           |
| 142 | Hammarö        | 16992  | Netpublicator             | api    | 2015 | member    | no          | 2      | S+C+MP+V+SoB, 16/31                                                                                                                      |
| 143 | Hallstahammar  | 16653  | Sitevision: JSON endpoint | api    | 2020 | member    | no          | 2      | S+V+MP+one independent, 19/37                                                                                                            |
| 144 | Åstorp         | 16449  | Netpublicator             | api    | 2023 | member    | no          | 3      | minority SD+M+KD, 15/31 seats (seat split inferred, see Majority)                                                                        |
| 145 | Mörbylånga     | 16224  | Ciceron                   | api    | 2020 | member    | yes         | 2      | S+C+V+MP, 22/43                                                                                                                          |
| 146 | Leksand        | 16137  | Netpublicator             | api    | 2022 | member    | yes         | 3      | M+S+C+L minority 20/41, MP (2) technical cooperation = 22/41                                                                             |
| 147 | Hallsberg      | 16120  | Sitevision: HTML links    | pdf    | 2023 | member    | no          | 3      | S+C+KD+MP, 23/45                                                                                                                         |
| 148 | Tjörn          | 16092  | Sitevision: HTML links    | pdf    | 2023 | member    | yes         | 3      | M, L, SD, KD, C, 25/41                                                                                                                   |
| 149 | Vara           | 16088  | Netpublicator             | api    | 2010 | member    | no          | 2      | M+SD+KD, 23/41                                                                                                                           |
| 150 | Båstad         | 16026  | Ciceron                   | api    | 2020 | none seen | no          | 3      | M+S+L+KD (Samverkan för Bjäre), 22/37                                                                                                    |
| 151 | Bjuv           | 15985  | Sitevision: HTML links    | pdf    | 2020 | member    | no          | 3      | S+C+V+KD ("Samverkan för Bjuv"), 16/31                                                                                                   |
| 152 | Krokom         | 15680  | Ciceron                   | api    | 2017 | member    | no          | 2      | C+M+MP+KD, 21/41                                                                                                                         |
| 153 | Hörby          | 15562  | Ciceron                   | api    | 2020 | member    | no          | 3      | SD+M+L, 18/31                                                                                                                            |
| 154 | Kalix          | 15391  | Optimizely / Episerver    | pdf    | 2024 | totals    | no          | 3      | S+C+MP (minority rule), 18/37                                                                                                            |
| 155 | Vimmerby       | 15384  | Sitevision: embedded JSON | json   | 2017 | totals    | no          | 2      | S+C+V, 24/45                                                                                                                             |
| 156 | Flen           | 15362  | Sitevision: embedded JSON | json   | 2025 | member    | no          | 3      | M, C, L, KD, MP (minority), 16/39                                                                                                        |
| 157 | Orust          | 15352  | Sitevision: JSON endpoint | api    | 2000 | member    | no          | 2      | S+M+C+L, 23/41                                                                                                                           |
| 158 | Hedemora       | 15281  | WordPress                 | pdf    | 2023 | member    | yes         | 2      | S, C, KL, V, MP, 20/35                                                                                                                   |
| 159 | Trosa          | 14927  | WordPress                 | pdf    | 2018 | member    | no          | 2      | M+C+L+KD (Allians för Trosa kommun), 19/35                                                                                               |
| 160 | Säffle         | 14899  | Sitevision: HTML links    | pdf    | 2021 | member    | no          | 3      | S+M+KD+MP+L, 22/41                                                                                                                       |
| 161 | Vaggeryd       | 14825  | MeetingPlus               | html   | 2019 | member    | yes         | 2      | M, SD, KD, L, 21/41                                                                                                                      |
| 162 | Söderköping    | 14789  | Ciceron                   | api    | 2022 | member    | no          | 3      | M+S+KD+C+L, 24/39                                                                                                                        |
| 163 | Svalöv         | 14543  | Sitevision: embedded JSON | json   | 2021 | member    | yes         | 2      | SD+M+KD, 18/35                                                                                                                           |
| 164 | Lilla Edet     | 14442  | Sitevision: HTML links    | pdf    | 2013 | member    | no          | 3      | S, C, M, 17/31                                                                                                                           |
| 165 | Heby           | 14345  | Sitevision: HTML links    | pdf    | 2025 | member    | no          | 3      | S+C+KD+MP, 21/41                                                                                                                         |
| 166 | Arboga         | 13980  | Sitevision: embedded JSON | json   | 2019 | member    | no          | 2      | S+V+C+MP, 17/31                                                                                                                          |
| 167 | Östra Göinge   | 13978  | Ciceron                   | api    | 2015 | member    | no          | 3      | M+C+KD, 17/31                                                                                                                            |
| 168 | Lysekil        | 13907  | Ciceron                   | api    | 2020 | member    | no          | 3      | M, SD, L, C (inferred from posts and budget vote), 16/31                                                                                 |
| 169 | Hultsfred      | 13673  | WordPress                 | pdf    | 2013 | member    | no          | 2      | S+C+V (inferred), 23/45                                                                                                                  |
| 170 | Tomelilla      | 13639  | Sitevision: HTML links    | pdf    | 2025 | member    | yes         | 3      | M, SD, KD, 23/41                                                                                                                         |
| 171 | Strömstad      | 13482  | Sitevision: embedded JSON | json   | 2023 | member    | no          | 3      | S+M+V+KD, 23/39                                                                                                                          |
| 172 | Habo           | 13456  | MeetingPlus               | html   | 2022 | member    | yes         | 2      | S, KD, C, V, MP, Liberalt initiativ, 18/35                                                                                               |
| 173 | Sunne          | 13356  | Lex2                      | api    | 2021 | member    | no          | 3      | M+C+L (Sunnealliansen), 20/41, minority                                                                                                  |
| 174 | Götene         | 13286  | Netpublicator             | api    | 2019 | member    | yes         | 2      | GF 12 + M 3 + C 3 + KD 2 = 20/35 (Götenealliansen; composition for 2026-2030 inferred)                                                   |
| 175 | Fagersta       | 13072  | Netpublicator             | api    | 2014 | member    | no          | 2      | S+V+C, 20/35                                                                                                                             |
| 176 | Mönsterås      | 13069  | WordPress                 | pdf    | 2022 | member    | no          | 3      | S+M, 26/49                                                                                                                               |
| 177 | Olofström      | 13000  | One-off                   | html   | 2022 | member    | yes         | 2      | M+SD+KD, 25/49                                                                                                                           |
| 178 | Osby           | 12947  | Sitevision: JSON endpoint | api    | 2018 | member    | no          | 2      | M+KD+SD, 20/35                                                                                                                           |
| 179 | Tidaholm       | 12805  | Sitevision: HTML links    | pdf    | 2023 | member    | no          | 2      | S+V+C+VT+MP, 22/41                                                                                                                       |
| 180 | Tanum          | 12773  | Sitevision: HTML links    | pdf    | 2022 | member    | no          | 3      | M, C, L, MP, 22/39                                                                                                                       |
| 181 | Öckerö         | 12771  | Netpublicator             | api    | 2019 | member    | yes         | 3      | KD 10 + S 9 + L 2 = 21/41 (Lila Samverkan)                                                                                               |
| 182 | Åre            | 12693  | Sitevision: HTML links    | pdf    | 2022 | member    | no          | 3      | S+M+C, 19/37                                                                                                                             |
| 183 | Vårgårda       | 12474  | Ciceron                   | api    | 2018 | member    | no          | 2      | M, C, KD, L (Alliansen), 21/41                                                                                                           |
| 184 | Bromölla       | 12470  | Evolution / DocumentWeb   | api    | 2023 | member    | yes         | 3      | M+SD, 16/31                                                                                                                              |
| 185 | Nykvarn        | 12342  | Sitevision: HTML links    | pdf    | 2020 | member    | no          | 2      | M+SD+KD, 18/31                                                                                                                           |
| 186 | Lycksele       | 12118  | Ciceron                   | api    | 2022 | member    | no          | 2      | KD+M+C+L (inferred), 17/31                                                                                                               |
| 187 | Kil            | 12061  | Sitevision: JSON endpoint | api    | 2023 | member    | no          | 2      | M+KD+2 independents (ex-V) 13/41, SD support (21/41 together)                                                                            |
| 188 | Oxelösund      | 12031  | Sitevision: HTML links    | html   | 2021 | member    | no          | 2      | S+V+MP, 16/31                                                                                                                            |
| 189 | Tingsryd       | 11966  | WordPress                 | api    | 2022 | member    | yes         | 2      | S+C+KD, 21/41                                                                                                                            |
| 190 | Åmål           | 11906  | Ciceron                   | api    | 2021 | member    | no          | 2      | M, SD, KD, L, 18/35                                                                                                                      |
| 191 | Tranemo        | 11839  | Sitevision: HTML links    | pdf    | 2023 | member    | no          | 3      | S+C+MP, 19/37                                                                                                                            |
| 192 | Vaxholm        | 11822  | Sitevision: embedded JSON | json   | 2021 | member    | no          | 3      | WP+S+C+V+MP (Samverkan för Vaxholm), 16/31                                                                                               |
| 193 | Sävsjö         | 11563  | Sitevision: HTML links    | pdf    | 2024 | member    | no          | 3      | M+S+C, 22/39                                                                                                                             |
| 194 | Forshaga       | 11520  | Lex2                      | api    | 2024 | member    | no          | 2      | S+C+V, 21/41                                                                                                                             |
| 195 | Askersund      | 11477  | MeetingPlus               | html   | 2010 | member    | no          | 3      | M, C, KD, L, LPo, MP, V, 17/33                                                                                                           |
| 196 | Åtvidaberg     | 11467  | Netpublicator             | api    | 2020 | member    | yes         | 2      | S+M, 19/35 (inferred)                                                                                                                    |
| 197 | Gnesta         | 11458  | Sitevision: HTML links    | pdf    | 2017 | member    | no          | 3      | S+MP+V, 16/31                                                                                                                            |
| 198 | Hagfors        | 11418  | Sitevision: embedded JSON | json   | 2026 | member    | no          | 2      | OR minority rule, 15/35 (SD voted with OR in the roll calls checked)                                                                     |
| 199 | Ovanåker       | 11341  | Sitevision: embedded JSON | json   | 2015 | member    | no          | 2      | SD+KD+M, 18/35                                                                                                                           |
| 200 | Tibro          | 11338  | Optimizely / Episerver    | pdf    | 2024 | member    | yes         | 3      | S+KD+C, 17/35 (minority)                                                                                                                 |
