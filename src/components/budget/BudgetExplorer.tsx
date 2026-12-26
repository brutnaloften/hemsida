import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { BalanceView } from '@/components/budget/BalanceView';
import { crumbsFor, type Crumb } from '@/components/budget/Breadcrumbs';
import { DrillView } from '@/components/budget/DrillView';
import { plainClick, type Openable, type Personal } from '@/components/budget/types';
import type { YearOption } from '@/components/budget/YearSelect';
import { LeafView } from '@/components/budget/LeafView';
import {
  balanceFrom,
  BALANCE_DESCRIPTION,
  baseOf,
  existsIn,
  pageDescription,
  type Side,
  levelHref,
  pathTo,
  splitChildren,
  type Balance,
  type BudgetNode,
} from '@/lib/budget/core';
import { formatAmountWords } from '@/lib/budget/format';
import { viewUrl } from '@/lib/budget/url';
import { buildAdvanced } from '@/components/budget/advanced';
import type { AdvancedFile } from '@/lib/budget/series';
import { SalaryPanel, usePersistedSalary } from '@/components/budget/SalaryPanel';
import { estimateFor, perPeriod, revenuePartOf, salaryNavKey } from '@/lib/budget/salary-view';
import { treesFromFiles, type NamesFile, type YearFile } from '@/lib/budget/tree';

type View = {
  year: number;
  nodeId: string | null;
  mindre: number;
  /** Avancerat läge (?avancerat=1). */
  advanced: boolean;
  /** Fasta priser (?priser=fasta); only has an effect in advanced mode. */
  fasta: boolean;
};
type Trees = ReturnType<typeof treesFromFiles> & { totals: YearFile['totals'] };

const BASE = baseOf();
const BUDGET = `${BASE}budget/`;
const DATA = `${BUDGET}data/stat/`;

// --- Lazy data: names.json once, one small file per year (P1, P14) -----------------------------

let namesPromise: Promise<NamesFile> | undefined;
const yearPromises = new Map<number, Promise<YearFile>>();
const treesCache = new Map<number, Trees>();
let namesLoaded: NamesFile | undefined;

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return (await response.json()) as T;
}

function cached<T>(promise: Promise<T> | undefined, load: () => Promise<T>): Promise<T> {
  return promise ?? load();
}

async function ensure(year: number): Promise<Trees> {
  namesPromise = cached(namesPromise, () =>
    getJson<NamesFile>(`${DATA}names.json`).catch((e) => {
      namesPromise = undefined;
      throw e;
    }),
  );
  let yearPromise = yearPromises.get(year);
  if (!yearPromise) {
    yearPromise = getJson<YearFile>(`${DATA}${year}.json`).catch((e) => {
      yearPromises.delete(year);
      throw e;
    });
    yearPromises.set(year, yearPromise);
  }
  const [names, file] = await Promise.all([namesPromise, yearPromise]);
  namesLoaded = names;
  let trees = treesCache.get(year);
  if (!trees) {
    trees = { ...treesFromFiles(names, file), totals: file.totals };
    treesCache.set(year, trees);
  }
  return trees;
}

let advancedPromise: Promise<AdvancedFile> | undefined;
let rowIndex: Map<string, number> | undefined;

/** advanced.json, fetched once and only when advanced mode is on (P10). */
function ensureAdvanced(): Promise<AdvancedFile> {
  advancedPromise ??= getJson<AdvancedFile>(`${DATA}advanced.json`).catch((e) => {
    advancedPromise = undefined;
    throw e;
  });
  return advancedPromise;
}

/** Row of a node id in the per-row arrays of advanced.json (the order of names.json). */
function rowOf(id: string): number | undefined {
  if (!rowIndex && namesLoaded) rowIndex = new Map(namesLoaded.rows.map((r, i) => [r[0], i]));
  return rowIndex?.get(id);
}

// --- Helpers -------------------------------------------------------------------------------------

const sideOf = (id: string): 'utgifter' | 'inkomster' =>
  /^(uo:|anslag:|root:utgifter)/.test(id) ? 'utgifter' : 'inkomster';

/** Walk `mindre` levels into "Mindre poster" below `node`. */
function resolveMindre(node: BudgetNode, mindre: number): BudgetNode {
  let current = node;
  for (let i = 0; i < mindre; i++) {
    const smaller = splitChildren(current).boxes.find((b) => b.kind === 'smaller');
    if (!smaller) break;
    current = smaller;
  }
  return current;
}

/** Node id of the page at `path` below budget/ ("stat/utgifter/9"), from the names file. */
function nodeIdForPath(names: NamesFile, path: string): string | null {
  const root = (i: number) => (i >= names.revenueRoot ? names.revenueRoot : 0);
  const row = names.rows.find(
    (r, i) => (r[2] < 0 ? r[3] : `${names.rows[root(i)][3]}/${r[3]}`) === path,
  );
  return row ? row[0] : null;
}

