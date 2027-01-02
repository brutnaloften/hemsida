# Agent Instructions

Shared project instructions for Claude Code (via `CLAUDE.md`, which imports this file), Codex, Cursor and other agents. Edit them here, outside the bd-managed blocks (`bd` rewrites those).

## Project

Brutna Löften — a Swedish-language static site that tracks political promises. Built with Astro, deployed to GitHub Pages on push to `main`.

**Direction (in transition):** promises are collected once per term from a fixed source (starting with Tidöavtalet, 2022–2026), then tracked against official Riksdag documents from data.riksdagen.se. Each promise gets an objective evidence timeline (dir, SOU, prop, bet/votering, SFS) plus a verdict with written reasoning. Claude (the model) finds the evidence and sets the verdicts; there is no human review step, so every verdict states its reasoning and cites its evidence. Data stays as files in git so every verdict change goes through a PR that can be inspected and reverted. The old news-discovery pipeline is being retired.

## Roadmap

The roadmap lives in beads as epics with child tasks and dependencies. `bd list --type epic` shows the epics, `bd ready` shows what can be started. Current order: cleanup → data model v2 → Tidö promises → Riksdag integration → website → 2026–2030 term → budget → later epics.

## Commands

- `pnpm dev` — dev server at localhost:4321
- `pnpm build` — production build (output: `dist/`)
- `pnpm preview` — preview production build
- `pnpm fmt` — format all files with oxfmt
- `pnpm fmt:check` — check formatting without writing (for CI)
- `pnpm test` — run unit tests with vitest (also runs `tools/**/*.test.ts`, so run `pnpm install` in `tools/` too; the run prints a hint if it is missing)
- `pnpm score <config>` — declarative scoring run (`--dry-run` first)
- `pnpm link-pairs <tools/link-configs/x.json>` — judge candidate promise/document pairs with a model of your choice (`--dry-run` first; `docs/link-harness.md`)
- `pnpm typecheck` — `astro sync && tsc --noEmit` for the site (CI also runs it in `tools/`)
- `node --experimental-strip-types tools/ingest-sfs.ts [--term T] [--dry-run]` — build the prop -> SFS index in `tools/out/sfs-store/<term>.json` from the SFS register (1 request/s, cached; `docs/riksdag-api.md`); ends by warning about laws whose deciding betänkande treats none of the cited propositions, which `node --experimental-strip-types tools/check-sfs-bets.ts [--term T] [--no-corrections]` prints offline (`docs/data-model.md`, "Wrong Förarbeten")
- `node --experimental-strip-types tools/build-decisions.ts [--term T[,T]] [--check] [--dry-run] [--root <dir>] [--out-dir <tools/out>]` — write one facts file per decided betänkande to `src/data/<term>/decisions/` from the cached XML and the SFS stores; offline, no model, never deletes a file and keeps laws when an SFS store is missing; `--check` exits 1 when a file differs from the caches (`docs/data-model.md`, "Decision files")
- `node --experimental-strip-types tools/ingest-chamber-votes.ts [--term T[,T]] [--offline] [--dry-run] [--root <dir>] [--out-dir <tools/out>]` — write one decision file per prime minister vote and declaration of no confidence from the protocols and vote rows at data.riksdagen.se (1 request/s, cached, no model; CI runs it in the weekly pipeline; `docs/data-model.md`, "Chamber votes")
- `node --experimental-strip-types tools/reverse-check.ts [--dry-run] [--prune] [--term T] [--ids <decision,...>] [--judge claude|api|fake] [--max-cost <usd>]` — judge each contested decision with no linked promise against its 8 closest promises before the site may say it has none; applies what it finds and records the rest in `src/data/<term>/decisions-checked-unlinked.json`; step 9f of the incremental pipeline (`docs/data-model.md`, "Decisions checked for a missing link")
- `node --experimental-strip-types tools/refresh-repeals.ts [--limit N] [--offline] [--dry-run] [--root <dir>] [--cache <dir>]` — write the repeal date of each law's base act into the decision files of all terms from the SFS register pages (1 request/s, 400 acts a run, longest unchecked first; `--offline` reads cached pages and never removes a date; CI runs it in the weekly pipeline; no model; `docs/data-model.md`, "Later decisions and repealed acts")
- `node --experimental-strip-types tools/ingest-motions.ts [--term T[,T]] [--since D] [--max-requests N] [--offline] [--match-only] [--dry-run] [--root <dir>] [--out-dir <tools/out>]` — write one facts file per party or committee motion that is promise evidence or was answered in a point with a vote to `src/data/<term>/motions/` (data.riksdagen.se, 1 request/s, cached in `tools/out/motions`; runs without a cache, never deletes a file; no model; also ties each yrkande to its committee point from the cached betänkande, and `--match-only` does just that offline; `docs/data-model.md`, "Motions")
- `node --experimental-strip-types tools/write-decision-analysis.ts [--ids <id,...> | --ids-file f.json] [--stale] [--limit N] [--force] [--judge claude|api|fake] [--ci-api-billing] [--max-cost <usd>] [--dry-run]` — the Analys of decisions linked to a promise (what it means, promises against votes, what the opposition wants) into `decision-texts/<id>.json`: one Opus writing call and one Opus check against the whole betänkande and proposition per decision, plus code checks, a failing paragraph is left out; on the local Claude login by default; the weekly pipeline writes them only when `DECISION_ANALYSIS_AUTO` is on (off by default): touched and out-of-date ones, last (`docs/data-model.md`, "Decision texts")
- `node --experimental-strip-types tools/build-places.ts [--offline] [--dry-run] [--root <dir>]` — write the region and kommun records in `src/data/places/` from SCB, Valmyndigheten and SKR plus `tools/places-config.json`; by hand after an election or change of government, no model (`docs/data-model.md`, "Place records")
- `node --experimental-strip-types tools/ingest-statistics.ts [--only <id>] [--refresh] [--dry-run]` — fetch the SCB series listed in `tools/statistics-configs/<term>.json` (PxWebApi v2, 350 ms apart, cached in `tools/out/statistics-cache`) into `src/data/<term>/statistics/<id>.json` and record freshness; a rerun with unchanged data is a no-op, a data refresh needs `--refresh` (`docs/outcome-promises.md`, "Statistics ingest")
- `node --experimental-strip-types tools/term-end-sweep.ts [--term T] [--date D] [--apply]` — term-end sweep (`expired`): by default a dry run that writes `tools/out/term-end-sweep-<term>.{md,json}` and changes no promise; `--apply` writes the verdicts and is run only after the report has been reviewed, and refuses while a legislative promise it would expire has an unjudged outside-law candidate (`docs/data-model.md`, "Term-end sweep tool")
- `node --experimental-strip-types tools/check-invariants.ts [--today D] [--out report.md] [--json f.json] [--limit N] [--out-dir <tools/out>] [--write-judged-none]` — report-only checks over every promise of every term: finished-term 'Pågår' with no stated reason, a linked bill's law missing from the promise (needs `tools/out/sfs-store`), 'Inte bedömt' with documents, near-identical promises with different verdicts; runs in CI (job summary) and weekly (`invariants.yml`, one `invariant-report` issue); findings become beads, triaged false positives go in `tools/invariant-exceptions.json` keyed by finding key with a reason, and each new class of problem the owner reports adds a rule to `tools/lib/invariants.ts`
- `node --experimental-strip-types tools/fill-votes.ts [--id-prefix tido-] [--dry-run]` — fill party votes (sakfråga) on `bet` evidence from the Riksdag open data; ambiguous points are reported, not guessed (`docs/data-model.md`, "Votes on bet evidence")
- `node --experimental-strip-types tools/audit-chamber-overrides.ts [--term T] [--id-prefix P] [--out f.json] [--pairs-out pairs.json]` — offline screen of `full`/`partial` bet evidence on betänkanden where the chamber did not follow the committee (a reservation won, part of a bill sent back as vilande); `--pairs-out` writes them for a `link-pairs` re-judgement (`docs/riksdag-linking.md`, "Betänkanden where the chamber did not follow the committee")
- `node --experimental-strip-types tools/audit-absence-claims.ts [--term T,T] [--id-prefix tido-] [--sfs-notes] [--out f.json]` — check every "nämns inte / saknas" sentence in AI reasoning (with `--sfs-notes` also in SFS evidence notes) against the cited documents' full text with a model (`docs/riksdag-linking.md`)
- `node --experimental-strip-types tools/fetch-sfs-text.ts [--term T] [--scope budget|unlinked|all-outside] [--python path] [--dry-run]` — fetch the law's own text from svenskforfattningssamling.se for laws no linked proposition reaches (budget-bill laws, laws of unlinked propositions; 1 request/s, cached in `tools/out/sfs-text`), for `judge-sfs --outside-laws <scope>` and `apply-links --reopen-expired` (`docs/riksdag-linking.md`, "Laws outside linked propositions")
- `node --experimental-strip-types tools/dir-candidates.ts [--term T] [--per 6] [--label dir-pass] [--screen <link run> --label dir-pass-screened] [--dry-run]` — propose every kommittédirektiv of the term to the inquiry promises that are not fulfilled, by rare keywords in the directive's full text, as `found_by` labels in the candidate files for `link-pairs` (Haiku screen, then Sonnet on the pairs it kept) and `apply-links --incremental --reopen-expired`; prints a recall check against the directives already linked (`docs/riksdag-linking.md`, "Directive pass for inquiry promises")
- `node --experimental-strip-types tools/write-analysis.ts --ids <id,...> | --ids-file f.json [--term T] [--sections meaning,perspectives,effects,ideology,progress] [--model M] [--screen-model M] [--judge claude|api|fake] [--ci-api-billing] [--concurrency 3] [--force] [--stale-only] [--max-cost 10] [--dry-run] [--prompts-dir <dir>] [--summary-out f.json] [--root <dir>] [--offline] [--notes-only]` — write the optional `analysis` (Analys page) and `progress` (Klart / Återstår) fields of promises on the local Claude login (or, in the incremental pipeline, the billed `api` judge) from each promise's own source page and evidence documents, every answer checked (quotes verbatim, figures in the cited documents, starting-point rule), perspective sides and effects items (measured by `tools/eval-stretch-screen.ts`) and ideology readings (`tools/eval-ideology-screen.ts`) also by second model calls (Sonnet) that drop stretched ones; a tradition without a reading may get a screened note that it is divided (`--notes-only` adds just those); skips fields whose `basis` is current unless `--force`; `--max-cost` (default 10 USD, SDK-reported) is an overall cap per run, checked before every call; writes a cost report (`docs/data-model.md`, "Progress lists and analysis"; `docs/design/analys-page.md`)
- `node --experimental-strip-types tools/eval-stretch-screen.ts [--judge claude|fake] [--model M] [--split tune|held] [--max-cost <usd>] [--concurrency N] [--out <report.json>]` — runs the real perspective/effects stretch screen over the labelled sides and items of PR #603 (`tools/stretch-screen-eval/`) and reports how many stretched and good ones it keeps (`hemsida-lhcx`)
- `node --experimental-strip-types tools/match-promises.ts [--full] [--judge claude|api|fake] [--ci-api-billing] [--max-cost <usd>] [--dry-run]` — match new and changed manifesto promises across election years, on the local Claude login by default; CI runs this and `check-recurrences.ts` weekly (`promise-matching.yml`, billed, one PR; `docs/promise-threads.md`, "In CI")
- `node --experimental-strip-types tools/write-card-analysis.ts [--ids <id,...> | --ids-file f.json] [--stale-only] [--feedback f.json] [--recheck] [--judge claude|api|fake] [--ci-api-billing] [--max-cost <usd>] [--docs-dir <dir>] [--fetch-docs] [--dry-run]` — headline and running text for the "Lovat förut" cards, written by Opus, checked sentence by sentence by Sonnet (`--check-model`), both reading every agreement whole; `--recheck` checks the committed texts and rewrites what fails; CI writes new and changed ones in `promise-matching.yml` (`docs/promise-threads.md`, "Card texts")
- `node --experimental-strip-types tools/judge-sfs.ts [--name <run>] [--id-prefix tido-] [--outside-laws <scope> | --related-laws] [--dry-run]` — judge how much of a legislative promise each enacted law delivers (full/partial/weaker/none) with a model of your choice through the local Claude login; cached, `--max-cost` is an overall cap per run; `--related-laws` judges laws of a promise's own betänkanden/propositions and of sibling promises, which the term-end sweep requires (`docs/riksdag-linking.md`, "The SFS step end to end")
- `node --experimental-strip-types tools/check-recurrences.ts [--judge claude|api|fake] [--ci-api-billing] [--model M] [--max-cost <usd>] [--concurrency N] [--dry-run]` — second, stricter yes/no check of the `same` pairs in `src/data/promise-threads.json` that have no committed answer, on the local Claude login by default, cached; writes `src/data/promised-before.json`, the only pairs the "Lovat förut" card shows (`docs/promise-threads.md`, "The second check")
- `node --experimental-strip-types tools/judge-contrary.ts [--term T] [--ids-file f.json | --all] [--base-ref origin/main] [--judge api|claude|fake] [--model claude-opus-5-5] [--max-cost <usd>] [--ci-api-billing] [--votes-file f.json | --no-votes] [--dry-run]` — contrary-decision check (`hemsida-fu6g`): tests the bet/sfs decisions linked to a promise against the same parties' other promises on the topic with a stricter judge and sets `broken` only for the party's explicit contrary act that passes a deterministic gate; step 8b of the incremental pipeline (`docs/riksdag-linking.md`, "Contrary decisions and broken promises")
- `node --experimental-strip-types tools/riksdag-incremental.ts [--term T] [--max-cost <usd>] [--analysis-max-cost <usd>] [--ci-api-billing] [--dry-run] [--skip-cache-restore] [--fake] [--root <dir>]` — CI's single-job incremental pipeline (ingest, fetch text, Jev score, API-billed link/SFS judge, evidence/verdicts, reasoning, then Klart / Återstår lists for touched current-term promises and stale analyses under their own cap), one PR per run; `--dry-run` only prints the plan (no network, no credential, no file change); `--fake --root <scratch repo>` is the fully offline smoke mode (`.github/workflows/riksdag-incremental.yml`, weekly schedule and `workflow_dispatch`; `docs/riksdag-linking.md`, "CI: the incremental pipeline")
- `node --experimental-strip-types tools/review-data-pr.ts --base-ref <ref> [--head-ref HEAD] [--term T] [--judge api|claude|fake] [--model M] [--max-cost <usd>] [--ci-api-billing] [--out <report.json>] [--markdown-out <comment.md>] [--summary-out <file>] [--dry-run] [--root <dir>] [--concurrency N] [--apply --pr-head-sha <sha> [--shadow] [--no-push] [--escalate-fraction F] [--max-rounds N] [--outcome-out <file>] [--outcome-markdown-out <file>] [--pr-body-file <path>] [--retry-mode off|shadow|on] [--retry-max-cost <usd>] [--max-retries N] [--relabel-model M] [--reasoning-model M]]` — judges every changed promise file of a riksdag-incremental PR against `docs/data-model.md`'s verdict rules under a budget cap; without `--apply` it only writes a JSON report and a rendered PR-comment body (never reverts/commits/pushes); `--apply` runs the review -> decide -> revert-and-reloop loop and writes a `merge`/`revert_and_continue`/`escalate` outcome, `--shadow` computing the same loop on a throwaway branch without ever pushing or merging (epic `hemsida-bss6`, `tools/lib/data-review/`; `docs/riksdag-linking.md`, "CI: automated data review and merge"); `--retry-mode` (default `off`, required `--retry-max-cost` outside `off`) runs the bounded re-grounding attempt loop on round 1's revert-eligible files before falling back to a plain revert — `shadow` computes it without ever changing the commit, `on` commits an accepted candidate (epic `hemsida-rbfg`, `docs/riksdag-linking.md`, "Re-grounding a rejected promotion")
- `node --experimental-strip-types tools/eval-data-review.ts [--judge claude|fake] [--model M] [--max-cost <usd>] [--concurrency N] [--out-dir <dir>] [--fixture <dir>] [--cache-dir <dir>]` — runs the real data-PR review core offline against the frozen PR #326 fixture (`tools/data-review-eval/pr326/`) and scores it against that PR's own review history (recall, false positives, cost); `hemsida-bss6.4`, `tools/data-review-eval/pr326/README.md`
- `node --experimental-strip-types tools/cache-archive.ts <pack|publish|fetch|list> <riksdag-text|score-cache|link-cache>` — share the gitignored caches as GitHub Release archives (needs `gh`, `tar`, `zstd`; see `docs/cache-sharing.md`)
- `node --experimental-strip-types tools/import-document-text.ts <file.pdf | url> <dok_id> [--python path] [--out-dir tools/out/document-text]` — text for an evidence document that data.riksdagen.se has none for (an SOU only on regeringen.se: a PDF, its URL, or the page linking to it), as `<h2>`/`<p>` HTML that `tools/write-analysis.ts` reads with `--doc-text-dir`; write-analysis skips a promise whose evidence has no text (`skipped_missing_text`) unless `--allow-missing-text` (needs python3 with pypdf)
- `node --experimental-strip-types tools/extract-pdf-text.ts <file.pdf> <source-id> [--python path]` — manifesto PDF to normalised per-page text in `tools/out/<source-id>.txt` without poppler (needs python3 with pypdf; `docs/manifesto-extraction.md`, "Extracting the page text")
- `cd worker && pnpm install && pnpm typecheck && pnpm build` — the web-submission Cloudflare Worker (epic `hemsida-fngu`, `docs/design/submission-flow.md`): type check against the Workers types and a wrangler dry-run bundle, no account needed; its tests run in the root `pnpm test`; deployed only by `worker-deploy.yml`, which is inert until the owner's Cloudflare secrets exist (`worker/README.md`: API, privacy, owner setup)
- `node --experimental-strip-types tools/ingest-local.ts (--place <level>/<slug>... | --all) [--term T] [--scheduled] [--offline] [--recheck] [--allow-removal] [--dry-run] [--root <dir>] [--report <f.json>] [--python path]` — write one file per held council meeting to `src/data/<term>/local/<level>/<slug>/meetings/` from the place's minutes (through the adapters in `tools/lib/local/adapters/`; code first; with `--judge claude|api` and `--max-cost`, Haiku reads only the outcomes code left unread; never deletes a file; a rerun with nothing new is a no-op; `--all` and `--scheduled` take only hand-checked places (`handChecked` in the source config) without `ask-first` hosts; needs python3 with pypdf; CI runs it weekly, one PR labelled `local-ingest` (`local-ingest.yml`); `docs/local-ingest.md`, "Ingest")
- `node --experimental-strip-types tools/local-reachability.ts` — GET robots.txt once per host in `tools/local-sources/` and print the status; run on a GitHub runner by `local-reachability.yml` (dispatch only). Every request to a council site goes through `tools/lib/local/fetch.ts` (robots.txt, 1 request/s, per-host schedule, never list, no retries; `docs/local-ingest.md`)
- `node tools/check-mobile-overflow.mjs [--width 320] [--sample N] [--base http://localhost:4321]` — fail if any built page scrolls horizontally on a phone or the AI-tag popup does not open inside the viewport (needs `pnpm preview` running and Playwright, which is not a repo dependency; manual check, not in CI)
- `node --experimental-strip-types tools/process-submission.ts --issue-file <issue.json> [--judge api|claude|fake] [--model <reviewer>] [--draft-model <drafter>] [--max-cost <usd>] [--ci-api-billing] [--outcome-out f.json] [--comment-out f.md] [--pr-body-out f.md] [--dry-run] [--root <dir>] [--fake] [--revise --pr-comment-file <path>]` — the confirmed-user-submission orchestrator (epic `hemsida-fngu`): parse → cheap no-spend pre-checks → resolve sources → draft (evidence relabel or new-promise draft) → separate blind reviewer → `open_pr`/`reject`/`budget_exceeded`/`error`/`no_change`/`revised`; never touches git/`gh` itself (the calling workflow does), so fully testable with `--dry-run`/`--fake --root <scratch dir>`; `docs/user-submissions.md`
- `node --experimental-strip-types tools/eval-submissions.ts [--judge claude|fake] [--model M] [--draft-model M] [--max-cost <usd>] [--concurrency N] [--cases-dir <dir>] [--out-dir <dir>]` — runs the real `processSubmission` orchestrator offline against the frozen fixtures under `tools/submission-eval/cases/` and scores the result, the evidence the go-live decision `hemsida-fngu.15` needs; zero network calls under either judge kind; `tools/submission-eval/README.md`, `docs/user-submissions.md`

