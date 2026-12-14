/**
 * One-time extraction of candidate promises from the 2026-2030 government
 * agreement PDF ("samarbetsregeringen-2026"), adapted from
 * tools/extract-tidoavtalet.ts (hemsida-bvb.2) for bead hemsida-fzi.1.
 * Run with:
 *   node --experimental-strip-types tools/extract-samarbetsregeringen-2026.ts [--dry-run] ...
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createClient } from './lib/claude.ts';
import { loadJson, validateArray, writeJson } from './lib/json.ts';
import { processResumable } from './lib/resume.ts';
import {
  buildParams,
  candidateEntrySchema,
  countPdfPages,
  extractChunk,
  inChunkRange,
  makeChunks,
  mergeChunk,
  pdfToBase64,
  type CandidateEntry,
} from './lib/samarbetsregeringen-2026-extract.ts';
import { sourceSchema } from './lib/schema.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const { values } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
    pdf: { type: 'string', default: resolve(root, 'tools/out/samarbetsregeringen-2026.pdf') },
    out: {
      type: 'string',
      default: resolve(root, 'src/data/2026-2030/candidates/samarbetsregeringen-2026.json'),
    },
    cursor: {
      type: 'string',
      default: resolve(root, 'tools/out/samarbetsregeringen-2026.processed'),
    },
    pages: { type: 'string' },
    'pages-per-chunk': { type: 'string', default: '8' },
  },
});

function positiveInt(name: string, value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    console.error(`Error: --${name} must be a positive integer, got "${value}"`);
    process.exit(1);
  }
  return n;
}

const pdfPath = values.pdf!;
const outPath = values.out!;
const cursorPath = values.cursor!;

const source = sourceSchema.parse(
  loadJson(resolve(root, 'src/data/sources/samarbetsregeringen-2026.json')),
);

async function ensurePdf(path: string): Promise<void> {
  if (existsSync(path)) return;
  for (const url of [source.url, source.archive]) {
    console.error(`Downloading ${url}`);
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const body = Buffer.from(await res.arrayBuffer());
      if (body.subarray(0, 5).toString('latin1') !== '%PDF-') {
        console.error(`Not a PDF: ${url}`);
        continue;
      }
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, body);
      return;
    } catch (err) {
      console.error(`Download failed: ${err instanceof Error ? err.message : err}`);
    }
  }
  throw new Error(`Could not download the PDF; place it at ${path} or pass --pdf`);
}

async function main(): Promise<void> {
  const dryRun = values['dry-run'];
  if (!dryRun && !process.env.ANTHROPIC_API_KEY) {
    console.error('ANTHROPIC_API_KEY is not set. Export it, or use --dry-run to preview requests.');
    process.exit(1);
  }
  let totalPages = values.pages ? positiveInt('pages', values.pages) : null;
  if (!totalPages) {
    if (!dryRun) await ensurePdf(pdfPath);
    if (!existsSync(pdfPath)) {
      throw new Error(`PDF not found at ${pdfPath}; pass --pages N for a dry run without it`);
    }
    totalPages = countPdfPages(readFileSync(pdfPath));
    if (!totalPages) throw new Error('Could not detect the page count; pass --pages N');
  }
  const chunks = makeChunks(totalPages, positiveInt('pages-per-chunk', values['pages-per-chunk']!));

  if (dryRun) {
    console.log(`Dry run: ${chunks.length} requests, no API calls.`);
    for (const chunk of chunks) {
      console.log(`--- ${chunk.key} ---`);
      console.log(JSON.stringify(buildParams('<pdf base64 omitted>', chunk), null, 2));
    }
    return;
  }

  await ensurePdf(pdfPath);
  const pdfBase64 = pdfToBase64(pdfPath);
  const client = createClient();

  let entries: CandidateEntry[] = existsSync(outPath)
    ? validateArray(candidateEntrySchema, loadJson(outPath) as unknown[], 'candidates')
    : [];
  mkdirSync(dirname(outPath), { recursive: true });
  mkdirSync(dirname(cursorPath), { recursive: true });

  const summary = await processResumable(chunks, {
    cursorPath,
    key: (c) => c.key,
    process: async (chunk) => {
      const taken = new Set(
        entries.filter((e) => !inChunkRange(e, chunk)).map((e) => e.promise.id),
      );
      const fresh = await extractChunk(client, pdfBase64, chunk, taken, source.date);
      entries = mergeChunk(entries, chunk, fresh);
      writeJson(outPath, entries);
      console.error(`${chunk.key}: ${fresh.length} candidates`);
    },
  });
  console.error(`Done: ${JSON.stringify(summary)}; ${entries.length} candidates in ${outPath}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? `Error: ${err.message}` : err);
  process.exit(1);
});
