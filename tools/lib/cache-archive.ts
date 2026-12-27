/**
 * Shareable snapshots of the gitignored local caches (hemsida-8l0). `tools/cache-archive.ts` packs a cache
 * directory into a tar.zst, uploads it as a GitHub Release asset next to a `cache-manifest.json`, and fetches
 * it on another machine. This module is the pure part: the manifest schema (the single source of truth for
 * what a snapshot claims), file listing, coverage, delta and verification logic. Docs: docs/cache-sharing.md.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod/v4';
import { formatIssues } from './json.ts';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const TAG_PATTERN = /^cache-[a-z-]+-\d{4}-\d{2}-\d{2}(-\d+)?$/;
/** Cache entries are flat files with plain names (letters incl. Swedish å/ä/ö, digits, . _ -); anything else is rejected before a tar is unpacked. */
const fileName = z.string().regex(/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u);

export const CACHE_NAMES = ['riksdag-text', 'score-cache', 'link-cache'] as const;
export type CacheName = (typeof CACHE_NAMES)[number];

/**
 * Extension of the entries and default directory (relative to the repo root) of each cache. `maxChain` caps
 * the snapshots a `pack --delta` chain may hold, the full one included (see `planDelta`); without it a
 * chain is never compacted automatically (`riksdag-text` is too large to re-upload unasked).
 */
export const CACHES: Record<CacheName, { dir: string; ext: string; maxChain?: number }> = {
  'riksdag-text': { dir: 'tools/out/riksdag-text', ext: '.xml' },
  'score-cache': { dir: 'tools/out/score-cache', ext: '.json', maxChain: 4 },
  'link-cache': { dir: 'tools/out/link-cache', ext: '.json', maxChain: 4 },
};

const scoringRunSchema = z.strictObject({
  name: z.string(),
  scorerKind: z.string(),
  model: z.string(),
  templateVersion: z.string(),
  planHash: sha256,
  requestCount: z.number().int().nonnegative(),
  status: z.string(),
});
export type ScoringRun = z.infer<typeof scoringRunSchema>;

const linkRunSchema = z.strictObject({
  name: z.string(),
  judgeKind: z.string(),
  model: z.string(),
  templateVersion: z.string(),
  planHash: sha256,
  requestCount: z.number().int().nonnegative(),
  status: z.string(),
});
export type LinkRun = z.infer<typeof linkRunSchema>;

const riksdagTextCoverageSchema = z.strictObject({
  kind: z.literal('riksdag-text'),
  term: z.string().min(1),
  /** Document types (dir, sou, ds, prop, bet, ...) present in the cache. */
  doktyper: z.array(z.string()).min(1),
  /** Publication dates (`datum` in the Riksdag store) of the oldest and newest cached document. */
  documentsFrom: isoDate,
  /** Watermark: a refresh only needs documents dated after this (minus a lookback). */
  documentsTo: isoDate,
  /** Cached documents in the whole cache at pack time, including those in the base snapshots. */
  documentCount: z.number().int().positive(),
});

const scoreCacheCoverage = z.strictObject({
  kind: z.literal('score-cache'),
  /** Scoring runs (tools/out/runs/<name>/manifest.json) the entries come from. Keys are content hashes. */
  runs: z.array(scoringRunSchema),
  entryCount: z.number().int().nonnegative(),
});

const linkCacheCoverage = z.strictObject({
  kind: z.literal('link-cache'),
  /** Linking runs (tools/out/link-runs/<name>/manifest.json) the entries come from. Keys are content hashes. */
  runs: z.array(linkRunSchema),
  entryCount: z.number().int().nonnegative(),
});