oxfmt runs on staged files in the pre-commit hook (lint-staged).

**Git hooks:** husky owns `core.hooksPath` (set by `pnpm install`). Each husky hook in `.husky/` also calls `bd hooks run <hook>`. Don't run `bd hooks install` — it repoints `core.hooksPath` and bypasses husky.

## Architecture

**Astro (static) + React islands:** Pages are Astro components (`src/pages/`), laid out with `src/layouts/Layout.astro` (includes Navbar, Footer, global CSS). Interactive parts use React via `client:load`.

**Data flow:** Political promises live as individual JSON files in `src/data/<term>/promises/`, e.g. `src/data/2022-2026/promises/` (one file per promise, e.g. `kd-miljardinvesteringar-infrastruktur.json`). These are loaded as an Astro content collection via `src/content.config.ts` (glob loader, Zod-validated schema). Pages query with `getCollection("promises")` and pass data as props to React components.

**Data model v2 (in progress, epic `hemsida-bzj`):** data is grouped by term (`src/data/2022-2026/promises/`) with a `sources` collection for origin documents (`src/data/sources/`), evidence references inside each promise file, and one shared Zod schema in `src/schema/promise.ts` (tested in `promise.test.ts`), imported by the site and re-exported to tooling via `tools/lib/schema.ts`. Data model decisions are in `docs/data-model.md`. The promise files are still v1 shape (`legacyPromiseSchema`) until `hemsida-bzj.5` migrates them.

