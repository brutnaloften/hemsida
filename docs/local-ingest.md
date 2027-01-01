# Local ingest (regions and kommuner)

Epic `hemsida-iemu`. What is stored is described in `docs/data-model.md` ("Local data"); where each place
publishes is in `docs/design/local-data-research.md`. This document covers how the documents are fetched.

## Fetching

Every request to a council's servers goes through `tools/lib/local/fetch.ts`. Adapters never call `fetch`
themselves.

### Source configs

One file per place, `tools/local-sources/<level>-<slug>.json`, checked by
`tools/lib/local/source-config.ts`: the adapter, every host the place may be fetched from (redirect targets
included), the start URLs and any adapter ids. Each host has a `schedule`, the reason for it and the date its
robots.txt was read (`null` when it never answered).

| Schedule    | Scheduled (cron) run | Run a person started, naming the place |
| ----------- | -------------------- | -------------------------------------- |
| `allowed`   | fetched              | fetched                                |
| `ask-first` | place skipped        | fetched                                |
| `never`     | refused              | refused                                |

Some domains are refused in code whatever a config says: `skane.se`, `360online.com` (OpenGov and its tenant
hosts), `vansterpartiet.se`, `svt.se`, each with their subdomains, and `drive.google.com/uc`.

The ten places without robots.txt and with an undocumented API are `allowed` by the owner's decision in
`hemsida-iemu.28` (2027-01-01). If one of them objects, set its hosts to `never` and write the reason.

### Rules of a run

- robots.txt is read for every host of a place before anything else, once per run. The groups naming
  `brutna-loften-tools` apply, else `*`. `Crawl-delay` is honoured up to 120 s; a longer one stops the place.
  404 or 410 means no rules; a server error or no answer stops the place.
- A redirect, of robots.txt or of a page, is followed only to a URL the place may request in this mode:
  never list, config and schedule. Otherwise it is not requested and the place stops. A host that redirects
  there must be listed too (`docs.netpublicator.com/robots.txt` redirects to `www.netpublicator.com`).
- At most one request per second per host, shared by all places on it. One User-Agent, no cookies.
- The place stops on a disallowed path, on 401, 403, 407, 429 or 451, on 503 with `Retry-After`, on a
  CAPTCHA or challenge page and on a redirect to a login. A 429 or a challenge also closes the host for the
  rest of the run. Nothing is retried, and no other agent string, proxy or route is tried. Other places go
  on. The stop is in the place's report; a person decides what to do with it.
- A 404, another server error or a timeout fails that one document (`FetchFailed`).
- Responses are cached in `tools/out/local-cache` (gitignored). A document fetched with `immutable` is not
  requested again; other URLs are revalidated with `ETag` / `Last-Modified`, and `changed` says whether the
  bytes differ. A run with an empty cache works: recognising documents already in the committed files is the
  ingest's job.
- The content kind (`pdf`, `zip`, `html`, `json`) is read from the bytes, not the file name.

### Use from an adapter

```ts
const session = createFetchSession({ mode: "scheduled", cacheDir });
const { selected, skipped } = selectPlaces(loadSourceConfigs(dir), { mode: "scheduled" });
for (const config of selected) {
  const place = session.place(config); // one session for the whole run, so hosts are paced together
  const page = await place.get(config.start[0]!); // throws PlaceStopped, FetchFailed or PolicyError
}
```

## Reading minutes

`tools/lib/local/protocol/` turns the text of a minutes PDF into the items of `data-model.md`, by code
only. `parseMinutesPdf(path, minutesProfile('region/halland'))` runs `tools/extract-pdf-pages.py`
(python3 with `tools/requirements-pdf.txt`), a second time with `--layout` where a vote table's column
says how a member voted.

- Items are split on the consecutive paragraph headings; page headers and footers are dropped. The
  last item ends where an appendix or a repeated number begins, so what is appended after it is not
  read as that item's (`appendix_not_read` when it mentions a reservation).
- What differs between places is a profile (`profile.ts`): the case number's shape, the vote appendix
  format (`named`, `columns`, `grouped`), local party names and `titleWords`. The core has no branch
  per place.
- Outcomes, acclamation, vote figures, the wording of yes and no, and reservations are read only
  from the sentences listed in `shapes.ts`, each matched against a whole sentence as these places
  write it. A paraphrase or an added clause is not understood: the outcome is `other`, the method
  `not_stated`, the meaning null or the reservations empty. An unknown sentence in a decision, in
  vote figures or under a reservation heading gives a warning; a reservation written elsewhere may
  not (see the limits below). To cover another sentence, add its exact shape there with a test, and
  never a pattern that matches part of one.
- The subject of a motion must be the one in the item's title, an approval of "att ..." is not read,
  and adopting a proposal says nothing under a title that mentions a motion. A reservation by a
  member whose party cannot be told gives no parties for the item.
- The outcome needs every sentence of the decision to be known and to agree. It is never derived
  from vote figures (a minority can win a referral), and a reservation is never a no vote.
- Vote figures are read from the item's decision and voting sections and the appendix's result line.
  Where the members' answers do not add up to them, or a mark in a table cannot be tied to one
  member, the vote keeps totals only. This also happens when the minutes contradict themselves.
- Member names are read to sum votes and to filter titles, and are in no output. A title keeps a
  capitalised word only if it is a party or a listed word (`names.ts`, `titleWords`); no ending or
  pattern clears a word. At the first other one, a decision's title is cut and marked "…", and other
  kinds become generic ("Motion", "Valärende"). A wording of yes or no with any capital outside a
  party's name becomes null. Add a place's own words to `titleWords` when its titles are cut
  (`title_shortened`), never a word that could be a person's name.
- The result counts `other` and `not_stated` outcomes and lists warnings by paragraph and code.

Limits to check in the pilot, where every vote and one full meeting per place is read by hand:

- A reservation sentence under "Beslutsgång", "Omröstning", "Yrkanden" or "Anteckning", or a
  "Reservationslista" with no "Reservationer" section, gives no parties and no warning. Region
  Västmanland prints a "Reservationslista", so compare it with the result.
- A listed figures sentence under "Beslutsgång" right after one about kommunstyrelsen is read as the
  council's vote.
- The same figures twice under one heading give two votes, and a corrected result gives both.
- A medborgarförslag where the council "godkänner kommunstyrelsens svar" gives `approved`.
- "antar planen med undantag av kapitel 3" gives `approved`.
- Titles and meanings keep a name written in lower case, and titles keep a personal identity number.
  Check all titles by eye.
- A vote list printed twice gives two votes without a warning.
- In a column table, a member with an X and no party mark, followed by a member without an X, gives
  that X to the second member's party.
- In a named list, a member with an unknown answer (such as "Jäv"), followed by a member without a
  party mark, takes that member's answer.
- A "Reservationer" heading after the last item without a paragraph number is read as that item's.

## Reachability

A run on 2027-01-01 (table on epic `hemsida-iemu`) got an answer from every host except Malmö's two
(`malmo.se`, `motenmedborgarportal.malmo.se`) and `meetingsplus.vll.se`.

`.github/workflows/local-reachability.yml` (dispatch only) runs `tools/local-reachability.ts`: robots.txt
once per configured host, from a GitHub runner, with the status in the job summary.
