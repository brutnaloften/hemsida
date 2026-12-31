import { describe, expect, it } from 'vitest';
import {
  applySfsPropCorrections,
  addSupplementLaws,
  applySfsSupplements,
  applyStartOrdinances,
  classifySearchPage,
  matchingLaws,
  mergeLaw,
  parseForarbeten,
  parseIkraft,
  parseRegisterPage,
  parseSearchResults,
  registerUrl,
  searchPageUrl,
  type SfsLaw,
  sfsDocUrl,
  sfsKey,
  sfsPropCorrectionsSchema,
  sfsSupplementsSchema,
  startOrdinances,
  unsourcedNeighbours,
  type BasedEntry,
} from './sfs-register.ts';
import {
  ADV_SEARCH_HTML,
  CYBERSAKERHETSLAG_HTML,
  DIRECT_HIT_HTML,
  LIST_PAGE1_HTML,
  SKOLLAG_HTML,
} from './sfs-register.fixtures.ts';

describe('parseSearchResults', () => {
  it('returns the base act numbers of the hits', () => {
    expect(parseSearchResults(ADV_SEARCH_HTML)).toEqual(['2010:800', '2009:400']);
  });
});

describe('parseRegisterPage', () => {
  const skollag = parseRegisterPage(SKOLLAG_HTML);

  it('reads the base act header', () => {
    expect(skollag.base.sfs).toBe('2010:800');
    expect(skollag.base.title).toBe('Skollag (2010:800)');
    expect(skollag.base.ikraft).toBe('2010-08-01');
    expect(skollag.base.forarbeten.props).toEqual(['2009/10:165']);
  });

  it('reads an amendment with Rubrik, Omfattning, Ikraft and Förarbeten', () => {
    const a = skollag.amendments.find((x) => x.sfs === '2025:625')!;
    expect(a.title).toBe('Lag (2025:625) om ändring i skollagen (2010:800)');
    expect(a.omfattning).toBe('ändr. 1 kap. 12 §; nytt 6 a kap.');
    expect(a.ikraft).toBe('2025-07-01');
    expect(a.forarbeten.props).toEqual(['2024/25:160']);
    expect(a.forarbeten.bets).toEqual(['2024/25:UbU21']);
    expect(a.forarbeten.rskr).toEqual(['2024/25:226']);
  });

  it('reads a new base act page (Cybersäkerhetslag)', () => {
    const page = parseRegisterPage(CYBERSAKERHETSLAG_HTML);
    expect(page.amendments).toEqual([]);
    expect(page.base.sfs).toBe('2025:1506');
    expect(page.base.title).toBe('Cybersäkerhetslag (2025:1506)');
    expect(page.base.ikraft).toBe('2026-01-15');
    expect(page.base.forarbeten.props).toEqual(['2025/26:28']);
    expect(page.base.forarbeten.bets).toEqual(['2025/26:FöU2']);
    expect(page.base.forarbeten.rskr).toEqual(['2025/26:113']);
    expect(page.base.forarbeten.other).toEqual(['direktiv (EU) 2022/2555']);
  });

  it('throws on a page that is not a register page', () => {
    expect(() => parseRegisterPage('<html></html>')).toThrow();
  });
});

describe('matchingLaws', () => {
  const resolve = (ref: string) => (ref === '2024/25:160' ? 'HC03160' : undefined);

  it('matches Prop. 2024/25:160 to SFS 2025:625 and the multi-prop amendments, not to rskr', () => {
    const page = parseRegisterPage(SKOLLAG_HTML);
    const laws = matchingLaws(page, '2024/25:160', resolve);
    expect(laws.map((l) => l.sfs).sort()).toEqual(['2025:625', '2025:729', '2025:730']);
    const l = laws.find((x) => x.sfs === '2025:625')!;
    expect(l.props).toEqual(['HC03160']);
    expect(l.base_sfs).toBe('2010:800');
    expect(l.url).toBe('https://svenskforfattningssamling.se/doc/2025625.html');
    // SFS 2025:999 cites rskr. 2024/25:160 and Prop. 2024/25:161: not a match.
    expect(laws.map((x) => x.sfs)).not.toContain('2025:999');
  });

  it('matches a new base act through its own header', () => {
    const page = parseRegisterPage(CYBERSAKERHETSLAG_HTML);
    const laws = matchingLaws(page, '2025/26:28', () => 'HD0328');
    expect(laws).toHaveLength(1);
    expect(laws[0]!.sfs).toBe('2025:1506');
    expect(laws[0]!.base_sfs).toBe('2025:1506');
  });
});