export const cacheManifestSchema = z
  .strictObject({
    version: z.literal(1),
    name: z.enum(CACHE_NAMES),
    /** Release tag: `cache-<name>-<createdAt>`. */
    tag: z.string().regex(TAG_PATTERN),
    createdAt: isoDate,
    archive: z.strictObject({
      file: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*\.tar\.zst$/),
      sha256,
      bytes: z.number().int().positive(),
      compression: z.literal('zstd'),
    }),
    /** Tag of the snapshot this one extends (a delta holds only files missing from it); null = full snapshot. */
    base: z.string().regex(TAG_PATTERN).nullable(),
    /** Files inside this archive, sorted. */
    files: z.array(fileName),
    uncompressedBytes: z.number().int().nonnegative(),
    coverage: z.discriminatedUnion('kind', [
      riksdagTextCoverageSchema,
      scoreCacheCoverage,
      linkCacheCoverage,
    ]),
  })
  .refine((m) => m.coverage.kind === m.name, { message: 'coverage.kind must equal name' })
  .refine((m) => m.tag.startsWith(`cache-${m.name}-`), {
    message: 'tag must be cache-<name>-<date>',
  });
export type CacheManifest = z.infer<typeof cacheManifestSchema>;
export type RiksdagTextCoverage = z.infer<typeof riksdagTextCoverageSchema>;
export type ScoreCacheCoverage = z.infer<typeof scoreCacheCoverage>;
export type LinkCacheCoverage = z.infer<typeof linkCacheCoverage>;

export const MANIFEST_ASSET = 'cache-manifest.json';

