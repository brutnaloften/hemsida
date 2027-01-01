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

## Ingest

```bash
node --experimental-strip-types tools/ingest-local.ts --place kommun/malmo [--place ...] | --all
```

`--term` (default: the term of today), `--scheduled`, `--offline` (cache only), `--recheck`, `--allow-removal`, `--dry-run` (no data
file is written; documents are still fetched), `--root`, `--report <file.json>`, `--python` (python3 with
`tools/requirements-pdf.txt`). `--all` takes the places whose hosts are all `allowed`; an `ask-first` place must
be named. `--scheduled` takes only `allowed` places. A place with an `access` mark, or without an adapter, is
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
  (`split_items_differ` when the parts disagree).
- A document that is not a PDF, or cannot be fetched, leaves the meeting's file as it was.
- A second meeting on a day is `<date>-2`. A stored meeting keeps its name, also when its page is renamed.
- URLs are stored as the pages link them, never as a redirect ended up.

Known limits, to watch in the pilot:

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

The report and the log hold URLs, counts and warning codes, no text from a document. The exit code is 1 when a
PDF could not be read or a meeting did not pass the schema; a stopped place or a failed request is reported
only.

## MeetingPlus

`tools/lib/local/adapters/meetingplus.ts`. `/committees/<council>` lists upcoming and earlier meetings on one
page; the date is read from the link's text, since slugs are irregular. The minutes are the links to
`/protocol/` among the buttons of the meeting page's protocol tab. What follows the buttons are attachments,
other bodies' minutes among them. A transcript of the debate ("med debatt") or an appendix on its own is never
taken as the minutes: a meeting that lists only these has none yet.

Traps: `/api/v2.0/meetings/<id>/download/Protocol` packs the minutes with every attachment (a ZIP at Halland,
up to about 200 MB at Västmanland) and is never used; some links are relative `/welcome-sv/` ones; Stockholm
redirects a date without a meeting to `/404`, so meeting URLs are only taken from the list.

## Reachability

A run on 2027-01-01 (table on epic `hemsida-iemu`) got an answer from every host except Malmö's two
(`malmo.se`, `motenmedborgarportal.malmo.se`) and `meetingsplus.vll.se`.

`.github/workflows/local-reachability.yml` (dispatch only) runs `tools/local-reachability.ts`: robots.txt
once per configured host, from a GitHub runner, with the status in the job summary. It uses the proxy above
when the secrets are set.