describe('parseForarbeten', () => {
  it('attaches each reference to the keyword before it', () => {
    const f = parseForarbeten(
      'Prop. 2024/25:143 och prop. 2024/25:160, bet. 2024/25:UbU17, rskr. 2024/25:289',
    );
    expect(f.props).toEqual(['2024/25:143', '2024/25:160']);
    expect(f.bets).toEqual(['2024/25:UbU17']);
    expect(f.rskr).toEqual(['2024/25:289']);
  });

  it('does not read rskr. or bet. numbers as propositions', () => {
    const f = parseForarbeten('Prop. 2024/25:161, bet. 2024/25:UbU22, rskr. 2024/25:160');
    expect(f.props).toEqual(['2024/25:161']);
  });

  it('handles a bare leading number, odd spacing and EU references', () => {
    expect(
      parseForarbeten('2023/24:164 och prop. 2023/24:166, bet. 2024/25:UbU4,  rskr. 2024/25:40')
        .props,
    ).toEqual(['2023/24:164', '2023/24:166']);
    const f = parseForarbeten(
      'Prop. 2013/14:112, prop. 2013/14:191, bet. 2013/14:UbU22, rskr.2013/14:291, rådets direktiv 2005/36/EG',
    );
    expect(f.props).toEqual(['2013/14:112', '2013/14:191']);
    expect(f.rskr).toEqual(['2013/14:291']);
    expect(f.other).toEqual(['rådets direktiv 2005/36/EG']);
  });

  it('collects several bets and ignores a bet without riksmöte', () => {
    const f = parseForarbeten(
      'Prop. 2016/17:156, bet. 2016/17:UbU22 och bet. 2016/17:UbU23, rskr. 2016/17:339',
    );
    expect(f.bets).toEqual(['2016/17:UbU22', '2016/17:UbU23']);
    expect(parseForarbeten('Prop. 2010/11:94, bet. UbU16, rskr. 2010/11:304').bets).toEqual([]);
  });
});

describe('helpers', () => {
  it('keeps the earliest of several Ikraft dates', () => {
    expect(parseIkraft('2026-01-15 överg.best.')).toBe('2026-01-15');
    expect(parseIkraft('2026-07-01, 2026-03-01')).toBe('2026-03-01');
    expect(parseIkraft('den dag regeringen bestämmer')).toBeNull();
  });

  it('builds keys and urls', () => {
    expect(sfsKey('2025:625')).toBe('sfs-2025-625');
    expect(sfsDocUrl('2025:625')).toBe('https://svenskforfattningssamling.se/doc/2025625.html');
  });
});

describe('parseForarbeten, hand-typed variants', () => {
  it('accepts the typo rop. and keywords without a dot', () => {
    const f = parseForarbeten('rop. 2023/24:83, bet 2023/24:NU6, rskr 2023/24:120');
    expect(f.props).toEqual(['2023/24:83']);
    expect(f.bets).toEqual(['2023/24:NU6']);
    expect(f.rskr).toEqual(['2023/24:120']);
  });

  it('expands a shorthand continuation in the same riksmöte', () => {
    const f = parseForarbeten(
      'Prop. 2004/05:170 och 172, bet. 2004/05:SfU17 och SfU18, rskr. 2004/05:300 och 358',
    );
    expect(f.props).toEqual(['2004/05:170', '2004/05:172']);
    expect(f.bets).toEqual(['2004/05:SfU17', '2004/05:SfU18']);
    expect(f.rskr).toEqual(['2004/05:300', '2004/05:358']);
    expect(f.other).toEqual([]);
  });

  it('keeps the last item of a comma list ending in och (hemsida-au8)', () => {
    const f = parseForarbeten(
      'Prop. 2023/24:99, 100 och 101, bet. 2023/24:SfU1, SfU2 och SfU3, rskr. 2023/24:5, 6 och 7',
    );
    expect(f.props).toEqual(['2023/24:99', '2023/24:100', '2023/24:101']);
    expect(f.bets).toEqual(['2023/24:SfU1', '2023/24:SfU2', '2023/24:SfU3']);
    expect(f.rskr).toEqual(['2023/24:5', '2023/24:6', '2023/24:7']);
    expect(f.other).toEqual([]);
    // A directive number after a comma is not read as a reference.
    expect(
      parseForarbeten(
        'Prop. 2023/24:30, bet. 2023/24:MJU6, rskr. 2023/24:122, direktiv (EU) 2020/2184',
      ),
    ).toMatchObject({ props: ['2023/24:30'], bets: ['2023/24:MJU6'], rskr: ['2023/24:122'] });
  });
});

