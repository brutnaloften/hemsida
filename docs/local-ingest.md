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

- Items are split on the consecutive paragraph headings; page headers and footers are dropped.
- What differs between places is a profile (`profile.ts`): the case number's shape, the vote appendix
  format (`named`, `columns`, `grouped`) and local party names. The core has no branch per place.
- Outcome, method and reservations come from fixed phrasings. What is not understood is `other` or
  `not_stated`. A reservation is never a no vote, and the outcome is never derived from vote figures
  (a minority can win a referral).
- Vote figures come from the item's text or the appendix's result line. Where the members' answers do
  not add up to them, the vote keeps the stated totals only (`vote_sum_mismatch`). This also happens
  when the minutes contradict themselves.
- Member names are read to sum votes and to filter titles, and are in no output. A title that cannot
  be cleared of names becomes generic ("Motion", "Valärende"), and a wording of yes or no with any
  capitalised word besides a party becomes null. A person named in a decision's title with no party,
  role or "från" beside the name would pass: check new places' titles.
- The result counts `other` and `not_stated` outcomes and lists warnings by paragraph and code.

## Reachability

A run on 2027-01-01 (table on epic `hemsida-iemu`) got an answer from every host except Malmö's two
(`malmo.se`, `motenmedborgarportal.malmo.se`) and `meetingsplus.vll.se`.

`.github/workflows/local-reachability.yml` (dispatch only) runs `tools/local-reachability.ts`: robots.txt
once per configured host, from a GitHub runner, with the status in the job summary.
