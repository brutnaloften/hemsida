# Samarbetsregeringen 2026 candidate extraction

One-time script (bead `hemsida-fzi.1`) that turns the 2026-2030 government agreement PDF ("En samarbetsregering för tillväxt och välfärd", M+C+KD+L) into **candidate** promises for review before they are moved into `src/data/2026-2030/promises/` (this project has no human review step; review means the usual gates plus `code-reviewer`), the same pattern `tools/extract-tidoavtalet.ts` used for Tidöavtalet (bead `hemsida-bvb.2`, see `docs/tido-extraction.md`).

```
export ANTHROPIC_API_KEY=...
node --experimental-strip-types tools/extract-samarbetsregeringen-2026.ts --dry-run   # print the planned requests, no API call
node --experimental-strip-types tools/extract-samarbetsregeringen-2026.ts             # run for real
```

Options: `--pdf <path>` (default `tools/out/samarbetsregeringen-2026.pdf`, downloaded from the source's `url`, then its `archive`, if missing), `--pages N` (override the detected page count), `--pages-per-chunk N` (default 8; the agreement is 12 pages, so the default run is 2 chunks), `--out`, `--cursor`.

- **Model:** `claude-opus-5-5`, effort `high`, structured output (Zod). The whole PDF goes in as a cached document block for each chunk; the prompt restricts extraction to a page range and explicitly skips the appendix ("Bilaga: Arbetsformer, processer och styrning"), which is internal process, not a policy commitment.
- **Output:** `src/data/2026-2030/candidates/samarbetsregeringen-2026.json`. This is outside the content collection glob (`*/promises/*.json`), so the site never loads it. Each entry is `{ chunk, ministry, promise }` where `promise` already validates against the shared promise schema (verdict `unassessed`, empty evidence, `parties: ["M","C","KD","L"]`, `roles` all `government` — unlike Tidöavtalet, this agreement has no support party; SD's role for the 2026-2030 term is `opposition`, confirmed from primary sources, see `src/data/sources/samarbetsregeringen-2026.json` and bead `hemsida-e3b8`). `ministry` is review-only and not part of the schema.
- **Resumable and idempotent:** progress is tracked per page chunk in `tools/out/samarbetsregeringen-2026.processed` (gitignored; delete it to re-run everything). Re-running a chunk replaces that chunk's entries instead of appending.
- **Logs:** `loggedParse` logs the full request to stderr, with base64 payloads (the PDF) redacted to a length placeholder.
- **Not yet run for real** as of this bead: the sandboxed worker that wrote this script had no `ANTHROPIC_API_KEY`, so only `--dry-run` was exercised. Running it for real (small cost, 2 chunks) is the remaining step to produce the actual candidate file; see the follow-up bead filed from `hemsida-fzi.1`.