describe('classifySearchPage', () => {
  it('recognises a list with a total', () => {
    const p = classifySearchPage(LIST_PAGE1_HTML);
    expect(p).toMatchObject({ kind: 'list', total: 262 });
  });

  it('recognises a single hit shown as the register page itself', () => {
    expect(classifySearchPage(DIRECT_HIT_HTML)).toEqual({ kind: 'direct' });
    const page = parseRegisterPage(DIRECT_HIT_HTML);
    expect(page.base.sfs).toBe('2005:716');
    const laws = matchingLaws(page, '2023/24:18', () => 'HB0318');
    expect(laws.map((l) => l.sfs)).toEqual(['2023:652']);
  });

  it('recognises no hits and throws on anything else', () => {
    expect(classifySearchPage('<div>Inga träffar</div>')).toEqual({ kind: 'none' });
    expect(() => classifySearchPage('<html>changed markup</html>')).toThrow(/unrecognised/);
  });

  it('builds paged urls', () => {
    expect(searchPageUrl('2022/23', '2', 1)).toBe(
      'https://rkrattsbaser.gov.se/sfsr/adv?fritext=2022/23:2',
    );
    expect(searchPageUrl('2022/23', '2', 3)).toMatch(/fritext=2022\/23:2&page=3$/);
  });
});

describe('mergeLaw', () => {
  const own: SfsLaw = {
    sfs: '2023:200',
    title: 'Mervärdesskattelag (2023:200)',
    base_sfs: '2023:200',
    omfattning: null,
    ikraft: '2023-07-01',
    props: ['HB0357'],
    bets: [],
    rskr: [],
    url: 'u',
  };
  const upph: SfsLaw = {
    ...own,
    title: '',
    base_sfs: '1994:200',
    ikraft: null,
    omfattning: 'upph.',
    props: ['HB0357', 'HB0358'],
  };

  it('prefers the entry where the act is its own base, in either order', () => {
    for (const m of [mergeLaw(upph, own), mergeLaw(own, upph)]) {
      expect(m.title).toBe('Mervärdesskattelag (2023:200)');
      expect(m.base_sfs).toBe('2023:200');
      expect(m.ikraft).toBe('2023-07-01');
      expect(m.props).toEqual(expect.arrayContaining(['HB0357', 'HB0358']));
    }
  });
});

describe('applySfsPropCorrections', () => {
  const law = { sfs: '2021:747' } as unknown as SfsLaw;
  const store = { laws: { 'sfs-2021-747': law }, byProp: { H803181: ['sfs-2021-747'] } };

  it('makes a corrected law reachable from the real proposition and keeps the cited one', () => {
    const byProp = applySfsPropCorrections(store, {
      'sfs-2021-747': { prop: 'H803180', reason: 'Bet. 2020/21:MJU23 treated Prop. 2020/21:180.' },
    });
    expect(byProp.H803180).toEqual(['sfs-2021-747']);
    expect(byProp.H803181).toEqual(['sfs-2021-747']);
    expect(store.byProp).toEqual({ H803181: ['sfs-2021-747'] });
  });

  it('skips laws that are not in the store and does not duplicate keys', () => {
    const byProp = applySfsPropCorrections(store, {
      'sfs-2021-747': { prop: 'H803181', reason: 'r' },
      'sfs-2030-1': { prop: 'H803180', reason: 'r' },
    });
    expect(byProp).toEqual({ H803181: ['sfs-2021-747'] });
  });

  it('rejects a malformed key', () => {
    expect(() =>
      sfsPropCorrectionsSchema.parse({ '2021:747': { prop: 'X', reason: 'r' } }),
    ).toThrow();
  });
});

