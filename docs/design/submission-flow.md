# Submitting without a GitHub account

Status: phase 1 (section 5, step 1) is built in bead `hemsida-taop`; as built, see
`docs/user-submissions.md` section 10. Differences from the text below: the outcome reason codes
are the closed list in `tools/lib/submission/outcome-marker.ts`, and the renderer neutralises
`#`/`@`/`<`/`>` with fullwidth forms in the quote too, instead of escaping.

Phase 2a (the Worker, section 5 step 2 minus the site) is built in bead `hemsida-pbqx`; as built, see
`worker/README.md` (API, privacy, owner setup) and `docs/user-submissions.md` section 11.
Differences from the text below: the burst limit is in the Durable Object, not the rate-limit
binding (the binding is approximate per location, and its docs do not say it is on the Free plan);
the owner approved a secret reply link in phase 2 (section 4.9), which replaces the phase 3 "Dra
tillbaka" link; the renderer also neutralises Markdown links, entities, autolinks and `GH-N`
references (`hemsida-aco0`).

Bead: `hemsida-g0pz` (design only; the owner approves before anything is built). Builds on epic
`hemsida-fngu` (`docs/user-submissions.md`) and its red-team report
(`docs/security/submission-red-team-2026-12.md`). Cloudflare facts below were checked against
Cloudflare's own docs on 2026-12-25 (links at the end); recheck them before implementation, they
change.

## Summary

Keep the whole existing pipeline (parse, pre-checks, drafter, blind reviewer, PR, independent
review, caps, 90-day memory) and replace only its front door. A visitor fills in a form on
brutnaloften.se. A small Cloudflare Worker on a subdomain checks a Turnstile token, rate-limits,
validates the fields with the same parser the pipeline uses, and opens the GitHub issue itself
through a dedicated GitHub App that can only write issues. The issue is authored by that App, which
GitHub makes unforgeable, so it replaces the "tick a box in your own issue" confirmation. The visitor
gets a receipt and a status page on the site that reads the issue's state, so no email is needed. An
email notice is an optional later phase (it needs Workers Paid or a third-party sender).

The Worker never calls a model and holds no Anthropic key. Model spend stays bounded by the caps
that already exist (`SUBMISSION_MAX_COST_USD`, `SUBMISSION_DAILY_MAX_COST_USD`); the Worker adds
its own caps on how many issues it may open.

## 1. What is wrong with today's flow

