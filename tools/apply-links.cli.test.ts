import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { applyLinks, sfsJudgements, type StoreDocument } from './lib/apply-links.ts';
import { promiseSchema } from './lib/schema.ts';
import { SFS_JUDGE_TEMPLATE_VERSION } from './lib/sfs-judge.ts';

// End to end: the CLI against a temporary repository tree.
const prop: StoreDocument = {
  dok_id: 'P1',
  doktyp: 'prop',
  rm: '2025/26',
  beteckning: '207',
  titel: 'En proposition',
  datum: '2026-03-17',
  url: 'https://data.riksdagen.se/dokument/P1.html',
};
const laws = {
  'sfs-2026-100': { sfs: '2026:100', title: 'Lag (2026:100) om X', ikraft: '2026-07-01' },
};
const base = promiseSchema.parse({
  id: 'tido-x',
  term: '2022-2026',
  title: 'X',
  description: 'X',
  source: { id: 'tidoavtalet' },
  parties: ['M'],
  roles: { M: 'government' },
  type: 'legislative',
  area: 'Arbetsmarknad',
  verdict: { value: 'unassessed', reasoning: '', date: '2022-10-14' },
});

const judgement = (label: 'full' | 'none') => ({
  id: 'tido-x::sfs-2026-100',
  label,
  confidence: 'high' as const,
  missing_sv: '',
  template_version: SFS_JUDGE_TEMPLATE_VERSION,
});
const linkPair = {
  promise_id: 'tido-x',
  document_id: 'P1',
  label: 'match' as const,
  stage: 'preparatory' as const,
  confidence: 'high' as const,
  proposed: true,
};