const supplement = {
  'sfs-2026-253': {
    sfs: '2026:253',
    title: 'Lag (2026:253) om ändring i brottsbalken',
    base_sfs: '1962:700',
    omfattning: null,
    ikraft: '2026-04-15',
    props: ['P95'],
    bets: ['2025/26:JuU27'],
    rskr: ['2025/26:191'],
    reason: 'No Förarbeten in the register.',
  },
};
const linked: SfsLaw = {
  sfs: '2026:252',
  title: 'Lag (2026:252) om verkställighet',
  base_sfs: '2026:252',
  omfattning: null,
  ikraft: '2026-04-15',
  props: ['P95'],
  bets: [],
  rskr: [],
  url: sfsDocUrl('2026:252'),
};

describe('an SFS number with a page', () => {
  it('keeps the page in the search hit and in the register URL (SFS 1904:26 s.1)', () => {
    const [sfs] = parseSearchResults('<div>SFS-nummer: 1904:26 s.1</div>');
    expect(sfs).toBe('1904:26 s.1');
    expect(new URL(registerUrl(sfs!)).searchParams.get('bet')).toBe('1904:26 s.1');
  });

  it('parses the register page of a paged base act', () => {
    const page = parseRegisterPage(
      `<div class="search-results-content"><div>SFS-nummer · 1904:26 s.1</div>
      <span class="bold">Lag (1904:26 s.1) om vissa internationella rättsförhållanden</span></div>`,
    );
    expect(page.base).toMatchObject({
      sfs: '1904:26 s.1',
      title: 'Lag (1904:26 s.1) om vissa internationella rättsförhållanden',
    });
  });
});

describe('addSupplementLaws', () => {
  const committeeBill = {
    'sfs-2024-237': {
      sfs: '2024:237',
      title: 'Lag (2024:237) om vissa kirurgiska ingrepp i könsorganen',
      base_sfs: '2024:237',
      omfattning: null,
      ikraft: '2025-07-01',
      props: [],
      bets: ['2023/24:SoU22'],
      rskr: ['2023/24:159'],
      reason: 'committee bill',
    },
  };

  it('adds a law without a proposition and unions the betänkanden of one a store has', () => {
    const laws = new Map([['2025:1', { ...linked, sfs: '2025:1', bets: ['2025/26:JuU1'] }]]);
    addSupplementLaws(laws, sfsSupplementsSchema.parse(committeeBill));
    addSupplementLaws(laws, {
      'sfs-2025-1': { ...committeeBill['sfs-2024-237'], sfs: '2025:1' },
    });
    expect(laws.get('2024:237')).toMatchObject({ url: sfsDocUrl('2024:237'), props: [] });
    expect(laws.get('2025:1')!.bets).toEqual(['2025/26:JuU1', '2023/24:SoU22']);
  });

  it('rejects an entry with neither a proposition nor a betänkande', () => {
    const entry = { ...committeeBill['sfs-2024-237'], bets: [] };
    expect(sfsSupplementsSchema.safeParse({ 'sfs-2024-237': entry }).success).toBe(false);
  });
});