**Tooling:** `tools/` is a separate pnpm package (own `package.json`, run with `node --experimental-strip-types`, type-check with `pnpm typecheck` inside `tools/`). `tools/lib/` holds infrastructure kept from the retired news-discovery pipeline: `claude.ts` (`createClient`, `loggedParse`, `isTransientApiError`), `resume.ts` (resumable per-item runs that skip transient API errors), `pr.ts` (git helpers for building a PR from a tool run, plus an `openPrPerChange` helper for the narrower case of one PR per independent change, `execFileSync` for git) and `json.ts` (Zod-schema-as-single-source pattern, JSON I/O). Scoring runs go through `pnpm score <tools/score-configs/x.json>` (`tools/lib/score/`, dry-run first; see `docs/scoring-harness.md`). Scorer kinds: `jev` (default, the only one CI uses, needs `JEV_TOKEN`), `claude` (Haiku/Sonnet through the Claude Agent SDK on a local subscription login; refuses to run with `ANTHROPIC_API_KEY` set; slow and token-heavy, rate-limited per account) and the offline `fake`.

**Inquiry promises:** a `type: inquiry` promise is `fulfilled` once its kommittédirektiv exists (a `dir` evidence entry judged `match` at high confidence); a later SOU is evidence only and never blocks it. `checkVerdictEvidence` requires `dir` instead of `sfs` for them (`docs/data-model.md`, "Inquiry promises").

