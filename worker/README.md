# Web-submission Worker

A Cloudflare Worker that lets a visitor submit evidence or a new promise from brutnaloften.se
without a GitHub account (design: `docs/design/submission-flow.md`; beads `hemsida-pbqx`,
`hemsida-aco0`). It checks Turnstile, enforces quotas, validates the fields with the pipeline's own
parser and renderer (`tools/lib/submission/issue.ts`), and opens the GitHub issue through a GitHub
App that can only write issues. From there the existing pipeline takes over unchanged
(`docs/user-submissions.md`, section 10). The Worker never calls a model and holds no model key.

It also serves the submission's status, and a secret **reply link**: a capability token handed to
the submitter once, with which they can see the outcome, send more documents, retry a deferred
submission and withdraw it.

Everything is inert until the owner has done the setup below: without its secrets every endpoint
but `/health` answers 503, and without `SUBMISSIONS_OPEN=true` nothing new is filed.

## Commands

Run inside `worker/` (after `pnpm install` here; the tests also need the root and `tools/`
dependencies, like every other test):

- `pnpm typecheck` — builds the catalog, then `tsc` against the Workers runtime types
- `pnpm build` — wrangler dry-run bundle into `dist/` (no account needed)
- `pnpm dev` — local `wrangler dev` (put local secrets in `.dev.vars`, gitignored)
- `pnpm catalog` — regenerate `src/generated/catalog.json` (gitignored) from `src/data/`
- tests: `pnpm test` at the repo root runs `worker/**/*.test.ts` with a fake GitHub, a fake
  siteverify and the real store logic on a `Map`

## Files

| File                       | What                                                                                   |
| -------------------------- | -------------------------------------------------------------------------------------- |
| `src/app.ts`               | All request handling, against injected dependencies                                    |
| `src/index.ts`             | Wires the real GitHub App client, siteverify, Durable Object and Cache API; env config |
| `src/store.ts`             | The Durable Object's logic: quotas, used Turnstile tokens, duplicates, reply records   |
| `src/status.ts`            | State and reason code of a submission, and which reply-link actions are allowed        |
| `src/requests.ts`          | Request schemas and their mapping to a `Submission`                                    |
| `src/github.ts`            | GitHub App JWT (RS256, WebCrypto), installation token, the four issue calls            |
| `src/turnstile.ts`         | siteverify call and checks                                                             |
| `scripts/build-catalog.ts` | Promise and source ids from `src/data/`, bundled into the Worker                       |

## API (for the site, `hemsida-9as6`)

Base URL: the Worker's custom domain, for example `https://inskick.brutnaloften.se`. All bodies are
JSON. Every `POST` must come from the site (`Origin: https://brutnaloften.se`, the `ALLOWED_ORIGIN`
variable) with `Content-Type: application/json`; CORS answers only that origin. Responses carry
`Cache-Control: no-store` unless stated.

The Worker returns codes, never visitor copy of its own: the site maps each `error`, `state` and
`reason` to its own Swedish sentence. The exception is `problems`, which are the shared parser's
Swedish sentences about specific fields, meant to be shown as they are.

### Errors

`{ "error": "<code>", "problems"?: string[] }`