describe('applySfsSupplements', () => {
  const store = { laws: { 'sfs-2026-252': linked }, byProp: { P95: ['sfs-2026-252'] } };
  const doc = (beteckning: string) => ({ doktyp: 'prop', rm: '2025/26', beteckning });
  const docs = new Map([
    ['P95', doc('95')],
    ['P95b', doc('95')],
    ['P96', doc('96')],
  ]);

  it('adds the law and reaches it from every document of its proposition', () => {
    const out = applySfsSupplements(store, sfsSupplementsSchema.parse(supplement), docs);
    expect(out.laws['sfs-2026-253']).toMatchObject({ url: sfsDocUrl('2026:253'), props: ['P95'] });
    expect(out.laws['sfs-2026-253']).not.toHaveProperty('reason');
    expect(out.byProp.P95).toEqual(['sfs-2026-252', 'sfs-2026-253']);
    expect(out.byProp.P95b).toEqual(['sfs-2026-253']);
    expect(out.byProp.P96).toBeUndefined();
    expect(store.byProp.P95).toEqual(['sfs-2026-252']);
  });

  it('skips a supplement of another term and unions one the register has since linked', () => {
    expect(applySfsSupplements(store, supplement, new Map())).toEqual(store);
    const registered = { ...linked, sfs: '2026:253', base_sfs: '1962:700', props: ['P96'] };
    const out = applySfsSupplements(
      { laws: { 'sfs-2026-253': registered }, byProp: {} },
      supplement,
      docs,
    );
    expect(out.laws['sfs-2026-253']!.props).toEqual(['P96', 'P95']);
  });

  it('fills the in-force date the register leaves empty on a repeal-only act (hemsida-8xp4)', () => {
    const undated = {
      ...linked,
      sfs: '2026:253',
      base_sfs: '1962:700',
      omfattning: 'upph. 1 §',
      ikraft: null,
    };
    const out = applySfsSupplements(
      { laws: { 'sfs-2026-253': undated }, byProp: { P95: ['sfs-2026-253'] } },
      supplement,
      docs,
    );
    expect(out.laws['sfs-2026-253']).toMatchObject({
      ikraft: '2026-04-15',
      omfattning: 'upph. 1 §',
    });
  });
});

describe('unsourcedNeighbours', () => {
  const entry = (sfs: string, over: Partial<BasedEntry> = {}): BasedEntry => ({
    sfs,
    title: `Lag (${sfs}) om ändring i brottsbalken`,
    base_sfs: '1962:700',
    omfattning: null,
    ikraft: '2026-04-15',
    forarbeten: { props: [], bets: [], rskr: [], other: [] },
    ...over,
  });

  it('lists an amending act without Förarbeten numbered next to a linked law', () => {
    const out = unsourcedNeighbours([entry('2026:253'), entry('2026:253')], {
      'sfs-2026-252': linked,
    });
    expect(out.map((o) => [o.entry.sfs, o.near.map((l) => l.sfs)])).toEqual([
      ['2026:253', ['2026:252']],
    ]);
  });

  it('leaves out sourced, distant, differently dated, linked and non-law entries', () => {
    const others = [
      entry('2026:251', { forarbeten: { props: ['2025/26:1'], bets: [], rskr: [], other: [] } }),
      entry('2026:300'),
      entry('2025:253'),
      entry('2026:254', { ikraft: '2026-07-01' }),
      entry('2026:255', { title: 'Förordning (2026:255) om ändring' }),
      entry('2026:252'),
    ];
    expect(unsourcedNeighbours(others, { 'sfs-2026-252': linked })).toEqual([]);
  });
});