/** The flags of advanced mode as query parameters, in the URL order. */
function flagParams(view: Pick<View, 'advanced' | 'fasta'>, params: URLSearchParams) {
  if (view.advanced) {
    params.set('avancerat', '1');
    if (view.fasta) params.set('priser', 'fasta');
  }
}

function urlFor(view: View, latest: number, trees: Trees | undefined): string {
  const href = view.nodeId ? trees?.byId.get(view.nodeId)?.href : undefined;
  return viewUrl(view, latest, href, window.location.pathname, levelHref());
}

/** Point the page's meta description (and og copy) at the node the island now shows. */
function setDescription(text: string) {
  for (const sel of ['meta[name="description"]', 'meta[property="og:description"]']) {
    document.querySelector(sel)?.setAttribute('content', text);
  }
}

// --- The island ----------------------------------------------------------------------------------

type Props = {
  /** The balance view of the latest year, rendered at build time. */
  initial: Balance;
  years: YearOption[];
  /**
   * Set on a static drill or leaf page: the node of the page (children one level deep), so the page is
   * complete before the island has fetched anything. Always for the latest year.
   */
  drill?: {
    node: BudgetNode;
    side: Side;
    sideTotal: number;
    crumbs: Crumb[];
    /** The node's parent (without children), for the share on a leaf page. */
    parent?: BudgetNode;
  };
};

/**
 * The budget explorer island. The static page renders the balance view of the latest year; this
 * component hydrates it and handles year changes and drilling client-side with history.pushState
 * (P1). Without JavaScript every box is an ordinary link and the page is complete as it is.
 */
