/**
 * Check the "nämns inte / saknas / framgår inte" claims in the reasoning of model-set verdicts against
 * the real document texts (hemsida-6vh). For each claim sentence a model first picks Swedish search
 * stems for the topic, the cited documents' full texts in tools/out/riksdag-text are searched for them,
 * and a second model call reads the best passages and says whether the claim is true (the topic is
 * absent), false (a cited document does discuss it) or borderline.
 *   node --experimental-strip-types tools/audit-absence-claims.ts [--term 2022-2026] [--id-prefix tido-]
 *     [--sfs-notes] [--only <promise-id>] [--model claude-sonnet-5-5] [--concurrency 4]
 *     [--out <results.json>] [--dry-run]
 * `--term` takes a comma-separated list; `--id-prefix ''` takes every promise. `--sfs-notes` also
 * audits the negated sentences of the `sfs` evidence notes (hemsida-h6wq), shown on the promise page.
 * A note speaks of one law, while it is checked against the promise's other linked documents, so a
 * "false" there means the topic is handled elsewhere and needs reading before the note is changed.
 * Runs through the local Claude Code login (Agent SDK); refuses an API key like the other claude tools.
 * Results are cached in tools/out/absence-audit by a hash of model, claim identity, the cited
 * documents' own text (so a document refresh busts the cache) and the prompt/passage-selection
 * template version in lib/absence-audit.ts (so an edit to those prompts busts it too).
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadJson, writeJson, writeJsonAtomic } from './lib/json.ts';
import {
  ABSENCE_AUDIT_TEMPLATE_VERSION,
  auditAbsenceClaim,
  createClaudeAbsenceAuditJudge,
  promiseClaims,
  type CorpusClaim,
} from './lib/absence-audit.ts';
import { parseRiksdagText } from './lib/riksdag-text.ts';
import { promiseSchema } from './lib/schema.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: {
    term: { type: 'string', default: '2022-2026' },
    'id-prefix': { type: 'string', default: 'tido-' },
    'sfs-notes': { type: 'boolean', default: false },
    only: { type: 'string' },
    model: { type: 'string', default: 'claude-sonnet-5-5' },
    concurrency: { type: 'string', default: '4' },
    out: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
  },
});
if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN)
  throw new Error(
    'ANTHROPIC_API_KEY/ANTHROPIC_AUTH_TOKEN is set; unset it to use the subscription login',
  );

const cacheDir = resolve(root, 'tools/out/absence-audit');
mkdirSync(cacheDir, { recursive: true });

const claims: CorpusClaim[] = [];
for (const term of values.term!.split(',').map((t) => t.trim())) {
  const dir = resolve(root, 'src/data', term, 'promises');
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()) {
    const id = file.replace(/\.json$/, '');
    if (!id.startsWith(values['id-prefix']!)) continue;
    if (values.only && id !== values.only) continue;
    const p = promiseSchema.parse(loadJson(resolve(dir, file)));
    claims.push(...promiseClaims(p, { sfsNotes: values['sfs-notes'] }));
  }
}
const noteClaims = claims.filter((c) => c.source === 'sfs-note').length;
console.log(
  `${claims.length} absence claims (${noteClaims} in sfs notes) in ${new Set(claims.map((c) => c.id)).size} promises`,
);
// A claim whose documents have no text on disk is trivially "true"; say so rather than hide it.
const unchecked = claims.filter(
  (c) =>
    !c.docs.some((d) => existsSync(resolve(root, 'tools/out/riksdag-text', `${d.dok_id}.xml`))),
).length;
if (unchecked > 0)
  console.warn(`WARNING: ${unchecked} claims have no document text on disk to check against`);
if (values['dry-run']) process.exit(0);

const judge = createClaudeAbsenceAuditJudge(values.model!);

const paragraphCache = new Map<string, string[]>();
function paragraphs(dokId: string): string[] {
  let ps = paragraphCache.get(dokId);
  if (!ps) {
    const file = resolve(root, 'tools/out/riksdag-text', `${dokId}.xml`);
    ps = existsSync(file)
      ? parseRiksdagText(readFileSync(file, 'utf8'))
          .map((p) => p.text)
          .filter((t) => t.length > 40)
      : [];
    paragraphCache.set(dokId, ps);
  }
  return ps;
}

interface Result {
  id: string;
  verdict: string;
  source: CorpusClaim['source'];
  sentence: string;
  stems: string[];
  judgement: { verdict: 'false' | 'true' | 'borderline'; quote: string; doc: string; why: string };
}

async function audit(c: CorpusClaim): Promise<Result> {
  // Cached by the claim's own identity (model, title/description, sentence, cited docs) plus a
  // hash of each cited document's own paragraph text and the prompt/passage-selection template
  // version, rather than by the fully-rendered prompt: the rendered prompt embeds the passages
  // the model's own stems call picks, so keying on it directly would miss the cache on every run
  // (the stems call is deliberately not re-run on a cache hit). Hashing the document text and
  // template version instead means a riksdag-text refresh or an edit to the stems/judge prompts
  // or pickPassages/renderPassages in lib/absence-audit.ts (which must bump
  // ABSENCE_AUDIT_TEMPLATE_VERSION) busts this cache instead of silently serving a stale verdict.
  const docFingerprints = c.docs.map((d) => ({
    dok_id: d.dok_id,
    textHash: createHash('sha256').update(paragraphs(d.dok_id).join('\n')).digest('hex'),
  }));
  const key = createHash('sha256')
    .update(
      JSON.stringify([
        ABSENCE_AUDIT_TEMPLATE_VERSION,
        values.model,
        c.title,
        c.description,
        c.sentence,
        docFingerprints,
      ]),
    )
    .digest('hex');
  const cachePath = resolve(cacheDir, `${key}.json`);
  // The key is the claim's content only, so which promise and field it came from is not cached.
  const origin = { id: c.id, verdict: c.verdict, source: c.source };
  if (existsSync(cachePath))
    return { ...(JSON.parse(readFileSync(cachePath, 'utf8')) as Result), ...origin };
  const { stems, judgement } = await auditAbsenceClaim(
    judge,
    c,
    c.docs.map((d) => ({ designation: d.designation, paragraphs: paragraphs(d.dok_id) })),
  );
  const result: Result = {
    ...origin,
    sentence: c.sentence,
    stems,
    judgement,
  };
  writeJsonAtomic(cachePath, result);
  return result;
}

const results: Result[] = [];
let next = 0;
await Promise.all(
  Array.from({ length: Math.max(1, Number(values.concurrency)) }, async () => {
    while (next < claims.length) {
      const c = claims[next++]!;
      try {
        results.push(await audit(c));
      } catch (err) {
        console.error(`${c.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }),
);
results.sort((a, b) => a.id.localeCompare(b.id));
const count = (v: string) => results.filter((r) => r.judgement.verdict === v).length;
console.log(
  `audited ${results.length}/${claims.length}: ${count('false')} false, ${count('borderline')} borderline, ${count('true')} true`,
);
for (const r of results.filter((r) => r.judgement.verdict !== 'true'))
  console.log(
    `${r.judgement.verdict.toUpperCase()} ${r.id} [${r.verdict}, ${r.source}]: ${r.sentence}\n  ${r.judgement.doc}: ${r.judgement.quote.slice(0, 200)}\n  ${r.judgement.why}`,
  );
if (values.out) writeJson(resolve(values.out), results);
