// The daily-cost ledger (`lib/submission/ledger.ts`) has no locking of its own: it is only safe
// because every job that reads it and then spends is serialized by one concurrency group
// (hemsida-wb9e). This asserts that across the three submission workflows, including the
// condition that keeps the reusable-workflow call deadlock-free: no caller holds the group while
// calling.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

interface Job {
  needs?: string | string[];
  uses?: string;
  concurrency?: unknown;
  steps?: { run?: string }[];
}
interface Workflow {
  concurrency?: unknown;
  jobs: Record<string, Job>;
}

const dir = new URL('../.github/workflows/', import.meta.url);
const workflows = readdirSync(dir)
  .filter((f) => f.endsWith('.yml'))
  .map((file) => ({ file, doc: parse(readFileSync(new URL(file, dir), 'utf8')) as Workflow }));
const jobs = workflows.flatMap(({ file, doc }) =>
  Object.entries(doc.jobs).map(([name, job]) => ({ id: `${file}#${name}`, file, doc, job })),
);

const shared = { group: 'user-submission', 'cancel-in-progress': false, queue: 'max' };

describe('submission daily-cost ledger serialization (hemsida-wb9e)', () => {
  const ledgerJobs = jobs.filter(({ job }) =>
    job.steps?.some((s) => s.run?.includes('exceedsDailyCap')),
  );

  it('every job that checks the daily cap is in the shared, queueing group', () => {
    expect(ledgerJobs.map((j) => j.id).sort()).toEqual([
      'submission-process.yml#process',
      'submission-review.yml#review',
    ]);
    for (const { id, job } of ledgerJobs) expect(job.concurrency, id).toEqual(shared);
  });

  it('no caller of submission-review.yml holds a concurrency group while calling it', () => {
    const callers = jobs.filter(
      ({ job }) => job.uses === './.github/workflows/submission-review.yml',
    );
    expect(callers.map((c) => c.id).sort()).toEqual([
      'submission-process.yml#trigger_review',
      'submission-review-trigger.yml#trigger',
    ]);
    for (const { id, doc, job } of callers) {
      expect(doc.concurrency, id).toBeUndefined();
      expect(job.concurrency, id).toBeUndefined();
    }
  });

  it('submission-process.yml only calls the review after the grouped `process` job has finished', () => {
    const call = jobs.find((j) => j.id === 'submission-process.yml#trigger_review')!;
    expect([call.job.needs].flat()).toContain('process');
  });
});
