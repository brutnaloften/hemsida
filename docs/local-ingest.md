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
  rest of the run. Nothing is retried, and no other agent string, proxy or route is tried because of a
  stop (the fixed route in "Proxy for Malmö" is no exception: the same checks and stops apply through it).
  Other places go on. The stop is in the place's report; a person decides what to do with it.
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

## Proxy for Malmö

Malmö's two hosts give GitHub runners a connect timeout. For those hosts
only (`PROXIED_HOSTS` in `fetch.ts`), a run with both `LOCAL_PROXY_URL` and `LOCAL_PROXY_KEY` set requests
`<LOCAL_PROXY_URL>/<host>/<path and query>` with the header `X-Proxy-Key`, through a forwarding host
the project runs. With either unset, requests go directly.

Only the address on the wire changes. The never list, the place config, the schedule, robots.txt (the real
host's, fetched through the proxy), the pacing, the stops and the User-Agent apply to the real URL, a redirect
is resolved against the real URL and checked like any other, and the cache holds real URLs. Reports and errors
do too, with one exception: after a redirect that came through the forwarding host, they name only the URL
that was asked for, never one taken from a redirect. Only
`https` URLs on the default port are proxied, and the key is sent nowhere else. `LOCAL_PROXY_URL` must be
`https` (`http` is accepted for loopback, for tests).

### nginx

The block below goes in the `http` context (for example a file in `sites-available`). It accepts GET and HEAD
with the right key for the two fixed hosts and nothing else; no part of a request can name another upstream.
Replace the server name, the certificate paths and the resolver. It has been checked with stand-in upstreams,
not with the real hosts or certificates: run `nginx -t` before reloading.

```nginx
# 1 for the right key. The secret is in a file outside this repository.
map $http_x_proxy_key $bl_key_ok {
    default 0;
    include /etc/nginx/brutnaloften-proxy-key.map;
}

# The upstream and the path come from the request line exactly as sent ($request_uri),
# so nginx neither decodes nor rewrites the path.
map $request_uri $bl_host {
    default "";
    "~^/malmo\.se/"                      malmo.se;
    "~^/motenmedborgarportal\.malmo\.se/" motenmedborgarportal.malmo.se;
}
map $request_uri $bl_path {
    default "";
    "~^/(?:malmo\.se|motenmedborgarportal\.malmo\.se)(?<bl_rest>/.*)$" $bl_rest;
}

server {
    listen 443 ssl;
    server_name proxy.example.se;
    ssl_certificate     /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;

    access_log /var/log/nginx/brutnaloften-proxy.log;

    # Needed because proxy_pass has variables. Use the resolver this server already uses
    # (127.0.0.11 in a Docker network, 127.0.0.53 with systemd-resolved).
    resolver 127.0.0.53 valid=300s ipv6=off;

    location / {
        if ($bl_key_ok = 0) {
            add_header X-Proxy-Rejected 1 always;
            return 403;
        }
        if ($request_method !~ ^(GET|HEAD)$) {
            add_header X-Proxy-Rejected 1 always;
            return 405;
        }
        if ($bl_host = "") {
            add_header X-Proxy-Rejected 1 always;
            return 404;
        }

        proxy_pass https://$bl_host$bl_path;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $bl_host;
        proxy_set_header X-Proxy-Key "";
        proxy_set_header Cookie "";
        proxy_set_header Authorization "";
        proxy_pass_request_body off;
        proxy_set_header Content-Length "";

        proxy_ssl_server_name on;
        proxy_ssl_name $bl_host;
        proxy_ssl_verify on;
        proxy_ssl_verify_depth 3;
        proxy_ssl_trusted_certificate /etc/ssl/certs/ca-certificates.crt;

        # Redirects reach the client unchanged; it resolves and checks them itself.
        proxy_redirect off;
        proxy_hide_header X-Proxy-Rejected;
        proxy_cache off;
    }
}
```

### Setup

1. Make a key of 32 hex characters (`openssl rand -hex 16`; a longer one needs a larger
   `map_hash_bucket_size`) and write it to `/etc/nginx/brutnaloften-proxy-key.map`, readable by root only, as
   one line: `"<key>" 1;`
2. Add the subdomain and its certificate, add the block, run `nginx -t`, reload.
3. Add the repository secrets `LOCAL_PROXY_URL` (`https://<subdomain>`) and `LOCAL_PROXY_KEY`.
4. Run the reachability workflow (below): both Malmö hosts should answer 200.

To shut it down, delete the two secrets (requests go directly again), then remove the server block, the key
file and the subdomain. A workflow that fetches must pass both secrets to its fetching step, as
`local-reachability.yml` does.

## Reading minutes

`tools/lib/local/protocol/` turns the text of a minutes PDF into the items of `data-model.md`, by code
only. `parseMinutesPdf(path, minutesProfile('region/halland'))` runs `tools/extract-pdf-pages.py`
(python3 with `tools/requirements-pdf.txt`), a second time with `--layout` where a vote table's column
says how a member voted.

- Items are split on the consecutive paragraph headings; page headers and footers are dropped. The
  last item ends where an appendix or a repeated number begins, so what is appended after it is not
  read as that item's (`appendix_not_read` when it mentions a reservation).
- What differs between places is a profile (`profile.ts`): the case number's shape, the vote appendix
  format (`named`, `columns`, `grouped`), local party names, `titleWords`, the place's own headings
  (`headings`, renamed before page headers are dropped) and whether a title runs to the case number
  line under it (`titleRunsToCaseNumber`). The core has no branch per place.
- Outcomes, acclamation, vote figures, the wording of yes and no, and reservations are read only
  from the sentences listed in `shapes.ts`, each matched against a whole sentence as these places
  write it. A paraphrase or an added clause is not understood: the outcome is `not_stated`, the
  method `not_stated`, the meaning null or the reservations empty. An unknown sentence in a
  decision, in vote figures or under a reservation heading gives a warning; a reservation written
  elsewhere may not (see the limits below). To cover another sentence, add its exact shape there
  with a test, and never a pattern that matches part of one.
- `other` is an outcome that was read and is none of the rest: the council noted something, or
  decided more than one thing. `not_stated` is everything that was not read.
- The subject of a motion must be the one in the item's title, or the sentence must name the same
  movers and word for word the same subject as the title of the item's only motion ("om att
  stärka …" for "om stärk …"). An approval
  of "att ..." is not read, and adopting a proposal says nothing under a title that mentions a
  motion. A reservation by a member whose party cannot be told gives no parties for the item.
- A decision with a sentence no outcome shape knows is still `approved` when it is an ordinary
  decision that follows what the board proposed, read from known sentences only: every sentence of
  the decision is a known yes (`APPROVALS`, `AFFIRMATIVE`) or neutral, and every sentence of the
  handling is known (`FOR_THE_PROPOSAL`, `HANDLING`), with a finding for the board's or the
  presidium's proposal or, where nothing is found, the decision word for word the one "Förslag till
  beslut". Never where the item mentions a vote, or the title or decision a motion or a proposal
  from the public. One unknown sentence gives `not_stated`. So does a doubtful one: a word of
  `QUALIFIER` anywhere in the sentence, an "att ... ska ..." that does not go on in a listed way
  ("ska vara avslagen"), or a matter to be looked into further ("utreda frågan vidare"). Another
  assignment to look into something (`LOOKS_INTO`) is not a yes by itself.
  The lists hold the wordings of the pilot's minutes, so expect more `not_stated` for a new place
  until its wordings are added.
- The outcome is never derived from vote figures (a minority can win a referral), and a
  reservation is never a no vote.
- Vote figures are read from the item's decision and voting sections and the appendix's result line.
  Where the members' answers do not add up to them, or a mark in a table cannot be tied to one
  member, the vote keeps totals only. This also happens when the minutes contradict themselves.
- Member names are read to sum votes and to filter titles, and are in no output. A title keeps a
  capitalised word only if it is a party or a listed word (`names.ts`, `titleWords`); no ending or
  pattern clears a word. At the first other one, a decision's title is cut and marked "…", and other
  kinds become generic ("Motion", "Valärende"). A wording of yes or no with any capital outside a
  party's name becomes null. Add a place's own words to `titleWords` (which also clears URLs) or, for
  districts, projects and organisations, to `titleNames` (titles only) when its titles are cut
  (`title_shortened`), never a word that could be a person's name.
- The result counts `other` and `not_stated` outcomes and lists warnings by paragraph and code.

Limits, to look for in a hand check:

- A reservation sentence under "Beslutsgång", "Omröstning", "Yrkanden" or "Anteckning", or a
  "Reservationslista" with no "Reservationer" section, gives no parties and no warning. Region
  Västmanland prints a "Reservationslista", so compare it with the result.
- A listed figures sentence under "Beslutsgång" right after one about kommunstyrelsen is read as the
  council's vote.
- The same figures twice under one heading give two votes, and a corrected result gives both.
- A proposal from the public is recognised by the names in `PUBLIC_PROPOSAL` (`classify.ts`). Under
  a title that calls it something else, "godkänner svaret" gives `approved`. Check the local name for
  each new place.
- A referral whose reason goes on to a second decision is `not_stated` only when the verb is in
  `ALSO_DECIDES` (`shapes.ts`); with another verb it is `referred`.
- An assignment to look into something is recognised by the words in `LOOKS_INTO`. One worded
  otherwise, adopted as the board proposed, gives `approved`.
- "antar planen med undantag av kapitel 3" gives `approved`.
- Titles and meanings keep a name written in lower case, and titles keep a personal identity number.
  Check all titles by eye.
- A vote list printed twice gives two votes without a warning.
- In a column table, a member with an X and no party mark, followed by a member without an X, gives
  that X to the second member's party.
- In a named list, a member with an unknown answer (such as "Jäv"), followed by a member without a
  party mark, takes that member's answer.
- A "Reservationer" heading after the last item without a paragraph number is read as that item's.
- A referral that takes only part of a motion ("överlämnar motion … för beredning") gives
  `referred`. A title naming two motions with different subjects, where the decision words only one,
  can still be read (`rejected`).
- What follows "reserverar sig mot beslutet enligt följande" is the party's own text and is passed
  over: a later sentence with "reserverar sig" gives `reservation_unclear`, and a reservation worded
  otherwise is lost without a warning.
- A secret ballot at an election is not a vote: the method is `not_stated`.
- A page number rule drops a line that holds only a number. A year after a month or a dash is kept;
  any other number that wraps onto its own line can be lost from a title or a sentence.
- The object of a known yes is free text: a second decision joined to it with "och" is not seen,
  unless it holds a word an approval may not (`QUALIFIER`).
- An election's outcome is often `not_stated`; elections are not counted as decisions. Appointments and
  replacements are elections too: by the title ("Ny ersättare …", "Slutgiltig rösträkning och
  mandatfördelning"), or where the decision begins "Fullmäktige förrättar valen". Another wording stays a
  `decision`. Decisions on the pay (arvode) of named members are decisions.
- Where the figures in the text are an unknown sentence ("Med 26 ja-röster och 29 nej-röster finner
  …"), the appendix totals are stored unchecked against it. Region Jämtland Härjedalen 2026-12-08 § 167
  says 26 yes and 29 no in the text and 29 and 26 in its appendix, and 29 and 26 are read, with
  `vote_figures_not_read`.

## Ingest

```bash
node --experimental-strip-types tools/ingest-local.ts --place kommun/malmo [--place ...] | --all
```

`--term` (default: the term of today), `--scheduled`, `--offline` (cache only), `--recheck`, `--allow-removal`, `--dry-run` (no data
file is written; documents are still fetched), `--root`, `--report <file.json>`, `--python` (python3 with
`tools/requirements-pdf.txt`). `--all` takes the places a cron run would: hand-checked (`handChecked` in the
source config) with hosts that are all `allowed`; any other must be named. `--scheduled` takes only those. A place with an `access` mark, or without an adapter, is
skipped.

For each place (`tools/lib/local/ingest.ts`): the meeting list, then every meeting of the term held by today,
its minutes, and one file per meeting that has minutes.

- A stored meeting older than 60 days is not asked for again (one stored without items is). A newer one is:
  its documents are downloaded again and the file changes only when a document did (a corrected one gets a new
  `sha256`, and an `id` if it was renamed). `--recheck` asks for all of them and reads the PDFs again, which is
  also how a parser change reaches stored files. `--offline` reads every cached one again.
- Nothing depends on the cache, so a run in Actions with an empty one is the same run.
- A file is never deleted. Minutes that disappear from the page give the warning `documents_gone`.
- Stored items are not lost to a worse reading. A reading with no items never replaces them (a `parse`
  failure). The file is kept when a stored paragraph is missing from the new reading (`paragraph_lost_kept`),
  or is read with less (`paragraph_weaker_kept`): an outcome that becomes `other` or `not_stated`, a method
  that becomes `not_stated`, or fewer votes, party figures, totals, wordings of yes and no or reserving
  parties. A changed reading that is as full (`approved` to `rejected`) is written. If the less full reading
  is right, check the minutes and run again with `--allow-removal` (and `--recheck` for a meeting older than
  60 days); this includes a parser fix that withdraws something it had read wrongly. A stored document that
  is no longer listed gives `document_replaced`.
- Minutes split over several PDFs give one item per paragraph, the most fully read one
  (`split_items_differ` when the parts disagree). A part of a correction (the profile's
  `correctionHeading`) with no outcome, method or votes only adds its reserving parties to that item and
  never replaces it. Parties are otherwise not combined, so one that a revised document removed is gone.
- A document that is not a PDF, or cannot be fetched, leaves the meeting's file as it was.
- A second meeting on a day is `<date>-2`. A stored meeting keeps its name, also when its page is renamed.
- URLs are stored as the pages link them, never as a redirect ended up.

Known limits:

- With two PDFs listed for a meeting, the merge takes per paragraph the one read fullest by count,
  which may lack something the other has (`merge.ts`). A later run then keeps the stored file and
  warns `paragraph_weaker_kept` for the whole meeting: compare the PDFs, then use `--allow-removal`.
  None of the pilot's meetings lists two.
- A new reading may drop `diarienummer`, or move members from a party to "without a party", without
  a warning.
- A page renamed and its PDF changed between two runs gives a second file, `<date>-2`, beside the old one,
  without a warning.
- A page renamed while its PDF links stay the same keeps the old `url` in its file, and is asked for on every
  run, also after 60 days.
- A meeting moved to another date on the same page keeps its old date and file name, without a warning.
- `--allow-removal` applies to every meeting of the run: use it with one `--place` (and read the warnings).
- Two withheld PDFs with identical bytes get the same `id`.

### Names in links

Slugs and file names are written by people and can name one. A URL is stored or logged only when every word of
its path is listed in `tools/lib/local/slugs.ts` or is one of the place's `titleWords`, and its host is in the
config. Otherwise:

- a document is stored with the meeting page's URL and the id `dokument-<start of its sha256>`
  (`name_withheld`);
- a meeting whose own page is such a link is not fetched or written (`meeting_withheld`, with the date);
- the log and report name the meeting page or the meeting list instead.

Add a word to the list when a harmless link is withheld, never one that could be a person's name.

The report and the log hold URLs, counts, run times and warning codes, no text from a document. The exit code
is 1 when a PDF could not be read or a meeting did not pass the schema; a stopped place or a failed request is
reported only.

## Weekly run in CI

`.github/workflows/local-ingest.yml` runs the ingest on GitHub, with the model pass below on the API.

| Trigger                   | Command                                       |
| ------------------------- | --------------------------------------------- |
| Cron, Wednesdays          | `ingest-local --all --scheduled`              |
| Dispatch with `places`    | `--place` for each, `ask-first` ones included |
| Dispatch without `places` | `--all`                                       |

The cron run, and a dispatch without places, take only places with `handChecked` in their source config: the
date their data passed the hand check and the bar in "Adding a place". A dispatch may name any other place.

```bash
gh workflow run local-ingest.yml -f places="kommun/stockholm kommun/malmo region/vastmanland"
```

Minutes appear one to three weeks after a meeting. Every run asks again for each meeting held without stored
minutes, so a meeting is polled until its protocol is there.

- All places run in one process and one fetch session, so places sharing a host are paced together. One place
  stopping or failing does not stop the others.
- The job summary has one line per place: new and updated meetings, nothing new, skipped, stopped or failed,
  with its requests and run time.
- A place where a meeting names a party its record does not have is left out: nothing of it is written, it is a
  warning annotation, and the other places go on. Add the party to the record or the profile, then run again.
- A stopped place is a warning annotation on the run. A stop lasts one run only: if the site objects, set its
  hosts to `ask-first` or `never` in `tools/local-sources/` before the next cron run.
- Changes are gated (`build`, `fmt:check`, `test`) and go into one PR labelled `local-ingest`, which holds only
  `src/data/<term>/local/` and `src/data/freshness.json`. Nothing merges it. While it is open, later runs fetch
  nothing and warn. The PR is opened with the workflow's own token, so CI does not run on it again.
- A document that could not be read, or a meeting that did not pass the schema, fails the job after the PR is
  opened.
- The fetch step gets the `LOCAL_PROXY_URL` and `LOCAL_PROXY_KEY` secrets ("Proxy for Malmö") and
  `ANTHROPIC_API_KEY` from the `pipeline` environment; no other step does.

## Checks

`tools/check-invariants.ts` (report only, in the CI job summary and `invariants.yml`) checks the committed
local data:

| Rule                       | Finding                                                                                         |
| -------------------------- | ----------------------------------------------------------------------------------------------- |
| `local-votes-over-seats`   | A party has more votes (absent included) than seats.                                            |
| `local-votes-over-council` | A vote's totals are above the council size.                                                     |
| `local-meeting-unread`     | Minutes gave no items, or more than half of at least 3 decisions and motion answers are unread. |
| `local-protocol-late`      | A stored meeting is older than 45 days and has no document.                                     |
| `local-place-quiet`        | A place's newest meeting is more than 90 days old, June to August not counted.                  |
| `local-motion-still-open`  | A motion is `open` in the list and a motion answer with its diarienummer settled it.            |

The ingest writes a meeting only when it has minutes, so `local-protocol-late` does not see a meeting that
never got a file.

## Adding a place

1. **Place record.** The place needs seats and parties, local ones included, in
   `src/data/places/<level>-<slug>.json` (`docs/data-model.md`, "Building the records").
2. **Config.** Add or check `tools/local-sources/<level>-<slug>.json`: hosts with schedule, reason and
   `robotsRead`, and the start URL. A system without an adapter needs one first
   (`tools/lib/local/adapters/`).
3. **Dry run.** `ingest-local.ts --place <level>/<slug> --dry-run --report r.json`. The report lists
   warnings by paragraph and code.
4. **Profile.** Add the place to `profile.ts`: the case number's shape, the vote appendix format
   (`voteLists`; search the text for "Voter", "Omröstning" and "ja-röster" before leaving it empty),
   local party names as the minutes write them (to the record's codes) and `titleWords` (never a
   word that could be a person's name). Add sentence shapes to `shapes.ts` for the commonest
   unread decisions, each with a test using invented names. Run again with `--offline`.
5. **Hand check** against the PDFs: every item of one full meeting, and every recorded vote and
   every reservation of all meetings. Read every title and wording of yes and no for names.
6. **Bar** for committing the data: all paragraphs accounted for; votes exact; no wrong party on any
   reservation and at least 95 % of reserving parties found; `not_stated` at most 10 % of items of
   kind `decision` and `motion_answer`. If reasonable profile work does not get there, stop and file
   a decision bead with the numbers.
7. **Weekly run.** When the data passes, set `handChecked` (today's date) in the config.

## Pilot (hemsida-iemu.8, 2027-01-01)

Stockholm, Malmö and Region Västmanland: every meeting from 2026-10-15 with minutes, 12 meetings and
285 items. The shapes were written from these same minutes, so later minutes will read somewhat
worse; run the hand check again on the first new meetings. The `not_stated` share is just inside the
bar of 10 % (14 of 147 at most), and it includes the budgets of Stockholm and Region Västmanland.

| Check                                                   | Result                 |
| ------------------------------------------------------- | ---------------------- |
| Paragraphs                                              | all accounted for      |
| Recorded votes (yes, no, abstain, absent and per party) | 8 of 8 exact           |
| Reserving parties in 56 items                           | 139 of 139, none wrong |
| `not_stated` among 147 decisions and motion answers     | 14 (10 %)              |
| Titles cut with "…" or generic among those              | 32 and 14              |

After `hemsida-iemu.35` 1 of those titles is cut (a law named after a person) and none is generic. The
words and names that made the difference were listed from these same minutes, so later minutes will
have more cut titles.

No model is used: API cost 0 USD. Per place, with one run a week (4.3 a month):

| Place       | Requests a run / month | MB downloaded a run / month | Committed, KB a month |
| ----------- | ---------------------- | --------------------------- | --------------------- |
| Stockholm   | 10 / 43                | 15.2 / 66                   | about 14              |
| Malmö       | 7 / 30                 | 5.2 / 23                    | about 10              |
| Västmanland | 7 / 30                 | 7.0 / 30                    | about 11              |
| Average     | 8 / 35                 | 9.1 / 40                    | about 12              |
| 26 places   | 208 / 900              | 240 / 1,030                 | about 300             |

A run takes 52 s for the three places when nothing has changed (78 s with an empty cache, 32
requests and 35 MB), so about 1.3 CI minutes a month per place, about 35 for 26, plus the job's own
setup once a run. A meeting file is 2 to 14 KB, 7 KB on average: 1,040 meetings in a term are about
7 MB of data. The pages that show them do not exist yet, so the 200 MB budget for local pages is not
measured.

## The model pass

Code reads the minutes first. With `--judge`, Claude Haiku 5.5 then reads the outcome of each `decision`
and `motion_answer` the code left `not_stated` (`tools/lib/local/model-pass.ts`). It never overrides a code
reading, and gives no method, votes or reservations.

```bash
node --experimental-strip-types tools/ingest-local.ts --place region/halland --recheck --judge claude
```

- `--judge claude` runs on the local subscription login (backfill); `api --ci-api-billing` bills the API and
  runs in CI only. Without `--judge` nothing is called; `--dry-run` calls nothing either.
- `--max-cost` (USD, default 0.35) caps a run. A call is made only while its worst case still fits. CI uses
  0.35, so that five runs in a month stay under 2 USD.
- Names are replaced by "X" before the call (`protocol/mask.ts`): a word with a capital is kept only if it is
  a party's, a listed word, or one the document also writes in lower case and never beside a party. E-mail
  addresses, personal identity numbers and phone numbers are masked too.
- The answer is an outcome and one quoted sentence. It is used only when the sentence is in the item word for
  word, is neither a proposal nor another body's, and says the outcome (`refusal()`). With a "Beslut" heading
  the sentence stands under it, or is about what the council or its chair decided and what stands under the
  heading says the same.
- The checks refuse on doubt, reading what the item says was decided (under "Beslut", else every sentence on
  the council or its chair) and the quote: any negation, part ("delvis", "att-sats"), counter-proposal or
  amendment; for all but `other`, noting, or words of another outcome. `rejected` must name the motion or
  request, a granted motion must too, and "as proposed" is not used where the item has avslag or
  återremiss. An adopted answer to a motion is not `approved`. Anything else leaves `not_stated`.
- A filled item has `outcomeSource: "model"` and the site puts the small "AI" tag beside its result.
- Answers are cached by their whole request in `tools/out/local-model-cache` (kept between CI runs);
  `--judge fake` neither reads nor writes it. A run
  without `--judge` keeps what a model read, as long as the meeting's files are the same.
- A meeting that is not read again (unchanged files, or older than 60 days) is not asked about: a failed or
  capped call stays unread until a run with `--recheck`.

Reservations are left to code: the code finds nearly all of them on a profiled place, and a wrong party
there costs more than a missing one.

### Backfill and older minutes (hemsida-iemu.59, 2027-01-02)

The stored meetings of 2026-2030 were backfilled on the local login: 8 of 30 `not_stated` decisions and
motion answers are read. An earlier version of the checks used 14 answers, all right when compared with the
item; the other 6 are now refused on a negation or an amendment in the decision. The older minutes that keep
four places out of the weekly run were read again with the same code:

| Older minutes (2022-2026)    | Items | `not_stated` by code | after the pass |
| ---------------------------- | ----- | -------------------- | -------------- |
| Halland, 3 meetings          | 48    | 38 (79 %)            | 15 (31 %)      |
| Örebro län, 3 meetings       | 38    | 29 (76 %)            | 19 (50 %)      |
| Region Kalmar, 6 meetings    | 111   | 74 (67 %)            | 14 (13 %)      |
| Region Jönköping, 6 meetings | 99    | 53 (54 %)            | 32 (32 %)      |

The checks cost fills on purpose: many refused answers were right. Newly filed motions that the code takes
for motion answers (Jönköping) are read as `other` ("noted"), which is what the minutes say.

No place is `handChecked` by this: all four stay above 10 %, and Region Kalmar also loses most older votes,
which the pass does not read (`hemsida-1o2u`).

### Measurement before the pass (hemsida-iemu.36, 2027-01-01)

**Method.** Every `decision` and `motion_answer` item of the 12 pilot meetings, and of 3 meetings the
parser had not been fitted to, one call each with the item's text and no code reading. Claude Haiku 5.5
read all 174, Claude Sonnet 5.5 the 35 that code left `not_stated`, both on the local login. Names were
replaced by "X" first (every capitalised word not known to be harmless). The correct outcome of the 35
was set from the same text before the model's answers were seen, by the model that ran the measurement,
not by a person.

**New places.** The unseen meetings are Gävleborg (2026-12-08), Örebro län (2026-12-10) and Jämtland
Härjedalen (2026-12-08). Code left 21 of their 27 decisions and motion answers `not_stated` (78 %,
pilot 14 of 147, 10 %), read none of 19 reserving national parties and missed two votes. A fourth,
Gotland (2026-12-09), gave no items at all, which a model pass over items cannot repair. None of these
places has a profile yet, and the sample is small.

| Of the 35 unread outcomes         | Haiku 5.5 | Sonnet 5.5 |
| --------------------------------- | --------- | ---------- |
| Right                             | 31        | 32         |
| Left `not_stated`, rightly        | 4         | 3          |
| Wrong                             | 0         | 0          |
| Missed (`not_stated`, but stated) | 0         | 0          |
| Quotes given that are verbatim    | 31 of 31  | 31 of 31   |

This is an easy sample: 23 of the 35 are plain approvals (26 where `approved` is one of two accepted
answers), one a rejection and one a referral. Zero errors here does not show a zero error rate.

**Against the code reading** (Haiku; Sonnet did not read these items):

- Outcome, 139 items code had read: 130 agree. The 9 others are model errors: 8 withdrawn motions
  given as `other` and one write-off of old motions given as `approved`.
- Reservations: pilot 128 of the 132 parties code read, none added (one item's four parties missed).
  Unseen: all 19 national parties, where code read none; local parties were masked with the names
  (they were in no profile), so they are not measured.
- Votes: the one pilot vote in these kinds matches (elections are left out, so the pilot's other
  votes are not in the sample). Unseen: two budget votes code missed are right; one Jämtland vote
  matches, and on § 167 the model read the text's 26 and 29 against the appendix's 29 and 26.
- Method: the model said `no_vote` on 54 items code left `not_stated`, and for 8 of them the text has
  no finding at all. Do not take the method from a model without a check in code.

**Price** (the Agent SDK's estimate from its token counts, which includes the SDK's own overhead;
0.49 USD for the whole run, on the login, nothing billed): 0.0007 USD an item with Haiku, 0.010 with
Sonnet. Assuming 2 meetings a month, 7 unread items a meeting at a new place and 12 decisions and
motion answers a meeting in all:

| USD a month          | Haiku, one place | Haiku, 26 places | Sonnet, one place | Sonnet, 26 places |
| -------------------- | ---------------- | ---------------- | ----------------- | ----------------- |
| Unread outcomes only | 0.01             | 0.26             | 0.15              | 3.80              |
| All of both kinds    | 0.02             | 0.44             | 0.25              | 6.50              |

The pass (above) strips names, takes an answer only with a verbatim quote, and takes no method, figure or
party from the model.

## MeetingPlus

`tools/lib/local/adapters/meetingplus.ts`. `/committees/<council>` lists upcoming and earlier meetings on one
page; the date is read from the link's text, since slugs are irregular. The minutes are the links to
`/protocol/` among the buttons of the meeting page's protocol tab. What follows the buttons are attachments,
other bodies' minutes among them. A transcript of the debate ("med debatt") or an appendix on its own is never
taken as the minutes: a meeting that lists only these has none yet.

Traps: `/api/v2.0/meetings/<id>/download/Protocol` packs the minutes with every attachment (a ZIP at Halland,
up to about 200 MB at Västmanland) and is never used; some links are relative `/welcome-sv/` ones; Stockholm
redirects a date without a meeting to `/404`, so meeting URLs are only taken from the list.

### Region Halland and Region Örebro län (hemsida-iemu.16, 2027-01-02)

Every meeting from 2026-10-15 with minutes: 3 and 2 meetings, 64 and 40 items. Neither place's host
challenged a request, and no minutes came as a ZIP. The shapes were written from these same minutes. Hand
check by the model that wrote the profiles, not a person; the counts of Halland's vote table were also made
by a separate script over the layout text.

| Check                                            | Halland                           | Örebro län           |
| ------------------------------------------------ | --------------------------------- | -------------------- |
| Paragraphs                                       | all accounted for                 | all accounted for    |
| Recorded votes                                   | 2: one per party, one totals only | none recorded        |
| Reserving parties                                | 6 of 6, none wrong                | 35 of 35, none wrong |
| `not_stated` among decisions and motion answers  | 0 of 16                           | 1 of 10 (10 %)       |
| Decision titles cut with "…"                     | 0                                 | 0                    |
| Generic titles ("Ärende", "Motion" and the like) | 4 of 64                           | 7 of 40              |

Halland's § 137 (2026-11-18) keeps totals only because the minutes contradict themselves: 45-26 in the text,
46-25 in the appendix. Örebro län's one unread decision prints the board's proposal where the decision
should be.

No generic title here replaces a printed title that was free of names. Halland: three are "Anmälan av
motioner" as printed, and one election item prints a name. Örebro län: one is the printed "Valärenden", and
six motions filed or interpellations and questions answered print names, so their subjects are lost too.

**Neither place is `handChecked`.** On three older minutes each, from the previous council and not used for
the shapes, decisions and motion answers are mostly unread, so the weekly run does not take the places
(hemsida-iemu.58). All paragraphs of the six are read.

| Older minutes                                 | `not_stated`                                            |
| --------------------------------------------- | ------------------------------------------------------- |
| Halland 2025-04-23, 2025-12-03, 2026-06-17    | 38 of 48 (79 %): 21 of 21, 12 of 12, 5 of 15            |
| Örebro län 2025-12-12, 2026-04-08, 2026-06-15 | 33 of 38 (87 %); 29 of 38 after two of the shapes above |

Örebro län prints vote totals only, never per party, and no vote of its older minutes is read
(`vote_figures_not_read`).

| Place      | Requests a run | MB downloaded a run, empty cache | Committed, KB a month |
| ---------- | -------------- | -------------------------------- | --------------------- |
| Halland    | 9              | 7.9                              | about 9               |
| Örebro län | 6              | 14.2                             | about 6               |

No model is used.

### Region Gotland (hemsida-iemu.57, 2027-01-02)

Every meeting from 2026-10-15 with minutes: 3 meetings, 82 items, and one correction printed on its own.
Headings are "RF § 219 …" with decisions under "Regionfullmäktiges beslut". The profile and the shapes were
written from these same minutes. A correction ("Rättelse") adds reservations, so the merge of a meeting's
documents adds its parties to the decision of the minutes. Each vote's appendix lists the members who took part
(`appended`). Code left 5 of 41 decisions and motion answers unread and the model pass read 1 of them. Hand
check by the model that wrote the profile, not a person; the votes were also counted by a separate script.

| Check                                           | Result                                 |
| ----------------------------------------------- | -------------------------------------- |
| Paragraphs                                      | all accounted for (179-260)            |
| Recorded votes (yes, no, abstain and per party) | 5 of 5 exact                           |
| Reserving parties                               | 13 of 13, none wrong                   |
| `not_stated` among decisions and motion answers | 4 of 41 (9.8 %)                        |
| Generic titles                                  | none but where the minutes name nobody |

Titles keep only listed words, so later meetings will have more cut or generic titles until words are added.

**Not `handChecked`.** Three older minutes from the previous council (2025-04-28, 2025-12-10, 2026-06-15),
not used for the shapes, have all paragraphs read but 37 of 62 decisions and motion answers unread by code
(60 %) and 31 after the model pass (50 %), so the weekly run does not take the place. Their appendices state
the absent without listing them, and those votes give no figure for the absent, a rule written after looking
at them. Where the text also states the absent, the vote keeps totals only (2026-06-15 § 109).

| Requests a run | MB downloaded a run, empty cache | Committed, KB a month | Model pass, these 3 meetings |
| -------------- | -------------------------------- | --------------------- | ---------------------------- |
| 10             | 5.1                              | about 10              | about 0.02 USD on the login  |

### Jönköpings kommun (hemsida-iemu.41, 2027-01-02)

A decision is points under "Kommunfullmäktiges beslut". The board's handling is retold in the item with its
own vote table and reservations, and is not read (`otherBodies`). A paragraph heading is a number alone on its
line, since the last item is followed by tariffs with paragraphs of their own (`bareHeadings`). A word split
over two lines is joined (`joinWraps`). A vote's list is headed "Voteringsresultat" (`resulted`), and the
number of its "Omröstningslista" ties it to the sentence of figures that cites it. Approval of the agenda,
the opening and the handing out of stipends are procedure. The budget's fees are voted one by one as "bifall
till förslaget", so the vote is stored with the heading above it ("… förslaget om taxa för trygghetslarm"),
and with no wording where there is none (`unnamedProposal`).

All four meetings from 2026-10-15 with minutes, 89 items. Hand check of every item of 2026-12-16 and of the
votes and reservations of all four, by the model that wrote the profile, not a person; votes and reserving
parties were also counted by separate scripts over the PDF text. The shapes were written from these same
minutes, so later minutes will read worse.

| Check                                                         | Result                            |
| ------------------------------------------------------------- | --------------------------------- |
| Paragraphs                                                    | 236-324, all                      |
| Recorded votes (yes, no, abstain, absent and per party)       | 25 of 25 exact                    |
| Votes with the wording of yes and no                          | 25 of 25                          |
| Reserving parties                                             | all found, none wrong (12 items)  |
| `not_stated` among 50 decisions and motion answers            | 5 (10 %): 14 (28 %) by code alone |
| Titles cut with "…" or generic for another reason than a name | 0                                 |

The Haiku pass (`--judge claude`) filled 8 outcomes in the stored files. The five left are the budget, two
plans adopted with changes, a set of principles and an ordinance.

| Place     | Requests a run | MB downloaded a run, empty cache | Committed, KB a month |
| --------- | -------------- | -------------------------------- | --------------------- |
| Jönköping | 11             | 10.2                             | about 20              |

**Not in the weekly run.** On four earlier meetings of the previous council, not used for the shapes
(2026-01-22, 2026-03-26, 2026-06-17 and 2026-10-08), code leaves 49 of 85 decisions and motion answers
`not_stated` (58 %) and 15 (18 %) after the pass, over the bar of 10 %, so `handChecked` is not set. All
their paragraphs are read, their 24 votes match a count of the lists except one where the minutes contradict
themselves (totals only), and reserving parties match in all four. Many of their titles are cut or generic,
for words that are not listed.

## Link lists

`tools/lib/local/adapters/link-list.ts`, adapter `linklist`: plain HTML pages that link the minutes as PDFs. One
entry per host says which links are meetings, or which files a list links itself, and which file names are the
council's minutes. The date of a
meeting is read from its page's path. Uppsala links one page per meeting under `.../moten/<year>/<day>/`; a
paragraph adjusted at once is a PDF of its own there, and the two are merged. The list shows the current year.

Uppsala's minutes write a decision as "Kommunfullmäktige beslutar" and "att …" points (the `ATT_` shapes),
reservations as "Närvarande ledamöter (X) reserverar sig …", votes in "Omröstningsdetaljer", titles over short
lines up to the case number (`titleUntilBreak`) and movers after the subject (`moversLast`).

### Uppsala (hemsida-iemu.18, 2027-01-02)

All three meetings from 2026-10-15 with minutes, 127 items. Hand check of every item of 2026-11-09 and of every
vote and reservation in all three, by the model that wrote the profile, not a person; votes and reservations
were also counted by a separate script over the PDF text. The shapes were written from these same minutes, so
later minutes will read worse.

| Check                                                   | Result                                                 |
| ------------------------------------------------------- | ------------------------------------------------------ |
| Paragraphs                                              | all in the PDFs; the minutes of 2026-12-14 have no 126 |
| Recorded votes (yes, no, abstain, absent and per party) | 3 of 3 exact                                           |
| Reserving parties in 15 items                           | 34 of 34, none wrong                                   |
| `not_stated` among 28 decisions and motion answers      | 2 (7 %): the budget and one motion with two answers    |
| Titles cut with "…"                                     | 0                                                      |

| Place   | Requests a run | MB downloaded a run, empty cache | Committed, KB a month |
| ------- | -------------- | -------------------------------- | --------------------- |
| Uppsala | 9              | 2.1                              | about 15              |

No model is used.

### Region Jönköpings län (hemsida-iemu.48, 2027-01-02)

The year page links the PDFs and there is no page per meeting, so a meeting is the "protokoll-…" files of one
date (the date in their path, the first day of a two-day meeting) and its `url` is the start page's with the
date as fragment, also once the year has a page of its own. Year pages of the term are followed. A file that
says "protokoll", has a date in its path and another name gives `file_not_understood`; a "beslut-rf-…" file, a single decision
printed on its own, is not read.

Decisions are verb-first points under "Regionfullmäktige" ("• Fastställer …"), a vote is two sentences
("JA - för att … röstar 67 ledamöter.", "NEJ - …") and its list is appended as "Voteringslista 2, bilaga 3",
tied to the one item that cites that number. A secret ballot's list has no yes and no, and is not a vote.
The profile names every header line, so no line is dropped for being repeated (`furnitureOnly`); the shapes
are `RJL_*` in `shapes.ts` and are tried here only. A bare "§ 117" after a date and before a bullet is a
wrapped reference, not a paragraph (`wrappedReferences`), and a case number is read only after
"Diarienummer:".

Both meetings from 2026-10-15 with minutes, 67 items. Hand check of every item of 2026-11-10 and of the
decision and motion items, the vote and the reservations of both, by the model that wrote the profile, not a
person; the vote's list was also counted by party with a separate script over the PDF text. The shapes were
written from these same minutes, so later minutes will read worse.

| Check                                                   | Result       |
| ------------------------------------------------------- | ------------ |
| Paragraphs                                              | 143-209, all |
| Recorded votes (yes, no, abstain, absent and per party) | 1 of 1 exact |
| Reserving parties in 4 items                            | 6 of 6       |
| `not_stated` among 15 decisions and motion answers      | 0            |
| Titles cut with "…"                                     | 0            |

| Place     | Requests a run | MB downloaded a run, empty cache | Committed, KB a month |
| --------- | -------------- | -------------------------------- | --------------------- |
| Jönköping | 4              | 8.9                              | about 7               |

**Not in the weekly run.** On minutes the shapes were not written from, six earlier meetings of the same
council (2024-11-05 to 2026-10-06), 53 of 99 decisions and motion answers are `not_stated` (54 %, bar 10 %),
so `handChecked` is not set (`hemsida-iemu.54`). All their paragraphs are read except §§ 140-142 of
2026-10-06, which are printed out of order and reported as `missing_paragraph`.

Limits: an election's outcome is not read. A vote of an item that is the last of its minutes is not tied to its
list, and a lead-in that begins a page is taken for the page header (the decision is then `not_stated`). A list
headed "Bilaga 2, voteringslista 1" is not read, and the vote has totals only. Absent members are in no list,
so their number is not stored. The secret ballot of 2026-11-10 § 147 gives `vote_figures_not_read`.

### Region Kalmar län (hemsida-iemu.49, 2027-01-02)

One list page links every body's PDFs for all years; only the `regionfullmaktige` folder is read. A meeting
is the files of one date, so the paragraphs adjusted at once (a file of their own, with numbers far apart)
are merged with the rest. A paragraph heading is told by what follows its number, "Ärendenummer"
(`headingHead`), so a "§ 117" wrapped in a list of documents is never one. Handling is printed after a rule
inside "Bakgrund" or "Överläggning" and has no heading (`sectionStarts`). A vote's list is an appendix,
"Protokollsbilaga 58", with two members a row and the answer spelled out (`attached`), and each vote is tied
to the appendix the sentence after its figures cites, since dozens of votes have the same figures. "Deltar
inte." is no answer. A member printed without a party is given the one written after the same name
elsewhere in the document. Nominations and extended appointments are elections (`titleKinds`).

Both meetings from 2026-10-15 with minutes, 88 items. Hand check of every item of 2026-10-19 and of the
decision and motion items, the votes and the reservations of 2026-11-25, by the model that wrote the
profile, not a person; the votes were also counted by a separate script over the PDF text. The shapes were
written from these same minutes.

| Check                                               | Result                                  |
| --------------------------------------------------- | --------------------------------------- |
| Paragraphs                                          | 114-201, all accounted for              |
| Recorded votes (yes, no, abstain and per party)     | 61 of 63 per party, 2 totals only       |
| Reserving parties                                   | 3 of 3, none wrong                      |
| `not_stated` among 21 decisions and motion answers  | 2 (10 %): the budget and one regulation |
| Titles generic ("Valärende", a person's foundation) | 5, all elections                        |

The minutes of 2026-11-25 contradict their own appendices for two budget votes (bilaga 43 and 44); those
keep the totals of the text, with `vote_sum_mismatch`. One figures sentence there reads "34 jam 20 nej", and
one names another proposal's number than the wording above it.

**Older minutes, not fitted to:** the share of `not_stated` is far over the bar, so `handChecked` is not set
and the weekly run does not take the place. Measured before any change was made for them.

| Minutes    | `not_stated` among decisions and motion answers |
| ---------- | ----------------------------------------------- |
| 2025-05-22 | 24 of 27                                        |
| 2025-09-25 | 12 of 14                                        |
| 2025-11-26 | 4 of 14                                         |
| 2026-03-05 | 8 of 18                                         |
| 2026-05-28 | 20 of 31                                        |
| 2026-09-24 | 5 of 6                                          |
| All        | 73 of 110 (66 %)                                |

All their paragraphs are read (checked against the list on each front page). Most of their votes are lost:
the figures are in sentences no shape knows (method `not_stated`), and in 2025-11-26 the chair's row wraps
in every list, so its 73 votes keep totals only.

| Place         | Requests a run | MB downloaded a run, empty cache | Committed, KB a month |
| ------------- | -------------- | -------------------------------- | --------------------- |
| Region Kalmar | 4              | 15                               | about 30              |

No model is used.

### Region Gävleborg (hemsida-iemu.55, 2027-01-02)

Vote tables are printed inside the item, "Voteringslista nr. 2" with an X per member and "SUMMA:" (the
`summed` format). pypdf's layout text does not keep their columns, so they are read from a grid built from
each text's x coordinate (`extract-pdf-pages.py --grid`). The numbering starts over on the second day of a
meeting. The case number is printed in the title (`caseNumberInTitle`), and the party in "Anmälan av motion
för fortsatt beredning (V)" is taken off so that the title is kept.

All three meetings from 2026-10-15 with minutes, 89 items. Hand check of every item of 2026-11-25 against the
PDF text, of the decision and motion items of the two others, and of every vote and reservation, by the model
that wrote the profile, not a person; the votes were also counted per party by a separate script over the x
coordinates. The shapes were written from these same minutes.

| Check                                              | Result                                        |
| -------------------------------------------------- | --------------------------------------------- |
| Paragraphs                                         | 297-340 and 342-386; § 341 is in no document  |
| Recorded votes (yes, no, abstain, absent, parties) | 4 of 4 exact                                  |
| Reserving parties                                  | 18 of 18, none wrong                          |
| `not_stated` among 37 decisions and motion answers | 2 (5 %): the budget and the fee handbook      |
| Generic titles                                     | none where the printed title is free of names |

**Older minutes, not fitted to:** far over the bar, so `handChecked` is not set and the weekly run does not
take the place. Six meetings of the previous council:

| Minutes    | `not_stated` among decisions and motion answers |
| ---------- | ----------------------------------------------- |
| 2025-03-25 | 4 of 17                                         |
| 2025-06-03 | 3 of 24                                         |
| 2025-09-24 | 3 of 20                                         |
| 2025-11-26 | 8 of 24                                         |
| 2026-02-19 | 3 of 17                                         |
| 2026-05-27 | 7 of 15                                         |
| All        | 28 of 117 (24 %)                                |

All their paragraphs are read. Many of their titles are generic or cut (18 to 30 of 37 to 69 items a
meeting), since only the words of the newer minutes are listed, and several votes have no wording.

| Place     | Requests a run | MB downloaded a run, empty cache | Committed, KB a month |
| --------- | -------------- | -------------------------------- | --------------------- |
| Gävleborg | 10             | 15.3                             | about 11              |

No model is used.

## Sitevision

`tools/lib/local/adapters/sitevision.ts`, adapter `sitevision`: file lists held as JSON in the page
(`AppRegistry.registerInitialState`). There is no page per meeting, so a meeting is the files that begin with
its date ("2026-10-21 Kommunfullmäktige.pdf", "… § 296, 332.pdf" for paragraphs adjusted apart) and its `url`
is the list's with the date as fragment. A download path starts with the CMS's node id and a timestamp, which
`slugs.ts` passes over.

Örebro's minutes lead into a decision with "Kommunfullmäktige beslutar:" and dashed or numbered points, write
the chair's finding by name, head reservations "Reservation" in every item (the last one too) and print
paragraphs adjusted apart with numbers that are not consecutive. The profile says all this
(`headings`, `decisionLead`, `paragraphGaps`, `reservationSection`, `shapes`); the shapes are `OREBRO_*` in
`shapes.ts` and are tried for Örebro only. A paragraph number outside the longest run is an item only where
"Kommunfullmäktige beslutar:" follows its heading and no appendix has begun; any other heading with sections
is reported as `missing_paragraph`. A dated "Kommunfullmäktige" PDF whose name is not understood is reported
as `file_not_understood`.

### Örebro (hemsida-iemu.19, 2027-01-02)

All three meetings from 2026-10-15 with minutes, 160 items. Hand check of every item of 2026-10-21 against the
PDF text and of the decision and motion items of the two other meetings, by the model that wrote the profile,
not a person; reserving parties were also counted by a separate script over the PDF text. The shapes were
written from these same minutes, so later minutes will read worse.

| Check                                               | Result                                                                              |
| --------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Paragraphs                                          | 285-444, all accounted for                                                          |
| Recorded votes                                      | none in the three meetings                                                          |
| Reserving parties                                   | 82 of 87, none wrong                                                                |
| `not_stated` among 110 decisions and motion answers | 7 (6 %), the budget among them                                                      |
| Titles cut with "…" or generic                      | 2 cut (a motion naming two private persons), 4 questions and most elections generic |

The five missed parties: SD, ÖrP, KD and L in § 405, where two reservations run into one sentence in the
minutes, and ÖrP in § 332, where an appendix follows the last reservation without a heading. No votes were recorded, so the reading of Örebro's
votes ("Ja-röst lämnas av …" in earlier terms) is not written.

| Place  | Requests a run | MB downloaded a run, empty cache | Committed, KB a month |
| ------ | -------------- | -------------------------------- | --------------------- |
| Örebro | 6              | 3.9                              | about 20              |

Västerås uses the same CMS with server-rendered links and is not ingested yet: three of its four meetings
have image-only minutes.

## Göteborg (hemsida-iemu.22, 2027-01-02)

The council's documents are in a Domino database, `SamrumPortal` on `www4.goteborg.se`, which robots.txt
permits. One view restricted to the council lists every document as date, type and title and holds about 18
months, so no browser is needed. The adapter (`goteborg`) takes the documents of the type "Protokoll" (not
"Snabbprotokoll" or "Yttrandeprotokoll"). Paragraphs adjusted at once are a page of their own on the same
date and are read into the meeting, but only once the minutes themselves are there. The portal at
`goteborg.se` is not used.

The profile (`kommun/goteborg`) reads votes from the appendices, one per vote, with a row per seat
("S 1 Ordförande Ja"). An item cites its appendix by number.

All four meetings from 2026-10-15 with minutes, 124 items. Checked by the model that wrote the profile, not
a person: every item of 2026-12-10 against the PDF text, and with a separate script over the PDF text every
vote against its appendix, every reserving party and every surname that stands before a party in the minutes
against the data.

| Check                                              | Result                                                    |
| -------------------------------------------------- | --------------------------------------------------------- |
| Paragraphs                                         | 345-468, all accounted for; case numbers as in the text   |
| Recorded votes                                     | 31 of 31 by party, equal to the appendices                |
| Reserving parties                                  | 46 of 46, none wrong                                      |
| `not_stated` among 82 decisions and motion answers | 7 (9 %); the model read 3 that code did not               |
| Members' names                                     | none of 156 surnames found in the data                    |
| Titles                                             | elections and resignations generic; some motions "Motion" |

**Older minutes are over the bar**, so `handChecked` is not set and the weekly run does not take the place
(`hemsida-n2u7`). Shares of `not_stated` among decisions and motion answers, with the model pass:

| Minutes                                                     | `not_stated`     |
| ----------------------------------------------------------- | ---------------- |
| 2026-03-26 to 10-08 (also used in the profile work)         | 25 of 221 (11 %) |
| 2025-09-11, 11-27, 12-11, 2026-01-29, 02-26 (not fitted to) | 26 of 150 (17 %) |

| Place    | Requests a run | MB downloaded a run, empty cache | Committed, KB a month |
| -------- | -------------- | -------------------------------- | --------------------- |
| Göteborg | 14             | 9.9                              | about 20              |

## Region Stockholm

`www.regionstockholm.se` keeps the minutes in a server-rendered folder tree (`?path=<ids>`): the archive
holds a folder per year, a year one per meeting named by its date, a meeting a folder "Protokoll", and
that links the PDFs at `docs.netpublicator.com`. The adapter (`region-stockholm`) goes down the term's
years, follows "Nästa Sida", and takes only documents labelled as the council's minutes. Paragraphs
adjusted at once are PDFs of their own and join the meeting's file. The agenda entries beside "Protokoll"
name members and are neither followed nor stored.

The profile (`region/stockholm`) takes the paragraphs of the table of contents and no others, removes the
running header before a sentence is read, and reads nothing after "Skickas till" (appendices and extracts
of other bodies) except the vote sheets of an item that says its votes are in a "voteringsbilaga". A sheet
lists every member under their answer; the names are counted by party mark and never kept, and a sheet
whose counts differ from its own totals is kept as totals with `vote_sum_mismatch`. Its sentence shapes
are tried for Region Stockholm only.

**What a vote was on.** Each sheet is tied to the wording in the item ("Den som önskar … röstar ja. Den som
önskar … röstar nej.", in the past tense in earlier minutes) by its figures. A vote is often on a
counter-proposal or an amendment only, so it says nothing about the decision without that wording.

**Limit:** the 40 votes of the budget (§ 323, 2026-12-08) are worded only in the table of Bilaga A, which is
not read. They are stored without wording, and the page says once above them that we could not read what
they were about. This holds for any item with several votes of which none has wording; a single vote, or an
unread vote beside read ones, has the line under itself.

### Hand check (hemsida-iemu.20, 2027-01-02)

The three meetings since 2026-10-15 with minutes (2026-11-03, 2026-11-17 and 2026-12-08, six PDFs, 59
items): every item of 2026-11-17, and every recorded vote and reservation of all three, against the PDFs,
with a second count of the vote sheets by a separate script. The figures of the 41 sheets of 2026-12-08 also
agree with those the minutes give in running text. The wording of yes and no of the four votes worded in the
items (three in § 305, one in § 330) was checked against the text; the other 40 are the budget's.

| Check                                              | Result                                                                             |
| -------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Paragraphs                                         | 276-334, all accounted for                                                         |
| Recorded votes (yes, no, abstain and per party)    | 44 of 44 exact                                                                     |
| Reserving parties                                  | 9 of 9, none wrong                                                                 |
| `not_stated` among 19 decisions and motion answers | 1 (5 %): the budget                                                                |
| Titles cut with "…" or generic                     | interpellations that name a person, and titles with an unknown name or parenthesis |

| Place            | Requests a run | MB downloaded a run, empty cache | Committed, KB a month |
| ---------------- | -------------- | -------------------------------- | --------------------- |
| Region Stockholm | 17             | 12.9                             | about 20              |

No model is used.

## Netpublicator

`tools/lib/local/adapters/netpublicator.ts`. A public reader is a tree of folders behind
`https://docs.netpublicator.com/api/public/<account>/read?hash=<ids joined by ->`, which answers JSON. A
place's start URL is its council's folder. Meetings are items of type `meeting`, or folders named by date,
directly in it or in a folder named after a year of the term; archive folders are not read. The minutes are the
documents of the meeting whose name says "protokoll" and either "fullmäktige" or "RF", and is not an extract, a
notice, an appendix or another body's.

A meeting is stored with its page in the reader (`www.netpublicator.com/reader/<account>#--chn-<ids>`) and a
document with its API URL. The path in both changes when a meeting moves to another folder, so a stored meeting
is recognised by its own id, the last one. These two URL shapes hold only hexadecimal ids and are the only ones
with a query or a fragment that `slugs.ts` lets through.

The API is undocumented and reader pages carry `noindex, nofollow`.

Of the five places, only Region Östergötland has a profile and data, and none is in the weekly run. Not done:

- Jönköping (`hemsida-iemu.41`) and Region Kronoberg (`hemsida-iemu.43`): the minutes' outcome sentences are not
  yet in `shapes.ts`.
- Region Dalarna (`hemsida-iemu.42`): the vote tables of the current term are a new layout (a "1" in the column of the answer).
- Region Värmland (`hemsida-iemu.44`): the minutes lie in a "Protokoll" folder inside the meeting, which the adapter does not open,
  one meeting has several, and each vote is a PDF of its own.

### Region Östergötland (hemsida-iemu.17, 2027-01-01)

Both meetings from 2026-10-15 with minutes, 45 items. Hand check of every item of 2026-11-26 and of every
reservation in both, by the model that wrote the profile, not a person. The shapes were written from these same
minutes, so later minutes will read worse. Numbers after the review's fixes: a decision heading printed on most
pages was dropped as a page header, six titles were cut without a mark and the interpellation read as `not_stated`.

| Check                                        | Result                           |
| -------------------------------------------- | -------------------------------- |
| Paragraphs                                   | all accounted for (13 and 32)    |
| Recorded votes                               | none in the minutes, none stored |
| Reserving parties in 2 items                 | 8 of 8, none wrong               |
| `not_stated` among decisions, motion answers | 1 of 22 (5 %)                    |
| Titles cut with "…", titles cut otherwise    | 0 and 0 of 45                    |

| Place        | Requests a run | MB downloaded a run | Committed, KB a month |
| ------------ | -------------- | ------------------- | --------------------- |
| Östergötland | 7              | 5.2                 | about 7               |

**Older minutes, not fitted to:** the share of `not_stated` is far over the bar (10 %), so `handChecked` is
not set and the weekly run does not take the place (`hemsida-iemu.60`). Three meetings of the previous
council, measured before any change to how the text is read.

| Minutes    | `not_stated` among decisions and motion answers |
| ---------- | ----------------------------------------------- |
| 2026-02-24 | 15 of 22                                        |
| 2026-04-22 | 17 of 24                                        |
| 2026-06-17 | 11 of 21                                        |
| All        | 43 of 67 (64 %)                                 |

The minutes of February and April are named "RF protokoll" and "Protokoll RF", which the adapter passed over
without a warning before this measurement. April has a corrected version beside the first one; its figures are
the corrected one's. Many titles are cut or read as "Ärende". The paragraph numbers of each run without a gap.

No model is used. Its hosts are `allowed` (`hemsida-iemu.28`).

## Reachability

A run on 2027-01-01 (table on epic `hemsida-iemu`) got an answer from every host except Malmö's two
(`malmo.se`, `motenmedborgarportal.malmo.se`) and `meetingsplus.vll.se`.

`.github/workflows/local-reachability.yml` (dispatch only) runs `tools/local-reachability.ts`: robots.txt
once per configured host, from a GitHub runner, with the status in the job summary. It uses the proxy above
when the secrets are set.