**Pages and search:** page bodies live in `src/components/pages/` (Start, Partier, Parti, Löften, Överenskommelse), routed under `src/pages/[term]/`; the old unscoped URLs are `Redirect.astro` stubs. **Search:** `src/pages/search.astro` redirects to the default term's Löften page. `src/components/pages/LofterPage.astro` builds the rows and hydrates `LofterList.tsx` as a React island: uFuzzy fuzzy search plus party, assessment, agreement-outcome and area filters and a sort control, with filter and sort state in the URL query string (`src/lib/lofter-filter.ts`, tested). The list row is `src/components/PromiseRow.tsx`, shared with the party page's `PartyList.tsx`.

**Share cards:** each promise page's `og:image` is a PNG at `og/<id>.png`, rendered at build time (`src/pages/og/[id].png.ts`, `src/lib/share-card.ts`; satori plus sharp, fonts from `@fontsource`, verdict colours read from `globals.css`).

**UI components:** `src/components/ui/` contains shadcn/ui-style primitives (Badge, Input) and the domain components `VerdictBadge`, `AgreementBadge`, `PartyChip`, `TimelineMarker`, `VoteBadge` and `AiTag` (verdict and agreement colours are CSS variables in `globals.css`, contrast-tested in `src/lib/contrast.test.ts`), using Tailwind CSS v4 with CSS-variable-based theming (`src/styles/globals.css`). Dark mode is class-based: a `.dark` class on `<html>` (set by an inline script in `Layout.astro` from `localStorage` or `prefers-color-scheme`) toggles it via `@custom-variant dark` in `globals.css`.