const tmpRoots: string[] = [];
afterEach(() => {
  for (const d of tmpRoots.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'apply-links-'));
  tmpRoots.push(root);
  const write = (rel: string, data: unknown) => {
    const path = join(root, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(data, null, 2));
    return path;
  };
  write('tools/out/riksdag-store/2022-2026.json', {
    version: 1,
    term: '2022-2026',
    cursors: {},
    next_seq: 2,
    documents: { P1: prop },
  });
  write('tools/contradicts-overrides.json', {});
  write('tools/sfs-overrides.json', {});
  write('tools/out/link-runs/r1/manifest.json', {
    config: { thresholds: { min_confidence: 'medium' } },
  });
  write('tools/out/link-runs/r1/results.json', [
    {
      promise_id: 'tido-x',
      document_id: 'P1',
      judgement: { label: 'match', stage: 'preparatory', confidence: 'high', reason: 'r' },
      proposed: true,
    },
  ]);
  const store = write('sfs-store.json', { laws, byProp: { P1: ['sfs-2026-100'] } });
  // The promise as it stands after a complete earlier run: fulfilled through the law.
  const fulfilled = applyLinks(base, [linkPair], new Map([['P1', prop]]), '2026-11-10', new Map(), {
    laws,
    byProp: { P1: ['sfs-2026-100'] },
    judgements: sfsJudgements([judgement('full')]),
  })!;
  expect(fulfilled.verdict.value).toBe('fulfilled');
  const file = write(
    'src/data/2022-2026/promises/tido-x.json',
    promiseSchema.parse({ ...base, ...fulfilled }),
  );
  const run = (sfsRuns: string[], ...extra: string[]) =>
    execFileSync(
      'node',
      [
        '--experimental-strip-types',
        join(import.meta.dirname, 'apply-links.ts'),
        '--root',
        root,
        '--run',
        'r1',
        '--today',
        '2026-11-20',
        '--sfs-store',
        store,
        '--sfs-run',
        sfsRuns.join(','),
        ...extra,
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
  const verdict = () => (JSON.parse(readFileSync(file, 'utf8')) as typeof base).verdict.value;
  const results = (name: string, label: 'full' | 'none') =>
    write(`${name}.json`, { results: [judgement(label)] });
  return { run, verdict, results, root, file, write };
}

describe('apply-links CLI', () => {
  it('applies tools/relevance-overrides.json to a rerun (hemsida-1ftr)', () => {
    const t = setup();
    t.write('tools/relevance-overrides.json', {
      'tido-x::P1': { relevance: 'partial', note: 'Bara en del.', reason: 'r' },
    });
    t.run([t.results('full-run', 'full')]);
    const { evidence } = JSON.parse(readFileSync(t.file, 'utf8')) as typeof base;
    expect(evidence).toContainEqual(
      expect.objectContaining({ dok_id: 'P1', relevance: 'partial', note: 'Bara en del.' }),
    );
  });

  it('warns about a weaker judgement from an older template version (hemsida-gwb)', () => {
    const t = setup();
    const old = t.write('old.json', {
      results: [{ ...judgement('full'), label: 'weaker', template_version: 'old' }],
    });
    const out = spawnSync(
      'node',
      [
        '--experimental-strip-types',
        join(import.meta.dirname, 'apply-links.ts'),
        '--root',
        t.root,
        '--run',
        'r1',
        '--dry-run',
        '--sfs-store',
        join(t.root, 'sfs-store.json'),
        '--sfs-run',
        old,
      ],
      { encoding: 'utf8' },
    );
    expect(out.stderr).toContain('1 full/partial/weaker judgements come from an older template');
  });

  it('keeps a supplemented law the SFS store does not link, on a full rerun (hemsida-iax)', () => {
    const t = setup();
    t.write('tools/sfs-supplements.json', {
      'sfs-2026-101': {
        sfs: '2026:101',
        title: 'Lag (2026:101) om ändring i Y',
        base_sfs: '1962:700',
        omfattning: null,
        ikraft: '2026-07-01',
        props: ['P1'],
        bets: [],
        rskr: [],
        reason: 'r',
      },
    });
    t.write('tools/sfs-overrides.json', {
      'tido-x::sfs-2026-101': { label: 'full', reason: 'r' },
    });
    t.run([t.results('full-run', 'full')]);
    const { evidence } = JSON.parse(readFileSync(t.file, 'utf8')) as typeof base;
    expect(evidence.map((e) => ('dok_id' in e ? e.dok_id : ''))).toContain('sfs-2026-101');
  });

  it('keeps a fulfilled verdict that the runs would lower, and lowers it with --allow-downgrade', () => {
    const t = setup();
    const none = t.results('none-run', 'none');
    t.run([none]);
    expect(t.verdict()).toBe('fulfilled');
    t.run([none], '--allow-downgrade');
    expect(t.verdict()).toBe('in_progress');
  });

  it('reports a rejected law still cited when the run has no SFS input (hemsida-473)', () => {
    const t = setup();
    t.write('src/data/2022-2026/rejected-candidates.json', [
      { promise_id: 'tido-x', dok_id: 'sfs-2026-100' },
    ]);
    const before = readFileSync(t.file, 'utf8');
    const out = spawnSync(
      'node',
      [
        '--experimental-strip-types',
        join(import.meta.dirname, 'apply-links.ts'),
        '--root',
        t.root,
        '--run',
        'r1',
      ],
      { encoding: 'utf8' },
    );
    expect(out.stderr).toContain('tido-x sfs-2026-100');
    expect(readFileSync(t.file, 'utf8')).toBe(before);
  });

  it("keeps a downgrade-blocked verdict but still merges this run's new evidence (hemsida-jbi5)", () => {
    const t = setup();
    // A second document (a kommittédirektiv unrelated to the SFS step) that this run newly proposes
    // for the promise: it must show up in evidence even though the sfs judgement below ('none') would
    // otherwise downgrade the verdict from fulfilled to in_progress and the guard keeps it fulfilled.
    const dir: StoreDocument = {
      dok_id: 'D1',
      doktyp: 'dir',
      rm: '2025/26',
      beteckning: '42',
      titel: 'Ett kommittédirektiv',
      datum: '2026-05-01',
      url: 'https://data.riksdagen.se/dokument/D1.html',
    };
    writeFileSync(
      join(t.root, 'tools/out/riksdag-store/2022-2026.json'),
      JSON.stringify({
        version: 1,
        term: '2022-2026',
        cursors: {},
        next_seq: 3,
        documents: { P1: prop, D1: dir },
      }),
    );
    writeFileSync(
      join(t.root, 'tools/out/link-runs/r1/results.json'),
      JSON.stringify([
        {
          promise_id: 'tido-x',
          document_id: 'P1',
          judgement: { label: 'match', stage: 'preparatory', confidence: 'high', reason: 'r' },
          proposed: true,
        },
        {
          promise_id: 'tido-x',
          document_id: 'D1',
          judgement: { label: 'match', stage: 'preparatory', confidence: 'high', reason: 'd' },
          proposed: true,
        },
      ]),
    );
    const none = t.results('none-run', 'none');
    t.run([none]);
    // The downgrade guard keeps the verdict at its current value.
    expect(t.verdict()).toBe('fulfilled');
    // But the new document from this run is still merged into the evidence, not discarded along
    // with the (correctly rejected) downgrade.
    const after = JSON.parse(readFileSync(t.file, 'utf8')) as typeof base;
    expect(after.evidence.map((e) => (e as { dok_id?: string }).dok_id)).toContain('D1');
  });

  it('leaves the file unchanged and warns when a rejected entry is what the kept verdict rests on (hemsida-7fln)', () => {
    const t = setup();
    t.write('src/data/2022-2026/rejected-candidates.json', [
      { promise_id: 'tido-x', dok_id: 'sfs-2026-100' },
    ]);
    const before = readFileSync(t.file, 'utf8');
    const out = spawnSync(
      'node',
      [
        '--experimental-strip-types',
        join(import.meta.dirname, 'apply-links.ts'),
        '--root',
        t.root,
        '--run',
        'r1',
        '--sfs-store',
        join(t.root, 'sfs-store.json'),
        '--sfs-run',
        t.results('full-run', 'full'),
      ],
      { encoding: 'utf8' },
    );
    expect(out.status).toBe(0);
    expect(out.stderr).toContain('-1 rejected documents dropped');
    expect(out.stderr).toMatch(/tido-x: kept fulfilled verdict no longer validates/);
    expect(readFileSync(t.file, 'utf8')).toBe(before);
  });

  it('does not let an outside law decided after the term link its proposition (hemsida-vi01)', () => {
    const t = setup();
    const store = t.write('late-store.json', {
      laws: { 'sfs-2026-100': { ...laws['sfs-2026-100'], rskr: ['2026/27:1'] } },
      byProp: { P1: ['sfs-2026-100'] },
    });
    const outside = t.write('outside.json', {
      results: [
        {
          ...judgement('full'),
          promise_id: 'tido-x',
          sfs: '2026:100',
          outside: true,
          prop_ids: ['P1'],
        },
      ],
    });
    t.write('tools/out/link-runs/r1/results.json', [
      {
        promise_id: 'tido-x',
        document_id: 'P1',
        judgement: { label: 'no_match', stage: 'background', confidence: 'high', reason: 'r' },
        proposed: false,
      },
    ]);
    t.write('src/data/2022-2026/promises/tido-x.json', base);
    t.run([outside], '--sfs-store', store);
    expect(JSON.parse(readFileSync(t.file, 'utf8'))).toEqual(JSON.parse(JSON.stringify(base)));
  });

  it('links only the judged propositions of a multi-proposition outside law and writes the rest for link-pairs (hemsida-iliq)', () => {
    const t = setup();
    const p2: StoreDocument = { ...prop, dok_id: 'P2', beteckning: '208', titel: 'Annat ämne' };
    t.write('tools/out/riksdag-store/2022-2026.json', {
      version: 1,
      term: '2022-2026',
      cursors: {},
      next_seq: 3,
      documents: { P1: prop, P2: p2 },
    });
    const store = t.write('multi-store.json', {
      laws,
      byProp: { P1: ['sfs-2026-100'], P2: ['sfs-2026-100'] },
    });
    const outside = t.write('outside.json', {
      results: [
        {
          ...judgement('full'),
          promise_id: 'tido-x',
          sfs: '2026:100',
          outside: true,
          prop_ids: ['P1', 'P2'],
        },
      ],
    });
    t.write('src/data/2022-2026/promises/tido-x.json', base);
    const pairsOut = join(t.root, 'outside-props.json');
    t.run([outside], '--sfs-store', store, '--outside-props-out', pairsOut);
    const after = JSON.parse(readFileSync(t.file, 'utf8')) as typeof base;
    // P1 has its own proposed pair in r1, P2 has none: only P1 and the law become evidence.
    expect(after.evidence.map((e) => (e as { dok_id?: string }).dok_id)).toEqual([
      'P1',
      'sfs-2026-100',
    ]);
    const written = JSON.parse(readFileSync(pairsOut, 'utf8')) as {
      pairs: { id: string; document_title: string }[];
    };
    expect(written.pairs.map((p) => [p.id, p.document_title])).toEqual([
      ['tido-x::P2', 'Annat ämne'],
    ]);
  });

  it('allows --refresh-sfs-notes only with --incremental and --ids (hemsida-iliq)', () => {
    const t = setup();
    const full = t.results('full-run', 'full');
    expect(() => t.run([full], '--incremental', '--refresh-sfs-notes')).toThrow(
      /needs --incremental and --ids/,
    );
    expect(() => t.run([full], '--refresh-sfs-notes', '--ids', 'tido-x')).toThrow(
      /needs --incremental and --ids/,
    );
    t.run([full], '--incremental', '--refresh-sfs-notes', '--ids', 'tido-x');
    expect(t.verdict()).toBe('fulfilled');
  });

  it('merges comma separated --sfs-run files, the later judgement replacing the earlier', () => {
    const t = setup();
    const none = t.results('none-run', 'none');
    const full = t.results('full-run', 'full');
    // Earlier run says none, the later full: the verdict stays fulfilled even when downgrades are allowed.
    t.run([none, full], '--allow-downgrade');
    expect(t.verdict()).toBe('fulfilled');
    // Reversed order: the later none wins and the downgrade is applied.
    t.run([full, none], '--allow-downgrade');
    expect(t.verdict()).toBe('in_progress');
  });

  describe('--incremental', () => {
    it('keeps a fulfilled verdict that this run alone could not reproduce, without --allow-downgrade', () => {
      const t = setup();
      const none = t.results('none-run', 'none');
      t.run([none], '--incremental');
      expect(t.verdict()).toBe('fulfilled');
    });

    it('applies a new SFS judgement to a promise the link run has no pair for (hemsida-pur9)', () => {
      const t = setup();
      // The promise as committed before the law was judged: in_progress through P1, no sfs entry.
      const inProgress = applyLinks(base, [linkPair], new Map([['P1', prop]]), '2026-11-10')!;
      expect(inProgress.verdict.value).toBe('in_progress');
      writeFileSync(
        t.file,
        JSON.stringify(promiseSchema.parse({ ...base, ...inProgress }), null, 2),
      );
      // This link run has nothing for tido-x; only the SFS run judges its law.
      writeFileSync(join(t.root, 'tools/out/link-runs/r1/results.json'), '[]');
      const full = t.results('full-run', 'full');
      // A full (non-incremental) run still needs a pair: it would otherwise rebuild from nothing.
      t.run([full]);
      expect(t.verdict()).toBe('in_progress');
      t.run([full], '--incremental');
      expect(t.verdict()).toBe('fulfilled');
    });

    it('rejects --incremental together with --allow-downgrade', () => {
      const t = setup();
      const none = t.results('none-run', 'none');
      expect(() => t.run([none], '--incremental', '--allow-downgrade')).toThrow(
        /--incremental and --allow-downgrade are mutually exclusive/,
      );
    });

    it('writes --touched-out with exactly the changed promise ids', () => {
      const t = setup();
      const none = t.results('none-run', 'none');
      const touchedFile = join(t.root, 'touched-out.json');
      t.run([none], '--incremental', '--touched-out', touchedFile);
      // The sfs-run says "none" but the law stays (never-lower merge), so nothing about the
      // committed evidence or verdict actually changes: the promise is still touched (it had a
      // pair this run), but the file write is a no-op (applyLinks returns null when nothing
      // would change), so it is NOT in the touched list.
      const touched = JSON.parse(readFileSync(touchedFile, 'utf8')) as string[];
      expect(touched).toEqual([]);
    });

    it('lists a promise that actually changed in --touched-out', () => {
      const root = mkdtempSync(join(tmpdir(), 'apply-links-'));
      tmpRoots.push(root);
      const write = (rel: string, data: unknown) => {
        const path = join(root, rel);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, JSON.stringify(data, null, 2));
        return path;
      };
      write('tools/out/riksdag-store/2022-2026.json', {
        version: 1,
        term: '2022-2026',
        cursors: {},
        next_seq: 2,
        documents: { P1: prop },
      });
      write('tools/contradicts-overrides.json', {});
      write('tools/out/link-runs/r2/manifest.json', {
        config: { thresholds: { min_confidence: 'medium' } },
      });
      write('tools/out/link-runs/r2/results.json', [
        {
          promise_id: 'tido-x',
          document_id: 'P1',
          judgement: { label: 'match', stage: 'preparatory', confidence: 'high', reason: 'r' },
          proposed: true,
        },
      ]);
      const file = write(
        'src/data/2022-2026/promises/tido-x.json',
        promiseSchema.parse({ ...base, evidence: [] }),
      );
      const touchedFile = join(root, 'touched-out.json');
      execFileSync(
        'node',
        [
          '--experimental-strip-types',
          join(import.meta.dirname, 'apply-links.ts'),
          '--root',
          root,
          '--run',
          'r2',
          '--today',
          '2026-11-20',
          '--incremental',
          '--touched-out',
          touchedFile,
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      );
      expect(JSON.parse(readFileSync(touchedFile, 'utf8'))).toEqual(['tido-x']);
      expect((JSON.parse(readFileSync(file, 'utf8')) as typeof base).verdict.value).toBe(
        'in_progress',
      );
    });

    it('leaves a promise byte-identical and out of --touched-out when this run only has no_match pairs for it (round 4 review: bug 2)', () => {
      const root = mkdtempSync(join(tmpdir(), 'apply-links-'));
      tmpRoots.push(root);
      const write = (rel: string, data: unknown) => {
        const path = join(root, rel);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, JSON.stringify(data, null, 2));
        return path;
      };
      const candidate: StoreDocument = {
        dok_id: 'REJ1',
        doktyp: 'bet',
        rm: '2025/26',
        beteckning: 'SoU1',
        titel: 'En annan betänkande',
        datum: '2026-04-01',
        url: 'https://data.riksdagen.se/dokument/REJ1.html',
      };
      const p2: StoreDocument = {
        dok_id: 'P2',
        doktyp: 'prop',
        rm: '2025/26',
        beteckning: '208',
        titel: 'En annan proposition',
        datum: '2026-04-05',
        url: 'https://data.riksdagen.se/dokument/P2.html',
      };
      write('tools/out/riksdag-store/2022-2026.json', {
        version: 1,
        term: '2022-2026',
        cursors: {},
        next_seq: 2,
        documents: { P1: prop, P2: p2, REJ1: candidate },
      });
      write('tools/contradicts-overrides.json', {});
      write('tools/out/link-runs/r3/manifest.json', {
        config: { thresholds: { min_confidence: 'medium' } },
      });
      // The judge only rejected a candidate this run (no_match); it proposes nothing for this
      // promise, and `proposed` itself is also false, matching what a real no_match row looks like.
      write('tools/out/link-runs/r3/results.json', [
        {
          promise_id: 'tido-x',
          document_id: 'REJ1',
          judgement: { label: 'no_match', stage: 'background', confidence: 'high', reason: 'r' },
          proposed: false,
        },
      ]);
      // P2 was hand-removed from this promise after it was committed (reviewed and rejected). This
      // gives reconciliation something to actually change (applyLinks's own existingKept filter
      // drops a rejected entry regardless of whether this run judged anything), so a test against
      // the pre-fix code must FAIL here (it would drop P2 and still count the promise as touched),
      // not pass vacuously because there was nothing to reconcile.
      write('src/data/2022-2026/rejected-candidates.json', [
        { promise_id: 'tido-x', dok_id: 'P2', reason: 'test: hand-removed after committing' },
      ]);
      const committed = promiseSchema.parse({
        ...base,
        evidence: [
          {
            kind: 'prop',
            dok_id: 'P1',
            designation: 'Prop. 2025/26:207',
            title: 'En proposition',
            date: '2026-03-17',
            url: 'https://data.riksdagen.se/dokument/P1.html',
            relevance: 'full',
            note: null,
          },
          {
            kind: 'prop',
            dok_id: 'P2',
            designation: 'Prop. 2025/26:208',
            title: 'En annan proposition',
            date: '2026-04-05',
            url: 'https://data.riksdagen.se/dokument/P2.html',
            relevance: 'partial',
            note: null,
          },
        ],
        verdict: {
          value: 'in_progress',
          assessedBy: 'ai',
          reasoning: 'r',
          date: '2026-10-01',
          history: [],
        },
      });
      const file = write('src/data/2022-2026/promises/tido-x.json', committed);
      const before = readFileSync(file, 'utf8');
      const touchedFile = join(root, 'touched-out.json');
      execFileSync(
        'node',
        [
          '--experimental-strip-types',
          join(import.meta.dirname, 'apply-links.ts'),
          '--root',
          root,
          '--run',
          'r3',
          '--today',
          '2026-11-20',
          '--incremental',
          '--touched-out',
          touchedFile,
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      );
      expect(readFileSync(file, 'utf8')).toBe(before);
      expect(JSON.parse(readFileSync(touchedFile, 'utf8'))).toEqual([]);
    });
  });

  describe('verdict history (hemsida-bss6.9)', () => {
    function freshRoot() {
      const root = mkdtempSync(join(tmpdir(), 'apply-links-'));
      tmpRoots.push(root);
      const write = (rel: string, data: unknown) => {
        const path = join(root, rel);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, JSON.stringify(data, null, 2));
        return path;
      };
      write('tools/out/riksdag-store/2022-2026.json', {
        version: 1,
        term: '2022-2026',
        cursors: {},
        next_seq: 2,
        documents: { P1: prop },
      });
      write('tools/contradicts-overrides.json', {});
      write('tools/out/link-runs/r4/manifest.json', {
        config: { thresholds: { min_confidence: 'medium' } },
      });
      write('tools/out/link-runs/r4/results.json', [
        {
          promise_id: 'tido-y',
          document_id: 'P1',
          judgement: { label: 'match', stage: 'preparatory', confidence: 'high', reason: 'r' },
          proposed: true,
        },
      ]);
      write('src/data/2022-2026/verdict-history.json', {
        entries: [
          {
            id: 'tido-y',
            date: '2026-11-01',
            source: 'reviewer_revert',
            rejected_pairs: [{ dok_id: 'P1' }],
            reason: 'planned_not_decided, reverted in review',
            categories: ['planned_not_decided'],
            pr_number: 326,
            active: true,
          },
        ],
      });
      const file = write(
        'src/data/2022-2026/promises/tido-y.json',
        promiseSchema.parse({ ...base, id: 'tido-y', evidence: [] }),
      );
      return { root, write, file };
    }

    function runCli(root: string, extra: readonly string[] = []) {
      return execFileSync(
        'node',
        [
          '--experimental-strip-types',
          join(import.meta.dirname, 'apply-links.ts'),
          '--root',
          root,
          '--run',
          'r4',
          '--today',
          '2026-11-20',
          ...extra,
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      );
    }

    it('never re-proposes a pair the history shows was already rejected: the promise file stays unchanged (AC2)', () => {
      const { root, file } = freshRoot();
      const before = readFileSync(file, 'utf8');
      runCli(root);
      expect(readFileSync(file, 'utf8')).toBe(before);
    });

    it('same for --incremental: the promise is not touched', () => {
      const { root, file } = freshRoot();
      const before = readFileSync(file, 'utf8');
      const touchedFile = join(root, 'touched-out.json');
      runCli(root, ['--incremental', '--touched-out', touchedFile]);
      expect(readFileSync(file, 'utf8')).toBe(before);
      expect(JSON.parse(readFileSync(touchedFile, 'utf8'))).toEqual([]);
    });

    it('proposes the pair again once the history entry has expired (document status changed)', () => {
      const { root, write, file } = freshRoot();
      // P1 is a `prop`, not a `bet`, so this pipeline's `currentlyDecidedOf` never tracks its live
      // status and the rejection never expires by status change alone -- confirms the "never
      // expires for an untracked document kind" half of the design, by showing the file STILL
      // stays unchanged even though nothing here marks the entry inactive.
      runCli(root);
      expect(JSON.parse(readFileSync(file, 'utf8')).evidence).toEqual([]);
      // Replace the history with one scoped to a `bet` document whose live status is now decided,
      // different from what it was when rejected (`decided_at_rejection: false`): the pair must be
      // proposed again.
      const betDoc = {
        dok_id: 'B1',
        doktyp: 'bet',
        rm: '2025/26',
        beteckning: 'NU7',
        titel: 'Ett betänkande',
        datum: '2026-10-01',
        url: 'https://data.riksdagen.se/dokument/B1.html',
      };
      write('tools/out/riksdag-store/2022-2026.json', {
        version: 1,
        term: '2022-2026',
        cursors: {},
        next_seq: 2,
        documents: { P1: prop, B1: betDoc },
      });
      mkdirSync(join(root, 'tools/out/riksdag-text'), { recursive: true });
      writeFileSync(
        join(root, 'tools/out/riksdag-text/B1.xml'),
        '<dokument><doktyp>bet</doktyp><uppgift><kod>rdbeslut</kod><text>x</text></uppgift></dokument>',
      );
      write('tools/out/link-runs/r4/results.json', [
        {
          promise_id: 'tido-y',
          document_id: 'B1',
          judgement: { label: 'match', stage: 'definitive', confidence: 'high', reason: 'r' },
          proposed: true,
        },
      ]);
      write('src/data/2022-2026/verdict-history.json', {
        entries: [
          {
            id: 'tido-y',
            date: '2026-11-01',
            source: 'reviewer_revert',
            rejected_pairs: [{ dok_id: 'B1', decided_at_rejection: false }],
            reason: 'B1 was still planerat when this was rejected',
            categories: ['planned_not_decided'],
            active: true,
          },
        ],
      });
      runCli(root);
      const after = JSON.parse(readFileSync(file, 'utf8'));
      expect(after.evidence.map((e: { dok_id: string }) => e.dok_id)).toContain('B1');
    });

    // hemsida-bss6.9 review round 1 (Blocking Important): a history-blocked document must never
    // slip back in through the `decidedBy` ("a proposition's deciding betänkande") path either, not
    // just the directly-judged-pair path `dropRejectedPairs` alone used to cover.
    it('never re-adds a history-blocked bet via the decidedBy ("deciding betänkande") path', () => {
      const { root, write, file } = freshRoot();
      const betDoc = {
        dok_id: 'B1',
        doktyp: 'bet',
        rm: '2025/26',
        beteckning: 'NU7',
        titel: 'Ett betänkande',
        datum: '2026-10-01',
        url: 'https://data.riksdagen.se/dokument/B1.html',
      };
      write('tools/out/riksdag-store/2022-2026.json', {
        version: 1,
        term: '2022-2026',
        cursors: {},
        next_seq: 2,
        documents: { P1: prop, B1: betDoc },
      });
      // B1 cites (behandlar) P1 and is CONFIRMED decided -- would normally qualify as P1's deciding
      // bet (applyLinks's own decidedBy step), the exact path `rejected.has(...)` must also gate.
      mkdirSync(join(root, 'tools/out/riksdag-text'), { recursive: true });
      writeFileSync(
        join(root, 'tools/out/riksdag-text/B1.xml'),
        '<dokument><doktyp>bet</doktyp>' +
          '<referens><referenstyp>behandlar</referenstyp><ref_dok_typ>prop</ref_dok_typ>' +
          '<ref_dok_id>P1</ref_dok_id></referens>' +
          '<uppgift><kod>rdbeslut</kod><text>x</text></uppgift></dokument>',
      );
      // The judge only matches P1 directly this run -- B1 is never a judged pair at all, so the
      // only way it could reach evidence is via decidedBy.
      write('tools/out/link-runs/r4/results.json', [
        {
          promise_id: 'tido-y',
          document_id: 'P1',
          judgement: { label: 'match', stage: 'definitive', confidence: 'high', reason: 'r' },
          proposed: true,
        },
      ]);
      // No `decided_at_rejection` (an `evidence_mismatch`, not a `planned_not_decided`, rejection):
      // this must keep blocking B1 regardless of its live decided status, which this test
      // deliberately sets to CONFIRMED DECIDED above -- isolating the `rejected` set's own effect
      // on the `decidedBy` path from the unrelated `notYetDecidedBet` exclusion (an undecided bet
      // would be excluded either way, which would not actually test this fix).
      write('src/data/2022-2026/verdict-history.json', {
        entries: [
          {
            id: 'tido-y',
            date: '2026-11-01',
            source: 'reviewer_revert',
            rejected_pairs: [{ dok_id: 'B1' }],
            reason: 'B1 decides a different promise, not this one',
            categories: ['evidence_mismatch'],
            active: true,
          },
        ],
      });
      runCli(root);
      const after = JSON.parse(readFileSync(file, 'utf8'));
      const ids = after.evidence.map((e: { dok_id: string }) => e.dok_id);
      expect(ids).toContain('P1');
      expect(ids).not.toContain('B1');
    });
  });
});

// hemsida-nha5: a law judged from the law side (judge-sfs --outside-laws) links its own proposition,
// and --reopen-expired lets it reopen a promise the term-end sweep set to expired.
describe('apply-links CLI, outside laws and --reopen-expired', () => {
  function outsideSetup(label: 'full' | 'none') {
    const t = setup();
    const expired = promiseSchema.parse({
      ...base,
      verdict: {
        value: 'expired',
        assessedBy: 'ai',
        reasoning: 'Löpte ut.',
        date: '2026-11-25',
        history: [{ value: 'unassessed', reasoning: '', date: '2022-10-14' }],
      },
    });
    writeFileSync(t.file, JSON.stringify(expired, null, 2));
    mkdirSync(join(t.root, 'tools/out/link-runs/empty'), { recursive: true });
    writeFileSync(join(t.root, 'tools/out/link-runs/empty/results.json'), '[]');
    writeFileSync(
      join(t.root, 'tools/out/link-runs/empty/manifest.json'),
      JSON.stringify({ config: { thresholds: { min_confidence: 'medium' } } }),
    );
    const outside = join(t.root, 'outside.json');
    writeFileSync(
      outside,
      JSON.stringify({
        results: [
          {
            ...judgement(label),
            promise_id: 'tido-x',
            sfs: '2026:100',
            outside: true,
            prop_ids: ['P1'],
          },
        ],
      }),
    );
    const run = (...extra: string[]) =>
      execFileSync(
        'node',
        [
          '--experimental-strip-types',
          join(import.meta.dirname, 'apply-links.ts'),
          '--root',
          t.root,
          '--run',
          'empty',
          '--today',
          '2026-12-23',
          '--sfs-store',
          join(t.root, 'sfs-store.json'),
          '--sfs-run',
          outside,
          '--incremental',
          ...extra,
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      );
    const read = () => JSON.parse(readFileSync(t.file, 'utf8')) as typeof base;
    return { run, read };
  }

  it('keeps an expired promise without --reopen-expired', () => {
    const t = outsideSetup('full');
    t.run();
    expect(t.read().verdict.value).toBe('expired');
  });

  it('reopens it when the outside law delivers, linking the proposition and the law', () => {
    const t = outsideSetup('full');
    t.run('--reopen-expired');
    const p = t.read();
    expect(p.verdict.value).toBe('fulfilled');
    expect(p.evidence.map((e) => ('dok_id' in e ? e.dok_id : e.kind)).sort()).toEqual([
      'P1',
      'sfs-2026-100',
    ]);
  });

  it('leaves it expired when the outside law does not deliver', () => {
    const t = outsideSetup('none');
    t.run('--reopen-expired');
    expect(t.read().verdict.value).toBe('expired');
  });
});

describe('apply-links committed bet evidence', () => {
  const bet: StoreDocument = { ...prop, dok_id: 'B1', doktyp: 'bet', beteckning: 'FiU1' };
  const betPair = { ...linkPair, document_id: 'B1', stage: 'definitive' as const };

  // A full-mode rerun of an AI verdict that judged the committed bet again.
  function run(xml: string | null): string[] {
    const { root, write } = setup();
    write('tools/out/riksdag-store/2022-2026.json', {
      version: 1,
      term: '2022-2026',
      cursors: {},
      next_seq: 3,
      documents: { P1: prop, B1: bet },
    });
    write('tools/out/link-runs/r1/results.json', [
      { promise_id: 'tido-x', document_id: 'P1', judgement: linkPair, proposed: true },
      { promise_id: 'tido-x', document_id: 'B1', judgement: betPair, proposed: true },
    ]);
    const path = join(root, 'src/data/2022-2026/promises/tido-x.json');
    const docs = new Map([
      ['P1', prop],
      ['B1', bet],
    ]);
    const committed = applyLinks(base, [linkPair, betPair], docs, '2026-11-01')!;
    write('src/data/2022-2026/promises/tido-x.json', { ...base, ...committed });
    if (xml !== null) {
      mkdirSync(join(root, 'tools/out/riksdag-text'), { recursive: true });
      writeFileSync(join(root, 'tools/out/riksdag-text/B1.xml'), xml);
    }
    execFileSync('node', [
      '--experimental-strip-types',
      join(import.meta.dirname, 'apply-links.ts'),
      '--root',
      root,
      '--run',
      'r1',
      '--today',
      '2026-11-20',
    ]);
    return promiseSchema
      .parse(JSON.parse(readFileSync(path, 'utf-8')))
      .evidence.map((e) => ('dok_id' in e ? e.dok_id : ''));
  }

  it('keeps it when its XML is not in the local cache', () => {
    expect(run(null)).toContain('B1');
  });

  it('drops it when its XML shows no decision', () => {
    expect(run('<dokument><doktyp>bet</doktyp></dokument>')).not.toContain('B1');
  });
});