| HTTP | `error`                                       | Meaning                                                                                     |
| ---- | --------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 400  | `bad_request`                                 | Malformed JSON or wrong fields (a bug in the site, not the visitor's fault)                 |
| 403  | `origin`                                      | Not from the site                                                                           |
| 403  | `turnstile`                                   | Security check failed: reload the widget and try again                                      |
| 403  | `turnstile_reused`                            | The Turnstile token was already used: get a new one                                         |
| 404  | `not_found`                                   | No such route, or the number is not a web submission                                        |
| 404  | `unknown_token`                               | The reply link is unknown or has expired (after a year)                                     |
| 409  | `duplicate`                                   | The same submission was filed in the last 10 minutes                                        |
| 409  | `not_allowed`                                 | That reply-link action is not possible in the current state                                 |
| 409  | `busy` / `limit`                              | Another follow-up is in progress / no follow-ups left                                       |
| 413  | `too_large`                                   | Body over 32 KiB                                                                            |
| 415  | `content_type`                                | Not `application/json`                                                                      |
| 422  | `invalid`                                     | The fields cannot be filed; `problems` says why, in Swedish                                 |
| 429  | `rate_limited`/`ip_daily_limit`/`daily_limit` | Too many in a minute / today from this connection / today in total ("Försök igen i morgon") |
| 500  | `internal`                                    | Unexpected                                                                                  |
| 502  | `github`                                      | GitHub refused or failed; nothing was filed and the quota was given back                    |
| 503  | `closed` / `not_configured`                   | Kill switch off / Worker not set up yet: show the GitHub route instead                      |

The Turnstile token is checked only after the fields validate, so a visitor who gets `invalid` can
fix the fields and send again with the same token. Any other answer has spent the token.

### `GET /health`

`{ "open": boolean }`. `false` means: show the GitHub fallback, not the form.

### `POST /submit`

New evidence for an existing promise:

```json
{
  "type": "evidence",
  "promiseId": "tido-…",
  "documents": ["HB03167", "https://www.riksdagen.se/sv/dokument-och-lagar/dokument/…_HB03167"],
  "notes": "optional, at most 500 characters, public",
  "turnstileToken": "…"
}
```

`documents`: 1–5 lines, each a riksdagen.se or data.riksdagen.se document link or a bare dokument
id; duplicates are dropped. A new promise:

```json
{
  "type": "promise",
  "party": "M",
  "sourceId": "tidoavtalet",
  "quote": "40–2000 characters, verbatim from the source",
  "notes": "optional",
  "turnstileToken": "…"
}
```

`party` is a party code (`src/schema/promise.ts`'s `PARTIES`), `sourceId` an id from
`src/data/sources/` (offer the current term's sources; the pipeline decides which are open).

`201`: `{ "number": 412, "issueUrl": "https://github.com/…/issues/412", "token": "<43 characters>" }`. In the rare case that the issue was filed but the reply link could not be stored, `token` is `null`: show the number and the status link only.

**The token is the reply link's secret.** It is returned once and cannot be recovered. Put it only
in the URL fragment of the link the site shows (for example `/inskick/#412.<token>`), never in a
path or query string, so it never reaches a server log, and send it back only in a `POST` body. The
Worker stores only a hash of it and never sends it to GitHub. Without it, `GET /status/:number`
still shows the status, read-only.

### `GET /status/:number`

Public, cacheable for 60 seconds, only for issues the App opened.

```json
{
  "number": 412,
  "state": "rejected",
  "reason": "evidence_not_supported",
  "issueUrl": "…",
  "supersededBy": 415
}
```

`state`: `received` (no outcome yet), `proposal` (a PR exists: "Förslag finns"), `published` (the
issue was closed as completed by the merged PR), `rejected`, `needs_human`, `deferred` (the daily
budget), `withdrawn`, `superseded` (a reply or retry replaced it, see `supersededBy`), `closed`
(closed for another reason). `reason`: one of `OUTCOME_REASONS` in
`tools/lib/submission/outcome-marker.ts`, or `null`. Only markers on `github-actions[bot]` comments
count; no comment text is ever returned.

`404` for any number the Worker did not file itself (its store keeps an index of those for 365
days; after that, link to the GitHub issue). Unknown numbers never reach GitHub, so walking issue
numbers cannot use up the App's rate limit; 404s are cached for 60 seconds too. The cache is per
Cloudflare location, so after a withdrawal another location may show the old state for up to a
minute.

### `POST /submission`

`{ "token": "…" }` →

```json
{
  "kind": "evidence",
  "issues": [412, 415],
  "withdrawn": false,
  "status": { "number": 415, "state": "rejected", "reason": "…", "issueUrl": "…" },
  "actions": { "reply": true, "retry": false, "withdraw": true },
  "repliesLeft": 1,
  "retriesLeft": 2,
  "retryAt": null
}
```

`status` is that of the latest issue. Neither `reply` nor `retry` is allowed once
the pipeline has **ever** posted a `proposal` marker on the latest issue, even if a later marker
says something else (an escalated review posts `needs_human` while the PR stays open), nor while
the issue has more than 1000 comments (older markers would be out of view).

- `reply`: an evidence submission whose latest issue was rejected, at most 2 times.
- `retry`: the latest issue was deferred by the daily budget, from `retryAt` on (12 hours after the
  pipeline's comment, since the budget is a rolling 24 hours), at most 2 times. The pipeline also
  retries these itself once a day (`submission-retry.yml`).
- `withdraw`: `received`, `proposal`, `rejected`, `needs_human`, `deferred` or `closed`, never
  withdrawn before: anything not yet published. An open PR is closed (below).

### `POST /submission/reply`

`{ "token", "documents": [...], "notes"?, "turnstileToken" }` → `201 { "number", "issueUrl" }`.
`documents` is the complete new list (prefill it with the previous one); it must contain at least
one document that was not in the previous list (else `422`). Files a new issue for the same promise.

### `POST /submission/retry`

`{ "token", "turnstileToken" }` → `201 { "number", "issueUrl" }`. Files the same submission again
and closes the deferred issue.

### `POST /submission/withdraw`

`{ "token" }` → `{ "withdrawn": true, "issues": [412, 415] }`. Replaces the text of every issue of
the submission with a fixed notice and closes them.

The App cannot touch PRs. The notice is what the workflows act on
(`tools/lib/submission/withdrawal.ts`): `submission-withdraw.yml` closes the open PR and deletes its
branch, and `submission-process.yml` and `submission-review.yml` check for it before they open or
merge one, which covers a withdrawal during a run. A withdrawal in the seconds between the last
check and the merge is too late.

Withdrawal hides the text on the issue and closes it; it does not erase every copy. GitHub keeps
the issue's edit history (visible to anyone who can read the repository), which the owner can
delete on request. Copies already made cannot be recalled: the `issues: opened` notification
emails GitHub sent to watchers, public mirrors of GitHub's event stream (GH Archive and similar)
that recorded the original body, and any pipeline comment, PR body or cached page that quoted it.

## How follow-ups reach the pipeline

A reply or retry never posts a comment for the pipeline to act on. It opens a **new** App-authored
issue labelled `user-submission` and `web-submission`, exactly like a first submission, so it goes
through `submission-process.yml`'s existing `issues: opened` path with every check in place: the
per-run and daily cost caps (`SUBMISSION_MAX_COST_USD`, `SUBMISSION_DAILY_MAX_COST_USD`), the
90-day memory, the drafter and blind reviewer, and `submission-review.yml`. No new trigger, no
pipeline change, and App comments stay untrusted data (`outcome-marker.ts`, trust rule 2). The new
issue's first line, above the first `###` heading (which the parser ignores), links the earlier
issue, which gives the public audit trail. The Worker's quotas count follow-ups like new
submissions.

## Privacy

What the Worker keeps is **pseudonymous personal data** under GDPR, not anonymous data: the
controller holds the key, and a stored value can be tied back to a person by whoever has the IP or
the reply link. Keep that in mind for the privacy page (`hemsida-9as6`).

- IPs: only as `HMAC(IP_HASH_KEY, day + IP)` (IPv6 by its /64 prefix) in the Durable Object;
  counters deleted within three days by a daily alarm. No raw IP is stored.
- Reply tokens: only a SHA-256 is stored, with the person's own issue numbers, kind and counters;
  deleted after 365 days, after which the link stops working. The per-issue index (filed by the
  Worker, withdrawn, superseded) is kept as long.
- No logging: the package has no `console` call (a test checks), and `observability` is off in
  `wrangler.jsonc`.
- Submission text goes only to the public GitHub issue, as the visitor confirmed on the site. See
  `POST /submission/withdraw` above for what withdrawal can and cannot remove.

## Owner setup

Nothing below can be done from the repository. In order:

1. **GitHub App.** Under the `brutnaloften` organisation: create an App with repository
   permissions Issues read and write, Metadata read, nothing else; webhook off. Generate a private
   key and convert it once: `openssl pkcs8 -topk8 -nocrypt -in app.pem -out app-pkcs8.pem`.
   Install it on `brutnaloften/hemsida` only. Note the App id, the installation id (in the
   installation's settings URL) and the bot login `<app-slug>[bot]`.
2. **Labels.** Create `web-submission` (`user-submission` already exists).
3. **Repository variable** `SUBMISSION_WEB_BOT_LOGIN` = `<app-slug>[bot]`. This turns on the
   pipeline's web path (`docs/user-submissions.md`, section 10) and is passed to the Worker by the
   deploy workflow.
4. **Cloudflare.** Create the Turnstile widget (managed mode, hostname `brutnaloften.se`) and note
   its site key (public; it goes into the site build) and secret. Create an API token with
   "Workers Scripts: Edit" on this account only. Set the repository secrets
   `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. From then on `worker-deploy.yml` deploys on
   every relevant push to `main` (or dispatch it once).
5. **Worker secrets**, from `worker/` with your own `wrangler login`:
   ```
   pnpm exec wrangler secret put GITHUB_APP_ID
   pnpm exec wrangler secret put GITHUB_INSTALLATION_ID
   pnpm exec wrangler secret put GITHUB_APP_PRIVATE_KEY < app-pkcs8.pem
   pnpm exec wrangler secret put TURNSTILE_SECRET
   openssl rand -hex 32 | pnpm exec wrangler secret put IP_HASH_KEY
   ```
   `IP_HASH_KEY` must be at least 32 characters. Then delete the local PEM files.
6. **Custom domain.** Attach `inskick.brutnaloften.se` (or the chosen name) to the Worker under
   Workers & Pages, Settings, Domains & Routes. The workers.dev URL is off (`workers_dev: false`),
   and Cloudflare documents the Cache API (the status cache) for custom domains.
7. **Test, then open.** Check `GET /health`, then set `SUBMISSIONS_OPEN` to `"true"` in
   `wrangler.jsonc` through a PR (the kill switch is that same line) and make a test submission.
   Confirm that the issue's `issues: opened` run passes `gate` (both labels present at creation).

Turning it off: set `SUBMISSIONS_OPEN` back to `"false"`, or suspend the App installation, which
stops issue creation at once. If the App key leaks, regenerate it in the App settings and put the
new one with `wrangler secret put`.

Limits (`wrangler.jsonc` vars, owner's question 4 in the design): 20 issues a day in total, 5 a day
and 3 a minute per IP hash.