Today every entry point ("Föreslå ett löfte" in the navbar and on the Löften page, "Föreslå en
källa" on a promise page) links to a GitHub Issue Form (`src/lib/repo.ts`, `submissionUrl`). The
visitor must:

1. have or create a GitHub account (`SUBMISSION_NOTICE` says so up front, which is honest but
   loses most visitors at that point),
2. fill in a form in a foreign, English-framed UI where field descriptions do the explaining,
3. type a promise id or URL and free-form source lines, where typos only surface as a bot comment
   a minute later,
4. come back and tick a checkbox the bot appended to their own issue (the gate in
   `submission-intake.yml`), and
5. follow the outcome in GitHub notifications.

Steps 1 and 4 are the barriers. Step 3 causes avoidable rejections: a new-promise submission must
name a source already registered for the term, which a dropdown would make impossible to get
wrong.

## 2. Goals and non-goals

Goals:

- Submit from the site with no account, in Swedish, in under two minutes.
- Fewer avoidable rejections: pick the promise and the source from lists instead of typing them.
- The submitter learns the outcome without an account and without giving an email address.
- No change to what the pipeline accepts or how it judges (decision `hemsida-fngu.1`), and no
  weakening of the trust boundary (`docs/user-submissions.md` section 3) or the secret isolation
  (S-11).
- Free-tier hosting at the expected volume; a hard upper bound on spend and on GitHub issue spam
  even under attack.
- Store as little personal data as possible, for as short a time as possible.

Non-goals: accounts or logins on the site, a moderation UI, media/news evidence (`hemsida-eejt`),
changing the go-live decision `hemsida-fngu.15` (the web flow works in shadow mode too).

## 3. Alternatives

| Option                                                  | How it works                                                                                                                                                                           | For                                                                                                                                                                       | Against                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Worker opens the issue via a GitHub App** (chosen) | Site form → Worker (Turnstile, limits, validation) → `POST /repos/.../issues` with an App installation token (`issues: write` only). Pipeline triggers on `issues: opened` by the App. | Reuses everything: ledger, 90-day memory, PR flow, public audit trail. Smallest token scope. App authorship is unforgeable, so it can stand in for the confirmation gate. | Submission text becomes public on GitHub (same as today). A new piece of infrastructure (Worker + App) to own.                                                                                                                                                              |
| B. Worker dispatches a workflow                         | Worker calls `workflow_dispatch` or `repository_dispatch` with the fields; Actions opens the issue.                                                                                    | Worker never writes issues.                                                                                                                                               | `workflow_dispatch` needs `actions: write` (it can start any workflow, including the billed `riksdag-incremental`); `repository_dispatch` needs `contents: write` (it can push code). A leaked Worker secret is far worse than in A. Payload limits and extra moving parts. |
| C. Private queue in the Worker, pulled by a cron Action | Worker stores submissions in D1; a scheduled workflow pulls and processes them, opening issues or PRs only for accepted ones.                                                          | Rejected submissions never become public. No GitHub write token in the Worker at all (the Action pulls with a read secret).                                               | Rebuilds the ledger, the 90-day memory and the outcome comments outside GitHub. Status needs its own store. Latency of the cron. Personal data (free text) now sits in our own database and needs a retention job. Much more code.                                          |
| D. No backend: a better GitHub path                     | Keep the Issue Form, improve prefill (promise id, source id), add a step-by-step guide page.                                                                                           | No new infrastructure, zero cost.                                                                                                                                         | Does not remove the account barrier, which is the actual problem.                                                                                                                                                                                                           |

A third-party form service (Google Forms, Tally and similar) plus a sync job was also considered
and dropped: it moves submitter data to another processor, needs a polling job with a credential,
and gives no better abuse protection than Turnstile.

**Recommendation: A**, keeping D's improvements (better prefill) for the GitHub path, which stays
as a secondary route for people who prefer it or have JavaScript off.

## 4. The recommended design

### 4.1 Visitor flow and entry points

Entry points (the existing ones change target, none are added to crowded places):

| Where                                    | Today                               | Proposed                                                          |
| ---------------------------------------- | ----------------------------------- | ----------------------------------------------------------------- |
| Promise page, "Föreslå en källa" section | GitHub form, evidence, id prefilled | Inline form on the page (collapsed until clicked), promise fixed  |
| Navbar "Föreslå ett löfte"               | GitHub form, new promise            | `/skicka-in/` with the new-promise form                           |
| Löften page                              | GitHub form, new promise            | `/skicka-in/`                                                     |
| Party page (new)                         | none                                | A quiet "Saknas ett löfte?" link to `/skicka-in/?parti=<party>`   |
| `om-metoden#skicka-in`                   | explains the GitHub flow            | explains the web flow; GitHub kept as "Har du ett GitHub-konto …" |
| Footer                                   | none                                | "Integritet" link to a new privacy page (section 4.5)             |

Three steps, all on the site:

1. **Fill in.** Two forms, chosen by the entry point (a toggle on `/skicka-in/` switches them).
2. **Check and send.** A summary of what will be published, the confirmation checkbox, the
   Turnstile widget and the send button. The checkbox and the Turnstile token together replace the
   GitHub tick-the-box step.
3. **Receipt.** The submission number, a status link and the expected waiting time. The number is
   also saved in `localStorage` so `/inskick/` can list "Dina inskick" on this device, with no
   server-side storage.

#### Form fields

New evidence (from a promise page):

| Field                         | Control                                                                                                                                                                                                                                                 | Maps to issue field |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| Löfte                         | Fixed, shown as the promise title (hidden id)                                                                                                                                                                                                           | `promise`           |
| Dokument från riksdagen (1–5) | One input per row, "Lägg till ett dokument". Accepts a riksdagen.se/data.riksdagen.se link or a dokument-id; the browser checks the shape at once. Phase 3: the Worker looks up the title so the visitor sees "Prop. 2023/24:… <title>" before sending. | `source_urls`       |
| Övrigt (valfritt)             | Textarea, at most 500 characters, marked as public                                                                                                                                                                                                      | `notes`             |

Non-Riksdag links are refused in the form itself with the reason, instead of after a round trip,
because the pipeline rejects them anyway.

New promise (from `/skicka-in/`):

| Field             | Control                                                                                                                                                           | Maps to issue field           |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| Parti             | Select of the parties of the current term (from data, not hardcoded)                                                                                              | `party`                       |
| Källa             | Select of the sources registered for the current term, by title (built from `src/data/sources/` at build time). Removes the "matchar ingen känd källa" rejection. | `source_urls` (the source id) |
| Citat             | Textarea, 40–2000 characters, counter shown                                                                                                                       | `quote`                       |
| Övrigt (valfritt) | As above                                                                                                                                                          | `notes`                       |

An email field is not in the first version (see 4.2, "Outcome with email").

#### Proposed visitor text (Swedish)

The strings below are drafts for the copywriter/copy-reviewer pass; they follow
`.claude/skills/swedish-copy/SKILL.md` as far as a draft can.

Promise page section, replacing today's notice:

> **Föreslå en källa**
> Känner du till ett dokument från riksdagen som visar vad som har hänt med löftet? Skicka in det
> här. Du behöver inget konto. Det du skickar in blir offentligt, och en AI granskar det automatiskt
> mot dokumentet. [Så går det till]

Form help texts:

> Dokument från riksdagen: Klistra in en länk från riksdagen.se eller ett dokument-id, till exempel
> HB03167. Vi kan bara använda direktiv, utredningar, propositioner och betänkanden som belägg.
>
> Källa: Välj den överenskommelse eller det valmanifest där löftet står. Vi tar bara emot löften ur
> källor som redan finns på sajten.
>
> Citat: Kopiera citatet ordagrant ur källan. Vi kontrollerar att exakt den texten finns där.
>
> Övrigt: Frivilligt. Texten visas offentligt men läses bara av människor, inte av AI:n. Skriv inga
> personuppgifter här.

Refusing a non-Riksdag link in the form:

> Den här länken går inte till riksdagen.se. Vi kan bara använda riksdagens dokument som belägg.

Check-and-send step:

> **Kontrollera ditt inskick**
> Så här kommer inskicket att visas offentligt. [summary]
>
> [ ] Jag förstår att inskicket blir offentligt, att en AI granskar det automatiskt och att det kan
> leda till en ändring på sajten.
>
> [Turnstile] [Skicka in]

Receipt:

> **Tack! Vi har tagit emot inskick nummer 412.**
> Granskningen brukar ta några minuter. Godkänns inskicket blir det ett ändringsförslag, som syns på
> sajten först när det har publicerats. Spara länken nedan om du vill följa ärendet från en annan
> enhet.
> [Följ inskicket] [Kopiera länken]

Status page states (`/inskick/?nr=412`), each with one plain sentence:

| State                 | Text                                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Mottaget              | Vi har tagit emot inskicket. Granskningen har inte börjat än.                                                            |
| Granskas              | En AI granskar inskicket mot källan just nu.                                                                             |
| Förslag finns         | Inskicket godkändes i granskningen och har blivit ett ändringsförslag. Det syns på sajten när förslaget har publicerats. |
| Publicerat            | Ändringen finns nu på sajten. [Till löftet]                                                                              |
| Avvisat               | Vi kunde inte använda inskicket. Skäl: [short reason from the outcome marker, see 4.2]                                   |
| Väntar på en människa | Granskningen kunde inte avgöra inskicket på egen hand, så en människa behöver titta på det.                              |
| Dagens gräns nådd     | Vi har tagit emot många inskick i dag och granskar ditt i morgon.                                                        |

The page also links the public GitHub issue ("Se hela ärendet på GitHub. Du behöver inget konto för
att läsa det.").

Error texts in the Worker's responses:

> Något gick fel med säkerhetskontrollen. Ladda om sidan och försök igen.
>
> Du har skickat in många förslag på kort tid. Vänta en stund och försök igen.
>
> Vi tar inte emot fler inskick i dag. Försök igen i morgon.

No-JavaScript fallback on the form page:

> Formuläret behöver JavaScript. Har du ett GitHub-konto kan du skicka in direkt på GitHub i stället.

### 4.2 Architecture

```mermaid
sequenceDiagram
  participant V as Visitor (brutnaloften.se, GitHub Pages)
  participant W as Worker (inskick.brutnaloften.se)
  participant T as Turnstile siteverify
  participant Q as Durable Object (quotas)
  participant G as GitHub API (App token, issues:write)
  participant A as GitHub Actions (existing pipeline)
  V->>W: POST /submit {fields, turnstileToken}
  W->>T: verify token (secret, hostname, action)
  W->>Q: reserve: per-IP-hash and global daily quota
  W->>W: validate with the shared parser, render issue body
  W->>G: create issue (labels user-submission, web-submission)
  G-->>A: issues: opened (author = App bot)
  A->>A: process-submission.ts, PR, submission-review.yml (unchanged)
  W-->>V: {number, statusUrl}
  V->>W: GET /status/412 (later)
  W->>G: read issue, bot comments, linked PR (cached 60 s)
  W-->>V: {state, reasonCode}
```

**Hosting.** The site stays on GitHub Pages. The Worker runs on its own subdomain as a Workers
Custom Domain (for example `inskick.brutnaloften.se`). That needs the zone on Cloudflare, which it
already is, but does not require proxying the apex through Cloudflare, so GitHub Pages' own TLS and
DNS setup stay as they are. The form posts cross-origin; the Worker answers CORS only for
`https://brutnaloften.se`.

**Endpoints.**

- `POST /submit`: Turnstile check, quotas, validation, issue creation. Returns the issue number.
  Idempotent per Turnstile token (a token is single-use, so a double click cannot create two
  issues), plus a 10-minute duplicate check on the computed submission key.
- `GET /status/:number`: returns `{state, reasonCode, prUrl?, promiseUrl?}` for issues the App
  created and nothing else (it refuses any other issue number, so it is not a general GitHub
  proxy). Cached 60 seconds with the Cache API.
- Phase 3: `GET /document/:dokId` (title lookup, fixed `data.riksdagen.se` URL built from a
  validated id, no submitter-chosen host, so no SSRF surface), `POST /webhook` (GitHub App
  webhook for the email notice).

**The GitHub App.** A new App owned by the `brutnaloften` organisation, installed on this one
repository only, with Issues read and write plus the mandatory Metadata read. No Contents, no
Actions, no Pull requests. The Worker signs a short-lived JWT with the App's private key (RS256 via
WebCrypto) and exchanges it for an installation token (valid one hour, cached in memory). Issues
the App creates trigger workflows, unlike issues created with `GITHUB_TOKEN`.

Why an App and not a fine-grained PAT: a PAT acts as the owner's own account, so every web
submission would look as if the owner wrote it, and it expires. The App has its own `<name>[bot]`
login that no person can register (logins cannot contain `[bot]`), which is what makes the next
part work.

**How the pipeline changes.** Small and testable without Cloudflare:

1. **Shared issue-body contract.** Add `renderSubmissionIssueBody(submission)` next to
   `parseSubmissionIssue` in `tools/lib/submission/issue.ts`, producing exactly the Issue Form's
   `### <label>` layout. A round-trip test (render, then parse, gives the same submission) is the
   contract between Worker and pipeline. The Worker imports this module, so the validation rules
   (5 sources, 40–2000 character quote, 20 KiB body) live in one place. `issue.ts` uses
   `Buffer.byteLength`; switch it to `TextEncoder` so it runs in a Worker without `nodejs_compat`.
2. **Field-injection hardening in the renderer.** A value must never start a line with `###`
   (that would start a new field in the parser) or contain the confirmation marker or an HTML
   comment. The renderer collapses the quote to one line (check that `quoteFoundInText` is
   whitespace-insensitive, or keep line breaks and escape leading `#`), neutralises `@` mentions
   and `#123` references in Övrigt, and rejects control and bidi characters. Tests for each.
3. **`submission-intake.yml`** skips issues whose author is the web App (`user.type == 'Bot'` and
   `user.login == vars.SUBMISSION_WEB_BOT_LOGIN`): there is no checkbox to post, because the
   visitor confirmed on the site.
4. **`submission-process.yml`** gains a trigger on `issues: opened` for exactly that author plus
   the `web-submission` label. For this path, "the issue was created by the web App" replaces
   `isGenuineConfirmation`. Everything after that is unchanged: it re-fetches and re-parses the
   body, checks the caps and the 90-day memory, and runs `process-submission.ts`. The existing
   `issues: edited` path keeps its `sender == author` rule, and the App never edits an issue, so
   the two paths cannot be confused.
5. **Machine-readable outcome.** `tools/lib/submission/outcome.ts` adds a hidden marker such as
   `<!-- submission-outcome v1 state=reject reason=quote_not_found -->` to its comments, and
   `submission-review.yml` the same for its states. The status endpoint reads only these markers on
   comments by `github-actions[bot]` (normalising the `[bot]` spelling, see
   `docs/user-submissions.md` section 3) and maps the reason code to a fixed Swedish sentence. It
   never renders comment text, so a stranger's comment on a public issue cannot put text on our
   site.
6. **Docs:** `docs/user-submissions.md` gets a "Web submissions" section; the AGENTS.md command
   list gets the Worker's commands.

Comment-triggered re-review stays as it is; a web submitter simply does not use it.

**Outcome without email.** The receipt and status page above. The issue number is public anyway,
so the status link needs no secret. `localStorage` keeps the visitor's own numbers on their device.

**Outcome with email (optional, phase 3).** Only if the owner wants it (question 2):

- The address is never written to GitHub. The Worker stores `(issue number, address, created)` in
  D1, or KV with a TTL.
- The GitHub App subscribes to `issues` events and sends them to `POST /webhook` (signature checked
  with the webhook secret). On `closed` or `labeled needs-human-review` the Worker sends one fixed
  Swedish mail with the status link, then deletes the row. A Cron Trigger deletes any row older than
  60 days.
- The mail contains no submitter-written text, only our own wording, the promise title and the
  link, so the form cannot be used to send arbitrary content to a stranger. One mail per address per
  day at most.
- Sending: Cloudflare Email Service sends to arbitrary recipients only on Workers Paid (at least
  USD 5 a month; 3,000 mails a month included, then USD 0.35 per 1,000). On Workers Free it can
  send only to verified addresses in the account, which is useless here. The alternative is a
  third-party transactional mail API, which adds a processor and a DPA.

### 4.3 Spam and abuse protection

Layered, cheapest first. Every layer before issue creation costs nothing in model spend.

| Layer                    | What it does                                                                                                                                                      | Notes                                                                                                                                         |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Origin and CORS          | Only `https://brutnaloften.se` may call `POST /submit`                                                                                                            | Stops casual cross-site use; not a security boundary on its own                                                                               |
| Turnstile                | Managed widget, `action: "submit"`. The Worker calls siteverify and checks `success`, `hostname` and `action`. Tokens are valid 300 seconds and single-use.       | Free plan: unlimited challenges, 20 widgets                                                                                                   |
| Burst limit              | Workers rate-limit binding, keyed on an HMAC of the IP, for example 3 requests per 60 seconds                                                                     | Per Cloudflare location and approximate by design; fine for bursts. Confirm it is on the Free plan, otherwise do bursts in the Durable Object |
| Daily quotas             | One SQLite Durable Object holds exact counters: per IP-hash (for example 5 a day) and global (for example 20 issues a day). Reserve before creating the issue.    | Exact across locations, unlike KV. Counters reset daily; the HMAC salt rotates daily, so yesterday's hashes are useless                       |
| Validation               | The shared parser, plus: promise id must exist (checked against the built `lofter.json`), source id from the term's list, Riksdag-only document refs, size limits | Avoidable rejections never reach GitHub                                                                                                       |
| Duplicate check          | Same submission key within 10 minutes is refused; the pipeline's 90-day memory covers the rest                                                                    |                                                                                                                                               |
| Pipeline caps (existing) | `SUBMISSION_MAX_COST_USD` per run, `SUBMISSION_DAILY_MAX_COST_USD` per rolling 24 h, shared concurrency group                                                     | The real bound on model spend, independent of the Worker                                                                                      |
| Kill switch              | Worker variable `SUBMISSIONS_OPEN=false` makes `/submit` answer "stängt just nu"; the site shows the GitHub fallback                                              | Also: suspend the App installation, which instantly stops issue creation                                                                      |

Worst case if Turnstile is beaten at scale: the global quota caps GitHub issues at N a day, and
the existing daily cost cap caps model spend at `SUBMISSION_DAILY_MAX_COST_USD` regardless. If the
Worker's App key leaks: the attacker can create, edit and comment on issues in this one repository,
bypassing Turnstile and the Worker quotas, but still only up to the daily cost cap. They cannot push
code, open PRs, start workflows directly or forge the ledger, the 90-day memory or the confirmation
marker, because all of those count only `github-actions[bot]` comments. Rotate the key, or suspend
the installation, to stop it.

One trade-off to be aware of: web submissions are anonymous on GitHub (authored by the App), so
the owner can no longer block a specific GitHub user who abuses the form. The IP-hash quota is the
replacement, and it is weaker. Question 3 asks whether that is acceptable.

### 4.4 Prompt injection

Nothing changes on the model side, and that is deliberate:

- The Worker never calls a model and holds no Anthropic key, so injection text in a form field has
  no model to talk to at the front door.
- The fields reach the pipeline exactly as an Issue Form would deliver them, so the trust boundary
  from `docs/user-submissions.md` section 3 holds as is: models see fetched official text and the
  promise record, never submitter prose; the quote is only a deterministic locator; Övrigt never
  reaches a model; reviewers are blind.
- The new surface is the issue body the Worker renders. Section 4.2 item 2 closes field injection
  (a fake `### Löfte` heading, a fake confirmation marker, HTML comments that could forge
  `submission-key`/`submission-cost` markers; those are only counted on bot comments anyway).
- The status page shows only fixed Swedish sentences chosen by a reason code, never model output or
  comment text.

Red-team follow-up: extend the red-team set with Worker-specific cases (field injection through the
renderer, oversized multipart bodies, a replayed Turnstile token, a forged `Origin`).

### 4.5 Privacy and GDPR

What is processed, where, and for how long:

| Data                                                  | Where                                                                                     | Retention                                                               | Basis and notes                                                                                                                                      |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Submission fields (promise, documents, quote, Övrigt) | Public GitHub issue, and the PR if accepted                                               | As long as the repository exists; the owner can delete an issue         | Published at the submitter's explicit request (checkbox). Not personal data unless the visitor writes some into Övrigt; the form warns against that. |
| Submitter identity                                    | Nowhere. The issue is authored by the App                                                 | none                                                                    | Better than today, where the GitHub username is public                                                                                               |
| IP address                                            | Seen by the Worker in memory; an HMAC of it with a daily salt in the quota Durable Object | Hash useless after the daily salt rotation; counters deleted after 48 h | Legitimate interest: abuse prevention. The raw IP is never stored. Do not log it                                                                     |
| Turnstile signals                                     | Cloudflare, as Turnstile's operator                                                       | Cloudflare's terms                                                      | Name it on the privacy page; Turnstile sets no tracking cookies according to Cloudflare, which the owner should confirm before writing the page      |
| Request logs                                          | Cloudflare Workers observability, if turned on                                            | Plan dependent                                                          | Keep logging off for `/submit`, or log only status codes; never bodies or IPs                                                                        |
| Email address (phase 3 only)                          | D1 or KV in the owner's Cloudflare account                                                | Deleted when the notice is sent, at most 60 days                        | Consent; optional field; one use only                                                                                                                |
| `localStorage` list of own numbers                    | The visitor's browser                                                                     | Until they clear it                                                     | Strictly the visitor's own device; no consent banner needed for this, but mention it                                                                 |

Needed before launch: a short privacy page ("Integritet") that names the controller and a contact
address, lists the table above in plain Swedish, names Cloudflare and GitHub as the services
involved, and says how to have an issue removed. The site has no privacy page today. Removal on
request: the owner deletes or edits the issue (a repo admin can delete issues). A self-service
"Dra tillbaka" link with a secret token on the receipt is possible in phase 3 (question 6).

### 4.6 Costs and free-tier limits

Figures from Cloudflare's docs on 2026-12-25.

| Service            | Free plan                                                                                                  | Expected use                                                                                                                                                 |
| ------------------ | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Workers            | 100,000 requests a day, 10 ms CPU per request, 50 subrequests per request                                  | A handful of requests per submission plus status reads; far below. The JWT signing and JSON work fit in 10 ms CPU (fetch waiting time does not count as CPU) |
| Turnstile          | Unlimited challenges, 20 widgets, 10 hostnames per widget                                                  | One widget                                                                                                                                                   |
| Durable Objects    | Free plan: SQLite-backed only, 100,000 requests a day, 5 million rows read and 100,000 written a day, 5 GB | Two or three writes per submission                                                                                                                           |
| KV (if used)       | 100,000 reads and 1,000 writes a day, 1 GB                                                                 | Not needed in phase 2; the Cache API covers status caching                                                                                                   |
| D1 (phase 3 email) | 5 million rows read and 100,000 written a day, 5 GB                                                        | Negligible                                                                                                                                                   |
| Email Service      | Free plan sends only to verified addresses in the account                                                  | Arbitrary recipients need Workers Paid: USD 5 a month minimum, 3,000 mails included, then USD 0.35 per 1,000                                                 |
| GitHub             | Public repository: Actions minutes and the App are free                                                    | Unchanged                                                                                                                                                    |
| Models             | Existing caps: USD 2 per run, USD 10 per rolling day (repo variables)                                      | The only real running cost, and already bounded                                                                                                              |

So phases 1–2 cost nothing beyond today's model spend; email adds USD 5 a month with Cloudflare,
or a third-party plan.

### 4.7 Secrets and deployment

- Code in a new top-level `worker/` package (own `package.json`, `wrangler.jsonc`, vitest tests with
  a fake GitHub and a fake siteverify), importing the shared parser from `tools/lib/submission/`.
  CI runs its tests and typecheck next to the existing ones.
- Worker secrets, set with `wrangler secret put` or through the deploy workflow, never in git:
  `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` (PKCS#8; GitHub hands out PKCS#1, convert once with
  `openssl pkcs8 -topk8 -nocrypt`), `GITHUB_INSTALLATION_ID`, `TURNSTILE_SECRET`, `IP_HASH_KEY`,
  later `GITHUB_WEBHOOK_SECRET`. Plain variables: `SUBMISSIONS_OPEN`, quotas, allowed origin.
- The Turnstile site key is public and goes into the site build as a constant.
- Deploy: a `worker-deploy.yml` workflow on push to `main` touching `worker/`, using a Cloudflare
  API token scoped to "Workers Scripts: Edit" on this account only, stored as the repository secret
  `CLOUDFLARE_API_TOKEN` (plus `CLOUDFLARE_ACCOUNT_ID`). That job gets no other secret, in line with
  the step-level secret isolation the submission workflows use. The App private key is never a
  GitHub secret; it lives only in the Worker.
- Repository variable `SUBMISSION_WEB_BOT_LOGIN` (the App's `<slug>[bot]` login) for the workflows.

### 4.8 What the owner must set up by hand

Nothing here can be done from this repository; each step needs the owner's accounts.

1. **Cloudflare:** create the Turnstile widget (hostname `brutnaloften.se`, managed mode) and note
   the site key and secret; create a Cloudflare API token scoped to Workers Scripts: Edit; after the
   first deploy, attach the Custom Domain `inskick.brutnaloften.se` (or the chosen name) to the
   Worker.
2. **GitHub:** create the GitHub App under the organisation (permissions: Issues read/write,
   Metadata read; webhook off until phase 3), generate a private key, install it on
   `brutnaloften/hemsida` only, and note the App id and installation id. Create the labels
   `web-submission` (and confirm `user-submission` exists). Set repository variable
   `SUBMISSION_WEB_BOT_LOGIN`, repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
3. **Worker secrets:** `wrangler secret put` for the values in 4.7, or hand them to a one-off
   dispatch of the deploy workflow.
4. **Privacy page details:** the controller name and contact address to publish.
5. **Phase 3 only:** decide on email, upgrade to Workers Paid or pick a provider, and enable the
   App webhook.

### 4.9 The reply link (owner decision on `hemsida-pbqx`)

The receipt carries a secret link, so the submitter can follow up without an account, an email
address or a database of people:

- **The token** is 256 random bits, returned once by `POST /submit`. The site keeps it only in the
  URL fragment and sends it only in `POST` bodies, so it reaches no access log. The Worker stores
  only a hash of it (with the issue numbers and counters, for 365 days), never logs it and never
  writes it to GitHub. Losing it leaves the public, read-only status by number.
- **View:** the latest issue's state and reason code, and which actions are possible.
- **Reply with more documents:** for an evidence submission the pipeline rejected, at most twice.
  A reply files a new App-authored issue with the new document list for the same promise, so it
  runs the whole pipeline again, inside the existing per-run and daily cost caps and the 90-day
  memory. It is deliberately not a comment: comments by the App stay untrusted data and trigger
  nothing (`docs/user-submissions.md` section 10, "Room for submitter replies"), so the trust rules
  need no change and no new trigger exists. The new issue's first line links the earlier one.
- **Retry** (`hemsida-aco0`): a submission deferred by the daily budget can be filed again from
  12 hours after the budget comment, at most twice; the deferred issue is closed so it cannot run
  twice.
- **Withdraw:** only if the pipeline has never reported a PR for the issue (no trusted `proposal`
  marker ever, not just in the latest one), the Worker replaces the text of every issue of the
  submission with a fixed notice and closes them. Withdrawing after a PR exists needs the review
  workflow to refuse the merge first, which is a separate bead (`hemsida-3oja`). Replies and retries
  follow the same rule.

GDPR: the link needs no account and no address, but what the Worker stores is pseudonymous
personal data, not anonymous: the keyed IP hashes and the token hash, mapped to the person's own
issue numbers, can be tied back to them by the controller. Retention is at most three days for the IP
hashes and 365 days for the reply records. Withdrawal hides the text on the issue and closes it; it does not erase every copy. GitHub keeps the issue's edit history (visible to anyone who can read the repository), which the owner can delete on request. Copies already made cannot be recalled: the `issues: opened` notification emails GitHub sent to watchers, public mirrors of GitHub's event stream (GH Archive and similar) that recorded the original body, and any pipeline comment, PR body or cached page that quoted it. The privacy page must say this plainly rather than promise erasure.

## 5. Phased plan

Each phase is one or more beads with its own PR; phase 2 does not go live until the owner says so.

1. **Pipeline contract (repo only, no Cloudflare).** `renderSubmissionIssueBody` with round-trip and
   field-injection tests; `TextEncoder` instead of `Buffer`; the web-App path in
   `submission-intake.yml` and `submission-process.yml` behind `SUBMISSION_WEB_BOT_LOGIN` (unset
   means the path is inert); outcome markers in `outcome.ts` and `submission-review.yml`; workflow
   tests in the style of `tools/submission-*.workflow.test.ts`. Can merge before anything else
   exists.
2. **Worker MVP and site forms.** `worker/` with `/submit` and `/status`, Turnstile, burst limit,
   Durable Object quotas, kill switch, deploy workflow; site: forms on the promise page and
   `/skicka-in/`, check-and-send step, receipt, `/inskick/` status page, privacy page, new
   `om-metoden` text, all behind a build-time flag so the GitHub links stay until launch. Then the
   owner's setup (4.8), a test submission against a scratch label, and launch by flipping the flag.
   Copy goes through `copy-reviewer`. Works in shadow mode: accepted web submissions wait for a
   manual merge, and the status page says "Förslag finns" meanwhile.
3. **Polish (each optional).** Document-title lookup, the "Dra tillbaka" link, email notice via the
   App webhook, a red-team pass on the Worker.
4. **Afterwards.** Retire the "Du behöver ett konto" notice everywhere; keep the GitHub form as the
   documented secondary route.

## 6. Open questions for the owner

1. **Subdomain and processor.** Is `inskick.brutnaloften.se` a good name, and is Cloudflare
   acceptable as the processor for Turnstile and the Worker (check that Cloudflare's customer DPA
   covers this use)?
2. **Email.** Start without it (receipt plus status page), as recommended? If you want it later:
   Workers Paid at USD 5 a month with Cloudflare Email Service, or a third-party sender?
3. **Anonymity.** Web submissions are authored by the App, so you can no longer block an abusive
   GitHub user, only rely on IP-hash quotas and the caps. Acceptable?
4. **Quotas.** Suggested: 20 web-created issues a day in total, 5 a day and 3 a minute per IP-hash.
   Different numbers?
5. **Övrigt.** Keep it (public, 500 characters, human-only), or drop it from the web form to avoid
   personal data in public issues?
6. **Withdrawal.** Is a self-service "Dra tillbaka" link worth building, or is "write to us" enough?
7. **Privacy page.** Which name and contact address should it publish as controller?
8. **Order versus go-live.** Launch the web flow while `SUBMISSION_AUTO_MERGE` is still shadow
   (each accepted submission then waits for your manual merge), or only after `hemsida-fngu.15`?
9. **GitHub route.** Keep the Issue Form as a secondary route (recommended), or remove it once the
   web flow works?

## Sources

Checked 2026-12-25; product pages only, no account used.

- Workers limits: <https://developers.cloudflare.com/workers/platform/limits/>
- Workers pricing: <https://developers.cloudflare.com/workers/platform/pricing/>
- Workers rate-limit binding: <https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/>
- Durable Objects pricing: <https://developers.cloudflare.com/durable-objects/platform/pricing/>
- KV limits: <https://developers.cloudflare.com/kv/platform/limits/>
- D1 limits and pricing: <https://developers.cloudflare.com/d1/platform/limits/>,
  <https://developers.cloudflare.com/d1/platform/pricing/>
- Turnstile plans: <https://developers.cloudflare.com/turnstile/plans/>
- Turnstile server-side validation: <https://developers.cloudflare.com/turnstile/get-started/server-side-validation/>
- Email Service pricing: <https://developers.cloudflare.com/email-service/platform/pricing/>, and
  the changelog entry of 2026-11-24 on sending from Workers Free:
  <https://developers.cloudflare.com/changelog/post/2026-11-24-email-sending-workers-free/>
- GitHub, which tokens trigger workflows: <https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow>