/** The register page of 1993:1301 (excerpt): SFS 2025:54 sets the start of the repeal 2024:1313. */
const RUSSIA_TREATY_HTML = `<div class="search-results-content">
  <div class="result-inner-box bold">SFS-nummer · 1993:1301 · <a href="/sfst?bet=1993:1301">Visa fulltext</a></div>
  <div class="result-inner-box"><span class="bold">Lag (1993:1301) om dubbelbeskattningsavtal mellan Sverige och Ryssland</span></div>
  <div class="result-inner-box"><span class="bold">Ikraft:</span> 1996-01-01</div>
  <div class="result-inner-box"><span class="bold">Förarbeten:</span> Prop. 1993/94:6, bet. 1993/94:SkU4, rskr. 1993/94:48</div>
  <div class="result-inner-sub-box-container">
    <div class="result-inner-sub-box-header">Ändring, SFS 2019:327</div>
    <div class="result-inner-sub-box"><span class="bold">Rubrik:</span> F&#246;rordning (2019:327) om ikrafttr&#228;dande av lagen (2019:175) om &#228;ndring i lagen (1993:1301) om dubbelbeskattningsavtal mellan Sverige och Ryssland</div>
    <div class="result-inner-sub-box"><span class="bold">Omfattning:</span> ikrafttr. av 2019:175</div>
  </div>
  <div class="result-inner-sub-box-container">
    <div class="result-inner-sub-box-header">Ändring, SFS 2024:1313</div>
    <div class="result-inner-sub-box"><span class="bold">Rubrik:</span> Lag (2024:1313) om upph&#228;vande av lagen (1993:1301) om dubbelbeskattningsavtal mellan Sverige och Ryssland</div>
    <div class="result-inner-sub-box"><span class="bold">Omfattning:</span> upph.</div>
    <div class="result-inner-sub-box"><span class="bold">Förarbeten:</span> Prop. 2024/25:38, bet. 2024/25:SkU8, rskr. 2024/25:91</div>
  </div>
  <div class="result-inner-sub-box-container">
    <div class="result-inner-sub-box-header">Ändring, SFS 2025:54</div>
    <div class="result-inner-sub-box"><span class="bold">Rubrik:</span> F&#246;rordning (2025:54) om ikrafttr&#228;dande av lagen (2024:1313) om upph&#228;vande av lagen (1993:1301) om dubbelbeskattningsavtal mellan Sverige och Ryssland</div>
    <div class="result-inner-sub-box"><span class="bold">Omfattning:</span> ikrafttr.</div>
    <div class="result-inner-sub-box"><span class="bold">Ikraft:</span> 2025-02-10</div>
  </div>
</div>`;

describe('startOrdinances (hemsida-29jr)', () => {
  const page = parseRegisterPage(RUSSIA_TREATY_HTML);
  const entries: BasedEntry[] = [page.base, ...page.amendments].map((e) => ({
    ...e,
    base_sfs: page.base.sfs,
  }));

  it('reads the law an ikraftträdandeförordning starts, from the Omfattning or the title', () => {
    const found = startOrdinances(entries);
    expect(found.get('2024:1313')).toEqual([{ sfs: '2025:54', ikraft: '2025-02-10', whole: true }]);
    expect(found.get('2019:175')).toEqual([{ sfs: '2019:327', ikraft: null, whole: true }]);
    expect(found.has('1993:1301')).toBe(false);
  });

  it('dates an undated law from it and records it, so its start is never called unset', () => {
    const [law] = matchingLaws(page, '2024/25:38', () => 'HC0338');
    expect(law!.ikraft).toBeNull();
    const out = applyStartOrdinances({ 'sfs-2024-1313': law! }, startOrdinances(entries));
    expect(out['sfs-2024-1313']).toMatchObject({ ikraft: '2025-02-10', start_set_by: ['2025:54'] });
  });

  it('keeps a law started only in part undated, but records the ordinance', () => {
    const partial: BasedEntry = {
      sfs: '2002:722',
      title:
        'Förordning (2002:722) om ikraftträdande i förhållande till Belgien av lagen (1997:209)',
      omfattning: 'ikrafttr. av 1997:209 såvitt avser Belgien',
      ikraft: '2002-10-14',
      forarbeten: { props: [], bets: [], rskr: [], other: [] },
      base_sfs: '1957:668',
    };
    const typo: BasedEntry = {
      ...partial,
      sfs: '2000:646',
      title: '',
      omfattning: 'ikraftr. av 2000:345',
    };
    const amendsOrdinance: BasedEntry = {
      ...partial,
      sfs: '1984:269',
      title:
        'Förordning (1984:269) om ändring i förordningen (1983:58) om ikraftträdande av lagen (1980:424)',
      omfattning: 'ändr. av 1983:58',
    };
    const found = startOrdinances([partial, typo, amendsOrdinance]);
    expect(found.get('1997:209')).toEqual([
      { sfs: '2002:722', ikraft: '2002-10-14', whole: false },
    ]);
    expect(found.get('2000:345')?.[0]?.whole).toBe(true);
    expect(found.has('1980:424')).toBe(false);
    expect(found.has('1983:58')).toBe(false);
    const law = { sfs: '1997:209', ikraft: null } as SfsLaw;
    expect(applyStartOrdinances({ k: law }, found).k).toMatchObject({
      ikraft: null,
      start_set_by: ['2002:722'],
    });
  });
});
