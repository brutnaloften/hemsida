/**
 * For `.github/workflows/local-ingest.yml`: turn the report of `tools/ingest-local.ts` into the
 * job summary and PR body, and print the warning annotations.
 *
 *   node --experimental-strip-types tools/local-ingest-summary.ts --report <f.json>
 *     --new-files <f.txt> --out <f.md>
 *
 * `--new-files` lists the data files the run added, one path per line.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { annotations, renderSummary, type RunReport } from './lib/local/run-summary.ts';

const { values: args } = parseArgs({
  options: {
    report: { type: 'string' },
    'new-files': { type: 'string' },
    out: { type: 'string' },
  },
});

if (!args.report || !args['new-files'] || !args.out) {
  console.error('Give --report, --new-files and --out.');
  process.exit(2);
}

const report = JSON.parse(readFileSync(args.report, 'utf8')) as RunReport;
const newFiles = new Set(readFileSync(args['new-files'], 'utf8').split('\n').filter(Boolean));
writeFileSync(args.out, renderSummary(report, newFiles));
for (const line of annotations(report)) console.log(line);