**Layout rules:** before adding or changing a list row, card or vote display, follow `docs/design/layout-rules.md`.

**Path aliases:** `@/*` maps to `./src/*` (configured in tsconfig.json).

**Riksdag linking and cache sharing:** the end-to-end flow from ingest through keyword candidates, the hand-labelled eval set and exhaustive scoring to model-set evidence and verdicts (laws from the SFS register, ingest-sfs then judge-sfs, are what allow `fulfilled` and `partially_fulfilled`; an issued law counts even if it is not yet in force), with each tool, artifact and scorer result, is in `docs/riksdag-linking.md`. `tools/out/riksdag-text` (2.5 GB) and `tools/out/score-cache` are gitignored but shared as `tar.zst` GitHub Release assets tagged `cache-<name>-<date>`, each with a `cache-manifest.json` whose Zod schema (`tools/lib/cache-archive.ts`) is the single source of truth: archive hash, file list, optional `base` snapshot for deltas, and coverage (for `riksdag-text` the document-date watermark; for `score-cache` the scoring runs, scorer, model and template version). Scorer `kind` and `model` are part of every score-cache key. Details and legal note in `docs/cache-sharing.md`.

**User submissions (epic `hemsida-fngu`):** a visitor proposes new evidence for an existing promise, or a brand new promise, through a GitHub Issue Form (`.github/ISSUE_TEMPLATE/submit-promise-or-evidence.yml`) rather than only via the automated Riksdag pipeline. `submission-intake.yml` validates the issue and gates it behind a confirmation checkbox on the submitter's own issue body; `submission-process.yml` reacts to the confirming edit, enforces per-submission/daily cost caps and a 90-day resubmission memory, and runs `tools/process-submission.ts` (drafter + a separate blind reviewer, reusing the riksdag-incremental pipeline's roles for evidence) to open a labelled `user-submission` PR or post a Swedish rejection; `submission-review.yml` runs an independent second review pass, supports comment-triggered re-review, and — once go-live, see the merge-policy exception below — merges the PR itself. Full flow, trust boundary and local run commands in `docs/user-submissions.md`. The account-free web front door is a Cloudflare Worker in `worker/` (Turnstile, Durable Object quotas, a GitHub App that only writes issues, a secret reply link for follow-ups that files new issues rather than comments); `worker/README.md`. A web front end without a GitHub account is designed in `docs/design/submission-flow.md`; its pipeline contract (`renderSubmissionIssueBody`, the web-App `issues: opened` path behind `vars.SUBMISSION_WEB_BOT_LOGIN`, inert while unset, and the `submission-outcome` markers) is `docs/user-submissions.md` section 10. The site side (forms on the promise page and `/skicka-in/`, receipt, `/inskick/` status and reply page, `/integritet/`) sits behind `WEB_SUBMISSIONS_ENABLED` in `src/lib/web-submission-config.mjs` (on; the Worker's kill switch is `SUBMISSIONS_OPEN` in `worker/wrangler.jsonc`); `docs/user-submissions.md` section 12.

**CI:** `.github/workflows/ci.yml` runs build, typecheck, `fmt:check` and tests for the site, then typecheck for `tools/`. `deploy.yml` publishes to GitHub Pages on push to `main`.

## Package manager

pnpm (pinned via `packageManager` field in package.json).

## Development workflow

- **Work comes from beads.** Pick from `bd ready` and claim with `bd update <id> --claim` before starting. One bead = one branch = one PR. File follow-up work you discover as new beads (`--deps discovered-from:<id>`).
- **Branches:** never commit to `main`. Name branches `<type>/<bead-id>-<slug>`, e.g. `feat/hemsida-bzj.2-shared-schema`. An exception: a data refresh by the `/refresh-data` skill uses `chore/data-<dataset-id>-<yyyy-mm>`.
- **Commits:** Conventional Commits (`feat(scope): …`, `fix`, `chore`, `docs`, `refactor`, `test`, `ci`). The bead ID goes in the PR body, not in commit messages.
- **PRs:** Claude owns PRs end to end — opens them, keeps CI green, and fixes review findings. The user does not review. PR body: bead ID, what changed, how it was verified. No Claude attribution line or session link in PR bodies.
- **Merging:** do not merge to `main` unless the user has said to work independently on multiple tasks. In that mode, squash-merge once CI is green and review is clean, then move on to the next ready bead.
- **Merge-policy exception: automated data-PR review and merge (epic `hemsida-bss6`).** Once the repository variable `DATA_REVIEW_AUTO_MERGE` is `true` (a deliberate go-live decision, `hemsida-bss6.11`), the `riksdag-review.yml` CI workflow's OWN autonomous merge path — squash-merging a `riksdag-incremental` PR (and only that: labelled `riksdag-incremental`, from this repo, on branch `data/riksdag-incremental-*`, based on `main`) once every surviving promotion is judged defensible and the quality gates pass on the final head — runs with no human and no interactive Claude Code session involved. This does not forbid a human or a session from merging such a PR manually in the ordinary cases that still need one: before go-live, or whenever the workflow escalates instead of merging (`needs-human-review`, `.claude/skills/riksdag-pipeline-review/SKILL.md`), the normal merge rules above still apply — someone (or a session acting on the skill) merges it by hand like any other PR. This is not the human/auto-run merge policy above and does not need it for the workflow's own merge: the review-and-revert loop (`tools/review-data-pr.ts --apply`, `docs/riksdag-linking.md` "CI: automated data review and merge") is the independent check in place of `code-reviewer` for that one path. Code PRs are entirely out of scope for this exception and keep the rules above.
- **Merge-policy exception: automated user-submission PR review and merge (epic `hemsida-fngu`).** Once the repository variable `SUBMISSION_AUTO_MERGE` is `true` (a deliberate go-live decision, `hemsida-fngu.15`, not yet made as of this writing), the `submission-review.yml` CI workflow's OWN autonomous merge path — squash-merging a user-submission PR (and only that: labelled `user-submission`, from this repo, on branch `data/user-submission-*`, based on `main`) once the independent review (`tools/review-data-pr.ts`, plus any comment-triggered re-review) is judged defensible and the quality gates pass on the final head — runs with no human and no interactive Claude Code session involved. This does not forbid a human or a session from merging such a PR manually in the ordinary cases that still need one: before go-live (ships in shadow mode by default — the PR is opened and reviewed but never merged, and the originating issue stays open until a human merges it by hand), or whenever the workflow escalates instead of merging (`needs-human-review`, posted on the linked issue as well as the PR), the normal merge rules above still apply — someone (or a session) merges it by hand like any other PR. This is not the human/auto-run merge policy above and does not need it for the workflow's own merge: the independent review pass plus the quality gates are the check in place of `code-reviewer` for that one path. Code PRs are entirely out of scope for this exception and keep the rules above. Full detail, including the cost caps and daily-cost ledger that bound this pipeline's worst-case spend even past the confirmation gate, in `docs/user-submissions.md`.
- **Review before merging:** run the `code-reviewer` subagent on bead PRs before merging and fix what it finds. Trivial changes (typos, docs-only tweaks) can skip it. (The data-PR exception above is reviewed by the automated `riksdag-review.yml` workflow instead, not `code-reviewer`.)
- **Copy review after code review:** a PR that adds or changes Swedish text shown to visitors (UI strings, page copy, labels and templates in `src/lib/`, meta descriptions, share cards) also needs a `copy-reviewer` pass, run after `code-reviewer` has approved. It checks only the changed strings against `.claude/skills/swedish-copy/SKILL.md` and posts `COPY APPROVED <sha>` or `COPY NOT APPROVED <sha>`; fix what it blocks on, then rerun it. **Merge rule:** `CODE REVIEW: APPROVED` must name the current head; `COPY APPROVED` must name the current head or an earlier commit after which no visitor-facing Swedish text changed. So every push needs a fresh code review, and a fresh copy review only if it changes visitor-facing copy. A trivial copy fix (a typo in a Swedish string) may skip `code-reviewer` like any trivial change, but never the copy pass; its `COPY APPROVED` on the current head is then enough. PRs with no visitor-facing Swedish text skip the copy gate. Generated verdict reasoning and other prose that a tool run writes into promise data is out of scope of the copy gate, whatever reviews the PR: the automated data-PR workflows (`riksdag-review.yml`, `submission-review.yml`, the exceptions above) keep their CI behaviour unchanged, an escalated data PR that a session merges by hand needs no copy pass, and neither does a bead's data PR reviewed by `code-reviewer`. Whether the pipelines' reasoning prompts should follow the skill is `hemsida-ol3f`. A `copywriter` PR that rewrites reasoning wording on purpose is copy work and does get the copy pass.
- **Done = bead closed.** Close a bead when its PR is merged. If the PR is waiting on the user, leave the bead `in_progress` and record the PR link with `bd note`.
- **Quality gates before opening a PR:** `pnpm build`, `pnpm fmt:check`, and `pnpm test`.
- **Tests:** prefer tests for new logic (schemas, tooling, data transforms). UI-only changes may rely on `pnpm build`.
- **Data changes:** one PR per run (a batch of promises produced by one tool run or one bead), not one PR per promise or verdict change. The PR goes through `code-reviewer` rounds until it is approved, and the reviewer checks every changed promise; revert a promotion to `unassessed` rather than polish one that cannot be defended from the document text. For a `riksdag-incremental` PR specifically, this review is `riksdag-review.yml`'s automated loop instead of `code-reviewer` — see the merge-policy exception above. That loop's own bounded re-grounding retry (epic `hemsida-rbfg`, `docs/riksdag-linking.md` "Re-grounding a rejected promotion") is a FRESH judgement under its own safeguards (a bounded subset of the head's own documents, relevance only moving downward, a deterministic verdict, verbatim quotes, a blind full re-review at a stricter bar), never "polishing one that cannot be defended" — a hand edit of a flagged file is still polishing and still forbidden.
- **Verdict rules** (what sets `in_progress`, `fulfilled`, `partially_fulfilled`, `broken`, splitting of compound promises, "Motverkar") are in `docs/data-model.md` under "Rules for setting a verdict from evidence". Follow them when setting or reviewing verdicts.
- **Verdicts and evidence are model-set.** There is no human review step. Claude writes `evidence[]` and sets verdicts, each with written reasoning that cites its evidence, one PR per run, within the schema constraints (`checkVerdictEvidence`). Prefer `unassessed` or `no_evidence` over a guess; use the `code-reviewer` subagent as the independent check on a bead PR, or — for a `riksdag-incremental` data PR — the automated `riksdag-review.yml` review-and-revert loop described above (before go-live it runs in shadow mode and someone acts on its comment and merges), including its safeguarded re-grounding retry (a fresh judgement, not a hand edit — see "Data changes" above). Either way the independent check is itself a model, never a human.
- **Language:** code, comments, commits, PRs and beads in English; everything shown on the site in Swedish.
- **No hardcoded agreement names:** Tidöavtalet is only the first source. Site copy, labels and code must not assume a single agreement or term; take names from the `sources` data (e.g. its title or short title) and write generic wording ("avtal", "uppgörelser") where no specific source is meant.
- **Authority:** Claude may commit, push branches, open/update/close PRs and close beads without asking. Never push to or force-push `main`; never merge outside independent mode.

## Subagents

- **`architect`** (Opus, `.claude/agents/architect.md`): breaks an epic down into child beads with dependencies, acceptance criteria and design notes. Read-only on code; it only writes beads. Run it on an epic before implementation starts.
- **`bead-worker`** (Sonnet, `.claude/agents/bead-worker.md`, `isolation: worktree`): implements one claimed bead end to end and opens a PR.
- **`code-reviewer`** (Opus, `.claude/agents/code-reviewer.md`, `isolation: worktree`): reviews one PR — re-runs the gates, checks the diff against the bead, then code quality — and posts its verdict as a PR comment. Read-only on code.
- **`copywriter`** (Opus, `.claude/agents/copywriter.md`): writes and rewrites the site's Swedish copy following `.claude/skills/swedish-copy/SKILL.md`, wording only, and opens a PR with a before/after table.
- **`copy-reviewer`** (Opus, `.claude/agents/copy-reviewer.md`, `isolation: worktree`): the copy gate. Runs after `code-reviewer` approves a PR that changes visitor-facing Swedish text, checks only the changed strings against the swedish-copy skill and posts `COPY APPROVED <sha>` / `COPY NOT APPROVED <sha>` as a PR comment. Read-only on code.
- **`ux-designer`** (Opus, `.claude/agents/ux-designer.md`): audits and designs the site's information architecture, page templates and visual system. Report-only: writes a design doc to `docs/design/` and banks a summary on the bead, never edits code. Run it before UI rework beads; `bead-worker` implements from its doc.
- The main session orchestrates: it picks ready beads, claims them, and spawns a `bead-worker` for each, then a `code-reviewer` on each PR before merging, followed by a `copy-reviewer` when the PR changes visitor-facing Swedish text. Workers don't claim — the orchestrator already did, which avoids races.
- Only run beads in parallel when they touch different files; otherwise run them in sequence.
- **Context budget:** keep each subagent under ~300k tokens of context unless the work genuinely cannot be split. Size beads and prompts accordingly: tell large tasks (bulk triage, many files) to do the highest-value slice first and file follow-up beads for the rest, rather than clearing everything in one run. Balance this against agent count: don't split into many tiny beads and reviews just to stay under the budget.
- Worktrees share the beads database with the main checkout (via the git common dir), so `bd` works unchanged inside them.
- A fresh worktree has no `node_modules` or husky hooks: run `pnpm install` first.

## Worktrees

- Manual worktrees (for working on several things at once) go in `.worktrees/<name>` at the repo root: `bd worktree create .worktrees/<name> --branch <branch>` or `git worktree add .worktrees/<name> -b <branch>`. Remove with `bd worktree remove .worktrees/<name>` or `git worktree remove .worktrees/<name>`.
- Claude Code subagent worktrees stay in Claude Code's default `.claude/worktrees/`, where it handles locking and cleanup itself.
- Both directories are gitignored, which also keeps them out of oxfmt; TypeScript skips dot-directories.

This project uses **bd** (beads) for issue tracking. Run `bd prime` for full workflow context.

> **Architecture in one line:** Issues live in a local Dolt database
> (`.beads/dolt/`); cross-machine sync uses `bd dolt push/pull` (a
> git-compatible protocol), stored under `refs/dolt/data` on your git
> remote — separate from `refs/heads/*` where your code lives.
> `.beads/issues.jsonl` is a passive export, not the wire protocol.
>
> See [sync-concepts](https://github.com/gastownhall/beads/blob/main/docs/core-concepts/sync-concepts.md)
> for the one-screen overview and anti-patterns (don't treat JSONL as the
> source of truth; don't `bd import` during normal operation; don't
> reach for third-party Dolt hosting before trying the default).

## Quick Reference

```bash
bd ready              # Find available work
bd show <id>          # View issue details
bd update <id> --claim  # Claim work atomically
bd close <id>         # Complete work
bd dolt push          # Push beads data to remote
```

## Non-Interactive Shell Commands

**ALWAYS use non-interactive flags** with file operations to avoid hanging on confirmation prompts.

Shell commands like `cp`, `mv`, and `rm` may be aliased to include `-i` (interactive) mode on some systems, causing the agent to hang indefinitely waiting for y/n input.

**Use these forms instead:**

```bash
# Force overwrite without prompting
cp -f source dest           # NOT: cp source dest
mv -f source dest           # NOT: mv source dest
rm -f file                  # NOT: rm file

# For recursive operations
rm -rf directory            # NOT: rm -r directory
cp -rf source dest          # NOT: cp -r source dest
```

**Other commands that may prompt:**

- `scp` - use `-o BatchMode=yes` for non-interactive
- `ssh` - use `-o BatchMode=yes` to fail instead of prompting
- `apt-get` - use `-y` flag
- `brew` - use `HOMEBREW_NO_AUTO_UPDATE=1` env var

<!-- BEGIN BEADS INTEGRATION v:1 profile:minimal hash:46cd31e7 -->

## Beads Issue Tracker

This project uses **bd (beads)** for issue tracking. Run `bd prime` to see full workflow context and commands.

### Quick Reference

```bash
bd ready              # Find available work
bd show <id>          # View issue details
bd update <id> --claim  # Claim work
bd close <id>         # Complete work
```

### Rules

- Use `bd` for ALL task tracking — do NOT use TodoWrite, TaskCreate, or markdown TODO lists
- Run `bd prime` for detailed command reference and session close protocol
- Use `bd remember` for persistent knowledge — do NOT use MEMORY.md files

**Architecture in one line:** issues live in a local Dolt DB; sync uses `refs/dolt/data` on your git remote; `.beads/issues.jsonl` is a passive export. See https://github.com/gastownhall/beads/blob/main/docs/core-concepts/sync-concepts.md for details and anti-patterns.

## Agent Context Profiles

The managed Beads block is task-tracking guidance, not permission to override repository, user, or orchestrator instructions.

- **Conservative (default)**: Use `bd` for task tracking. Do not run git commits, git pushes, or Dolt remote sync unless explicitly asked. At handoff, report changed files, validation, and suggested next commands.
- **Minimal**: Keep tool instruction files as pointers to `bd prime`; use the same conservative git policy unless active instructions say otherwise.
- **Team-maintainer**: Only when the repository explicitly opts in, agents may close beads, run quality gates, commit, and push as part of session close. A current "do not commit" or "do not push" instruction still wins.

## Session Completion

This protocol applies when ending a Beads implementation workflow. It is subordinate to explicit user, repository, and orchestrator instructions.

1. **File issues for remaining work** - Create beads for anything that needs follow-up
2. **Run quality gates** (if code changed) - Tests, linters, builds
3. **Update issue status** - Close finished work, update in-progress items
4. **Handle git/sync by active profile**:

   ```bash
   # Conservative/minimal/default: report status and proposed commands; wait for approval.
   git status

   # Team-maintainer opt-in only, unless current instructions forbid it:
   git pull --rebase
   bd dolt push
   git push
   git status
   ```

5. **Hand off** - Summarize changes, validation, issue status, and any blocked sync/commit/push step

**Critical rules:**

- Explicit user or orchestrator instructions override this Beads block.
- Do not commit or push without clear authority from the active profile or the current user request.
- If a required sync or push is blocked, stop and report the exact command and error.

<!-- END BEADS INTEGRATION -->

<!-- BEGIN BEADS CODEX SETUP: generated by bd setup codex -->

## Beads Issue Tracker

Use Beads (`bd`) for durable task tracking in repositories that include it. Use the `beads` skill at `.agents/skills/beads/SKILL.md` (project install) or `~/.agents/skills/beads/SKILL.md` (global install) for Beads workflow guidance, then use the `bd` CLI for issue operations.

### Quick Reference

```bash
bd ready                # Find available work
bd show <id>            # View issue details
bd update <id> --claim  # Claim work
bd close <id>           # Complete work
bd prime                # Refresh Beads context
```

### Rules

- Use `bd` for all task tracking; do not create markdown TODO lists.
- Run `bd prime` when Beads context is missing or stale. Codex 0.129.0+ can load Beads context automatically through native hooks; use `/hooks` to inspect or toggle them.
- Keep persistent project memory in Beads via `bd remember`; do not create ad hoc memory files.

**Architecture in one line:** issues live in a local Dolt DB; sync uses `refs/dolt/data` on your git remote; `.beads/issues.jsonl` is a passive export. See https://github.com/gastownhall/beads/blob/main/docs/core-concepts/sync-concepts.md for details and anti-patterns.

<!-- END BEADS CODEX SETUP -->
