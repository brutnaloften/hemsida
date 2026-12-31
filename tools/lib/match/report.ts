/** Markdown report of the candidates per party with a sample to read (hemsida-gx7d.4). */
import { createHash } from 'node:crypto';
import { PARTIES } from '../schema.ts';
import type { ManifestoPromise } from './candidates.ts';
import type { Candidate } from './threads.ts';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');

export function renderReport(
  data: { threads: { party: string }[]; candidates: Candidate[] },
  promises: Map<string, ManifestoPromise>,
  samplePerParty = 3,
): string {
  const lines = [
    '| Party | Threads | Candidates 2022 | Candidates 2026 | Strong | To check |',
    '| --- | --- | --- | --- | --- | --- |',
  ];
  for (const party of PARTIES) {
    const c = data.candidates.filter((c) => c.party === party);
    lines.push(
      `| ${party} | ${data.threads.filter((t) => t.party === party).length} | ${c.filter((c) => c.year === 2022).length} | ` +
        `${c.filter((c) => c.year === 2026).length} | ${c.filter((c) => c.tier === 'strong').length} | ${c.filter((c) => c.tier === 'check').length} |`,
    );
  }
  for (const party of PARTIES) {
    const sample = data.candidates
      .filter((c) => c.party === party && c.tier === 'strong')
      .sort((a, b) => (hash(a.promise) < hash(b.promise) ? -1 : 1))
      .slice(0, samplePerParty);
    if (!sample.length) continue;
    lines.push('', `## ${party}`);
    for (const c of sample) {
      const later = promises.get(c.promise)!;
      lines.push('', `- **${later.year}: ${later.title}** (\`${later.id}\`)`);
      for (const id of c.earlier) {
        const e = promises.get(id)!;
        lines.push(`  - ${e.year}: ${e.title} (${e.verdict}, ${e.type})`);
      }
    }
  }
  return `${lines.join('\n')}\n`;
}