export function parseCacheManifest(raw: unknown, label = 'cache manifest'): CacheManifest {
  const parsed = cacheManifestSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Invalid ${label}: ${formatIssues(parsed.error)}`);
  return parsed.data;
}

export const cacheTag = (name: CacheName, date: string, n = 1): string =>
  `cache-${name}-${date}${n > 1 ? `-${n}` : ''}`;

/** Newest tag of `name` (tags sort by date, then by same-day counter). */
export function latestTag(tags: readonly string[], name: CacheName): string | undefined {
  const re = new RegExp(`^cache-${name}-(\\d{4}-\\d{2}-\\d{2})(?:-(\\d+))?$`);
  return tags
    .map((t) => ({ t, m: re.exec(t) }))
    .filter((x): x is { t: string; m: RegExpExecArray } => x.m !== null)
    .sort((a, b) => a.m[1]!.localeCompare(b.m[1]!) || Number(a.m[2] ?? 1) - Number(b.m[2] ?? 1))
    .at(-1)?.t;
}

/**
 * Sorted names of the cache entries (flat files with the cache's extension) in `dir`. A `dir` that
 * does not exist at all (e.g. a totally fresh checkout with no cache-restore hit yet) is treated the
 * same as an existing-but-empty one — `[]`, not an ENOENT crash — since both mean "nothing to pack".
 */
export function listCacheFiles(dir: string, ext: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(ext) && !f.endsWith('.tmp') && statSync(resolve(dir, f)).isFile())
    .sort();
}

/** What a delta archive holds: every file the base snapshots lack. */
export function missingFrom(all: readonly string[], have: ReadonlySet<string>): string[] {
  return all.filter((f) => !have.has(f));
}

export interface DeltaPlan {
  /** What the new archive holds; empty when the cache has nothing the chain lacks. */
  files: string[];
  /** Tag to record as `base`; null when the chain is compacted into a new full snapshot. */
  base: string | null;
  /** Chain files the local cache does not have, when that is why a due compaction was skipped. */
  missingLocally: number;
}

/**
 * What `pack --delta` should write on top of `chain` (oldest first, as `resolveChain` returns it): a delta,
 * or, when one more delta would make the chain longer than `maxChain`, a full snapshot that starts a new
 * chain. A full snapshot is only written from a cache that holds every file of the chain, since `fetch`
 * of it no longer reads the older snapshots; otherwise it stays a delta.
 */
export function planDelta(
  all: readonly string[],
  chain: readonly Pick<CacheManifest, 'tag' | 'files'>[],
  maxChain?: number,
): DeltaPlan {
  const inChain = new Set(chain.flatMap((m) => m.files));
  const fresh = missingFrom(all, inChain);
  const tip = chain.at(-1)?.tag ?? null;
  const due = maxChain !== undefined && chain.length >= maxChain;
  if (!due || !fresh.length) return { files: fresh, base: tip, missingLocally: 0 };
  const missingLocally = missingFrom([...inChain], new Set(all)).length;
  if (missingLocally) return { files: fresh, base: tip, missingLocally };
  return { files: [...all], base: null, missingLocally: 0 };
}

/**
 * Coverage of a full snapshot that replaces `chain`: the runs of all its snapshots plus the local ones (a
 * machine usually has only the latest run manifests). A later entry for the same run wins.
 */
export function withChainRuns(
  coverage: CacheManifest['coverage'],
  chain: readonly Pick<CacheManifest, 'coverage'>[],
): CacheManifest['coverage'] {
  if (coverage.kind === 'riksdag-text') return coverage;
  const byRun = new Map<string, ScoringRun | LinkRun>();
  for (const c of [...chain.map((m) => m.coverage), coverage])
    if (c.kind === coverage.kind) for (const r of c.runs) byRun.set(`${r.name}\n${r.planHash}`, r);
  const runs = [...byRun.values()].sort((a, b) => a.name.localeCompare(b.name));
  return cacheManifestSchema.shape.coverage.parse({ ...coverage, runs });
}

export interface StoreDoc {
  doktyp: string;
  datum: string;
}

/** Coverage of the riksdag-text cache: cached `<dok_id>.xml` files joined to the Riksdag store's metadata. */
export function riksdagTextCoverage(
  allFiles: readonly string[],
  store: Readonly<Record<string, StoreDoc>>,
  term: string,
): RiksdagTextCoverage {
  const docs = allFiles.flatMap((f) => {
    const d = store[f.replace(/\.xml$/, '')];
    return d && /^\d{4}-\d{2}-\d{2}/.test(d.datum)
      ? [{ doktyp: d.doktyp, datum: d.datum.slice(0, 10) }]
      : [];
  });
  if (!docs.length)
    throw new Error(`no cached document is in the ${term} store; run ingest-riksdag first`);
  const dates = docs.map((d) => d.datum).sort();
  return riksdagTextCoverageSchema.parse({
    kind: 'riksdag-text',
    term,
    doktyper: [...new Set(docs.map((d) => d.doktyp))].sort(),
    documentsFrom: dates[0],
    documentsTo: dates.at(-1),
    documentCount: allFiles.length,
  });
}

const runManifestSchema = z.looseObject({
  config: z.looseObject({
    name: z.string(),
    scorer: z.looseObject({ kind: z.string(), model: z.string() }),
    question: z.looseObject({ template_version: z.string() }),
  }),
  plan_hash: sha256,
  status: z.string(),
  request_count: z.number().int().nonnegative(),
});

/** Coverage of the score cache from the run manifests in `tools/out/runs/*` (unreadable ones are skipped). */
export function scoreCacheCoverageFrom(
  runManifests: readonly unknown[],
  entryCount: number,
): ScoreCacheCoverage {
  const runs = runManifests.flatMap((raw): ScoringRun[] => {
    const m = runManifestSchema.safeParse(raw);
    if (!m.success) return [];
    const { config } = m.data;
    return [
      {
        name: config.name,
        scorerKind: config.scorer.kind,
        model: config.scorer.model,
        templateVersion: config.question.template_version,
        planHash: m.data.plan_hash,
        requestCount: m.data.request_count,
        status: m.data.status,
      },
    ];
  });
  return scoreCacheCoverage.parse({
    kind: 'score-cache',
    runs: runs.sort((a, b) => a.name.localeCompare(b.name)),
    entryCount,
  });
}

const linkRunManifestSchema = z.looseObject({
  config: z.looseObject({
    name: z.string(),
    judge: z.looseObject({ kind: z.string(), model: z.string() }),
    template_version: z.string(),
  }),
  plan_hash: sha256,
  status: z.string(),
  request_count: z.number().int().nonnegative(),
});

/** Coverage of the link cache from the run manifests in `tools/out/link-runs/*` (unreadable ones are skipped). */
export function linkCacheCoverageFrom(
  runManifests: readonly unknown[],
  entryCount: number,
): LinkCacheCoverage {
  const runs = runManifests.flatMap((raw): LinkRun[] => {
    const m = linkRunManifestSchema.safeParse(raw);
    if (!m.success) return [];
    const { config } = m.data;
    return [
      {
        name: config.name,
        judgeKind: config.judge.kind,
        model: config.judge.model,
        templateVersion: config.template_version,
        planHash: m.data.plan_hash,
        requestCount: m.data.request_count,
        status: m.data.status,
      },
    ];
  });
  return linkCacheCoverage.parse({
    kind: 'link-cache',
    runs: runs.sort((a, b) => a.name.localeCompare(b.name)),
    entryCount,
  });
}

export function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/** Check a downloaded archive against its manifest (size and hash). Returns problems, empty when fine. */
export function archiveProblems(m: CacheManifest, archivePath: string): string[] {
  const problems: string[] = [];
  const bytes = statSync(archivePath).size;
  if (bytes !== m.archive.bytes) problems.push(`size ${bytes} != manifest ${m.archive.bytes}`);
  if (sha256File(archivePath) !== m.archive.sha256)
    problems.push('sha256 does not match the manifest');
  return problems;
}

export interface TarEntry {
  /** First character of the `tar -tv` mode field: `-` regular file, `d`, `l` symlink, `h` hard link, ... */
  type: string;
  name: string;
}

/**
 * `tar --use-compress-program` value for reading a `.tar.zst`. GNU tar appends `-d` itself when reading; bsdtar
 * (macOS) runs the program exactly as given, so a bare `zstd` would compress the archive a second time and tar
 * fails. Under GNU tar this becomes `zstd -d -d`, which still decompresses.
 */
export const ZSTD_READ = 'zstd -d';

// GNU tar: `-rw-r--r-- user/group 952168 2026-11-05 14:33 HEB49.xml`
const GNU_TAR_LINE = /^(\S)\S{9}\s+\S+\s+\d+\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?\s+(.*)$/;
// bsdtar (macOS): `-rw-r--r--  0 user group 952168 Nov  5 14:33 HEB49.xml` (a year instead of the time for old files)
const BSD_TAR_LINE =
  /^(\S)\S{9}\s+\d+\s+\S+\s+\S+\s+\d+\s+\S+\s+\d{1,2}\s+(?:\d{1,2}:\d{2}|\d{4})\s+(.*)$/;

/**
 * Undo tar's escaping of member names. Without a UTF-8 locale both GNU tar and bsdtar print non-ASCII bytes as
 * octal escapes (`HA01F\303\266U1.xml` for `HA01FöU1.xml`) and a backslash as `\\`. Decoding at the byte level
 * makes the listing independent of the caller's locale; any other escape leaves a backslash in the name, which
 * no manifest file name allows.
 */
function unescapeTarName(name: string): string {
  if (!name.includes('\\')) return name;
  const src = Buffer.from(name, 'utf8');
  const out: number[] = [];
  const isOctal = (b: number | undefined) => b !== undefined && b >= 0x30 && b <= 0x37;
  for (let i = 0; i < src.length; i++) {
    if (src[i] === 0x5c && src[i + 1] === 0x5c) {
      out.push(0x5c);
      i++;
    } else if (
      src[i] === 0x5c &&
      src[i + 1]! <= 0x33 &&
      isOctal(src[i + 1]) &&
      isOctal(src[i + 2]) &&
      isOctal(src[i + 3])
    ) {
      out.push(parseInt(src.subarray(i + 1, i + 4).toString('latin1'), 8));
      i += 3;
    } else out.push(src[i]!);
  }
  return Buffer.from(out).toString('utf8');
}

/**
 * Parse `tar -tvf` output from GNU tar or bsdtar, in any locale. Symlinks and hard links keep their type; link
 * targets are dropped.
 */
export function parseTarListing(output: string): { entries: TarEntry[]; unparsed: string[] } {
  const entries: TarEntry[] = [];
  const unparsed: string[] = [];
  for (const line of output.split('\n').filter(Boolean)) {
    const m = GNU_TAR_LINE.exec(line) ?? BSD_TAR_LINE.exec(line);
    if (!m) unparsed.push(line);
    else
      entries.push({
        type: m[1]!,
        name: unescapeTarName(m[2]!.replace(/ (?:->|link to) .*$/, '').replace(/^\.\//, '')),
      });
  }
  return { entries, unparsed };
}

/**
 * The archive must hold exactly `files`, each once and each a regular file. Names alone are not enough: a
 * symlink or hard link member called `a.xml` would be unpacked as a link to anything on the machine. Names are
 * compared byte-for-byte (no Unicode normalization): that is what catches bsdtar on macOS silently storing a
 * non-ASCII member name decomposed (NFD) even though the file on disk, and so `files`, is composed (NFC) — see
 * `verifyPackedMembers` below, which runs this same check right after `pack` writes the archive.
 */
export function memberNameProblems(
  files: readonly string[],
  entries: readonly TarEntry[],
): string[] {
  const want = new Set(files);
  const seen = new Set<string>();
  const problems: string[] = [];
  for (const e of entries) {
    if (e.type !== '-') problems.push(`${e.name} is not a regular file (type ${e.type})`);
    else if (!want.has(e.name)) problems.push(`unexpected member ${e.name}`);
    if (seen.has(e.name)) problems.push(`duplicate member ${e.name}`);
    seen.add(e.name);
  }
  for (const f of want) if (!seen.has(f)) problems.push(`missing member ${f}`);
  return problems;
}

/** The archive must hold exactly the manifest's files, each once and each a regular file (see `memberNameProblems`). */
export function memberProblems(m: CacheManifest, entries: readonly TarEntry[]): string[] {
  return memberNameProblems(m.files, entries);
}

/**
 * Pack-time safety net for hemsida-ooi: bsdtar (macOS) stores a non-ASCII member name decomposed (NFD) even when
 * the file on disk is composed (NFC), so a `riksdag-text` archive packed on a Mac can hold members like
 * `HA01FöU1.xml` (NFD) while `files` (and so the manifest) lists the NFC form — `fetch` then fails verification
 * on Linux, where NFC and NFD are distinct byte sequences. Every `pack` reads back the archive it just wrote with
 * the same listing/parsing path `fetch` uses and fails loudly, before the manifest is written or the archive is
 * published, if any member's name does not byte-match `files`. On a non-Unicode-decomposing tar (GNU tar, or
 * bsdtar with only ASCII names) this is a no-op; the message calls out NFD specifically because that is the
 * known cause, but it fires on any name mismatch.
 */
export function verifyPackedMembers(files: readonly string[], listing: string): void {
  const { entries, unparsed } = parseTarListing(listing);
  const problems = [
    ...unparsed.map((l) => `unreadable tar entry: ${l}`),
    ...memberNameProblems(files, entries),
  ];
  if (problems.length)
    throw new Error(
      `pack wrote an archive whose member names do not match the files on disk — likely a tar that stores ` +
        `non-ASCII names decomposed (NFD), e.g. bsdtar on macOS, while the files (and manifest) are composed ` +
        `(NFC). On macOS, pack with GNU tar: \`brew install gnu-tar\`, then put its gnubin directory first on ` +
        `PATH (\`export PATH="$(brew --prefix gnu-tar)/libexec/gnubin:$PATH"\`). ${problems.slice(0, 5).join('; ')}`,
    );
}

/** Manifests from the oldest full snapshot to `tip`, following `base`. Throws on a missing link or a cycle. */
export async function resolveChain(
  tip: CacheManifest,
  load: (tag: string) => Promise<CacheManifest>,
): Promise<CacheManifest[]> {
  const chain = [tip];
  const seen = new Set([tip.tag]);
  for (let cur = tip; cur.base;) {
    if (seen.has(cur.base)) throw new Error(`cache manifest chain loops at ${cur.base}`);
    seen.add(cur.base);
    const asked = cur.base;
    cur = await load(asked);
    if (cur.tag !== asked) throw new Error(`asked for ${asked} but the manifest is for ${cur.tag}`);
    if (cur.name !== tip.name)
      throw new Error(`base ${cur.tag} is a ${cur.name} snapshot, not ${tip.name}`);
    chain.unshift(cur);
  }
  return chain;
}