export default function BudgetExplorer({ initial, years, drill }: Props) {
  const latest = initial.year;
  const [view, setView] = useState<View>({
    year: latest,
    nodeId: drill?.node.id ?? null,
    mindre: 0,
    advanced: false,
    fasta: false,
  });
  const [adv, setAdv] = useState<AdvancedFile | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [failed, setFailed] = useState(false);
  const [advFailed, setAdvFailed] = useState(false);
  const [focusTick, setFocusTick] = useState(0);
  const h1Ref = useRef<HTMLHeadingElement>(null);
  // The salary estimate is mirrored to localStorage (one key, see salary-storage.ts) so it survives
  // leaf pages (full page loads), reloads and later visits. It is never put in the URL or any
  // request. The panel itself starts closed and closes on every navigation (P8).
  const [salary, setSalary] = usePersistedSalary(salaryNavKey(view));

  const go = useCallback(
    async (target: View, opts: { push: boolean; focus: boolean; href?: string }): Promise<void> => {
      let trees: Trees;
      try {
        trees = await ensure(target.year);
      } catch {
        if (opts.href) window.location.assign(opts.href);
        else setFailed(true);
        return;
      }
      setFailed(false);
      let { nodeId, mindre } = target;
      let message: string | null = null;
      if (nodeId) {
        const root = sideOf(nodeId) === 'utgifter' ? trees.spending : trees.revenue;
        const chain = pathTo(root, nodeId);
        if (!chain) {
          nodeId = null;
          mindre = 0;
        } else if (!existsIn(chain[chain.length - 1], target.year)) {
          const kept = [...chain].reverse().find((n) => existsIn(n, target.year));
          const lost = chain[chain.length - 1];
          nodeId = kept?.id ?? null;
          mindre = 0;
          message = `${lost.name} fanns inte ${target.year}. Visar ${kept?.name ?? 'Statens budget'} i stället.`;
        }
      }
      const next: View = { ...target, nodeId, mindre };
      const node = nodeId ? trees.byId.get(nodeId) : undefined;
      const shown = node ? resolveMindre(node, mindre) : undefined;
      const title = shown ? shown.name : `Statens budget`;
      const count = shown?.children?.filter((c) => c.value !== null).length;
      setView(next);
      setNotice(message);
      setAnnouncement(`Visar ${title} ${next.year}${count ? `, ${count} poster` : ''}.`);
      document.title = `${title} ${next.year} – Brutna Löften`;
      // The static page's description names the node it was built for; follow the climb and the
      // year, in the same wording the static page of the shown node has.
      setDescription(
        shown
          ? pageDescription(
              shown,
              next.year,
              sideOf(shown.id),
              existsIn(shown, next.year),
              formatAmountWords(shown.value ?? 0),
            )
          : BALANCE_DESCRIPTION,
      );
      const url = urlFor(next, latest, trees);
      if (opts.push) window.history.pushState(null, '', url);
      else window.history.replaceState(null, '', url);
      if (opts.focus) setFocusTick((t) => t + 1);
    },
    [latest],
  );

  // A deep link such as ?ar=2020 (or a path below /budget/stat/) opens that view after hydration.
  const fromLocation = useCallback(async (): Promise<View | null> => {
    const params = new URLSearchParams(window.location.search);
    const ar = Number(params.get('ar'));
    const year = years.some((y) => y.year === ar) ? ar : latest;
    const rest = window.location.pathname.startsWith(BUDGET)
      ? window.location.pathname.slice(BUDGET.length).replace(/\/$/, '')
      : '';
    let nodeId: string | null = null;
    if (rest !== '' && rest !== 'stat') {
      try {
        await ensure(year);
      } catch {
        return null;
      }
      nodeId = namesLoaded ? nodeIdForPath(namesLoaded, rest) : null;
    }
    const advanced = params.get('avancerat') === '1';
    return {
      year,
      nodeId,
      mindre: Number(params.get('mindre')) || 0,
      advanced,
      fasta: advanced && params.get('priser') === 'fasta',
    };
  }, [years, latest]);

  useEffect(() => {
    const restore = (focus: boolean) => {
      void fromLocation().then((v) => {
        if (v) void go(v, { push: false, focus });
      });
    };
    const params = new URLSearchParams(window.location.search);
    const rest = window.location.pathname.slice(BUDGET.length).replace(/\/$/, '');
    // A static drill page already shows its latest-year view; only a query needs the island's data.
    if (
      params.has('ar') ||
      params.has('mindre') ||
      params.has('avancerat') ||
      (!drill && rest !== '' && rest !== 'stat')
    ) {
      restore(false);
    }
    const onPop = () => restore(true);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [fromLocation, go, drill]);

  // Slots below a leaf page (promises, anslagsposter) belong to that leaf: hide them while the island
  // shows another node, e.g. after a year without the anslag climbed to its UO.
  useEffect(() => {
    if (drill)
      document
        .getElementById('page-extras')
        ?.toggleAttribute('hidden', view.nodeId !== drill.node.id);
  }, [drill, view.nodeId]);

  useEffect(() => {
    if (focusTick > 0) h1Ref.current?.focus();
  }, [focusTick]);

  const onOpen = (target: Openable, e: MouseEvent<HTMLAnchorElement>) => {
    if (!plainClick(e)) return;
    // Leaves have their own static pages (with their own slots), so the browser loads them; a year
    // other than the latest travels along in the query.
    if (target.kind === 'leaf') {
      const params = new URLSearchParams();
      if (view.year !== latest) params.set('ar', String(view.year));
      flagParams(view, params);
      const query = params.toString();
      if (query) {
        e.preventDefault();
        window.location.assign(`${target.href}?${query}`);
      }
      return;
    }
    let nodeId = target.id;
    let mindre = 0;
    if (target.kind === 'smaller') {
      mindre = (nodeId.match(/smaller:/g) ?? []).length;
      nodeId = nodeId.replace(/^(smaller:)+/, '');
    }
    e.preventDefault();
    void go({ ...view, nodeId, mindre }, { push: true, focus: true, href: target.href });
  };

  const onCrumb = (crumb: Crumb, e: MouseEvent<HTMLAnchorElement>) => {
    if (!plainClick(e)) return;
    e.preventDefault();
    void go(
      { ...view, nodeId: crumb.nodeId, mindre: 0 },
      { push: true, focus: true, href: crumb.href },
    );
  };

  const onYear = (year: number) => {
    void go({ ...view, year }, { push: true, focus: false });
  };

  // Switching advanced mode or the price level only changes the URL, not the history (P10).
  const setFlags = (patch: Partial<Pick<View, 'advanced' | 'fasta'>>) => {
    const next = { ...view, ...patch };
    setView(next);
    window.history.replaceState(null, '', urlFor(next, latest, treesCache.get(next.year)));
    if (patch.advanced !== undefined) {
      setAnnouncement(patch.advanced ? 'Avancerat läge på.' : 'Avancerat läge av.');
    } else if (patch.fasta !== undefined) {
      setAnnouncement(patch.fasta ? 'Fasta priser.' : 'Löpande priser.');
    }
  };

  useEffect(() => {
    if (!view.advanced || adv) return;
    setAdvFailed(false);
    // The names file gives advanced.json its row order, so it must be loaded too.
    Promise.all([ensureAdvanced(), ensure(view.year)]).then(
      ([file]) => setAdv(file),
      () => setAdvFailed(true),
    );
  }, [view.advanced, view.year, adv]);

  const estimate = useMemo(
    () =>
      salary.applied === null
        ? null
        : estimateFor({ ...salary.inputs, monthly: salary.applied }, view.year),
    [salary.applied, salary.inputs, view.year],
  );
  const personal: Personal = {
    panel: <SalaryPanel state={salary} onChange={setSalary} estimate={estimate} year={view.year} />,
    // The views get the amounts already in the chosen period.
    total: estimate ? perPeriod(estimate.total, salary.period) : null,
    period: salary.period,
    revenue: estimate
      ? (id: string) => {
          const v = revenuePartOf(estimate.breakdown, id);
          return v === null ? null : perPeriod(v, salary.period);
        }
      : null,
  };
  const advancedFor = (
    nodeId: string | null,
    nodeName: string,
    side: 'utgifter' | 'inkomster' | 'both',
    totalId: string | null,
  ) =>
    buildAdvanced({
      file: adv,
      failed: advFailed,
      on: view.advanced,
      fasta: view.fasta,
      year: view.year,
      latest,
      onAdvanced: (advanced) => setFlags({ advanced }),
      onFasta: (fasta) => setFlags({ fasta }),
      nodeId,
      nodeName,
      side,
      rowOf,
      totalId,
    });
  const yearOption = years.find((y) => y.year === view.year);
  // The badge text is about the tax figures, so it follows the revenue flag.
  const preliminary = yearOption?.revenuePreliminary ?? false;
  const trees = treesCache.get(view.year);
  let body;
  // The drilled node comes from the loaded trees, or, before they load, from the static page's props.
  type Drilled = {
    node: BudgetNode;
    parent?: BudgetNode;
    side: Side;
    sideTotal: number;
    crumbs: Crumb[];
  };
  let drilled: Drilled | undefined;
  if (view.nodeId && trees) {
    const side = sideOf(view.nodeId);
    const chain = pathTo(side === 'utgifter' ? trees.spending : trees.revenue, view.nodeId);
    if (chain) {
      drilled = {
        node: chain[chain.length - 1],
        parent: chain.length > 2 ? chain[chain.length - 2] : undefined,
        side,
        sideTotal: side === 'utgifter' ? trees.totals.utgifter : trees.totals.inkomster,
        crumbs: crumbsFor(chain, side, initial.level),
      };
    }
  } else if (drill && view.nodeId === drill.node.id && view.year === latest) {
    drilled = drill;
  }
  if (drilled) {
    const { node, parent, side, sideTotal } = drilled;
    const crumbs = [...drilled.crumbs];
    if (!node.children) {
      body = (
        <LeafView
          node={node}
          parent={parent}
          side={side}
          year={view.year}
          sideTotal={sideTotal}
          crumbs={crumbs}
          years={years}
          preliminary={preliminary && side === 'inkomster'}
          onYear={onYear}
          onCrumb={onCrumb}
          h1Ref={h1Ref}
          personal={personal}
          advanced={advancedFor(node.id, node.name, side, null)}
        />
      );
    } else {
      const shown = resolveMindre(node, view.mindre);
      if (shown !== node) {
        crumbs.push({ label: 'Mindre poster', href: shown.href, nodeId: node.id });
      }
      body = (
        <DrillView
          node={shown}
          side={side}
          year={view.year}
          sideTotal={sideTotal}
          crumbs={crumbs}
          years={years}
          preliminary={preliminary && side === 'inkomster'}
          onYear={onYear}
          onOpen={onOpen}
          onCrumb={onCrumb}
          h1Ref={h1Ref}
          personal={personal}
          advanced={advancedFor(node.id, node.name, side, shown === node ? node.id : null)}
        />
      );
    }
  }
  if (!body) {
    const balance =
      view.year === latest || !trees
        ? initial
        : balanceFrom(view.year, trees.totals, trees.spending, trees.revenue, {
            level: initial.level,
          });
    body = (
      <BalanceView
        balance={balance}
        years={years}
        preliminary={preliminary}
        onYear={onYear}
        onOpen={onOpen}
        onCrumb={onCrumb}
        h1Ref={h1Ref}
        personal={personal}
        advanced={advancedFor(null, 'Statens budget', 'both', null)}
      />
    );
  }

  return (
    <div>
      {notice && (
        <p
          role="status"
          className="mb-3 flex items-start justify-between gap-3 rounded-md border bg-muted px-3 py-2 text-sm"
        >
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="shrink-0 underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
          >
            Stäng
          </button>
        </p>
      )}
      {failed && (
        <p role="alert" className="mb-3 rounded-md border border-destructive px-3 py-2 text-sm">
          Det gick inte att hämta siffrorna för det året. Försök igen.
        </p>
      )}
      {body}
      <div role="status" aria-live="polite" className="sr-only">
        {announcement}
      </div>
    </div>
  );
}
