import { useEffect, useMemo, useState } from 'react';
import { MotionRow } from '@/components/MotionRow';
import { Chips, labelClass, selectClass } from '@/components/ui/filter-chips';
import { Input } from '@/components/ui/input';
import { useDebounce } from '@/hooks/useDebounce';
import {
  EMPTY_FILTERS,
  hasActiveFilters,
  MOTION_PAGE_SIZE as PAGE_SIZE,
  MOTION_RESULT_LABELS,
  parseFilters,
  partyParam,
  motionCount,
  searchRows,
  searchText,
  serializeFilters,
  type MotionFilters,
  type MotionResult,
  type MotionRowData,
  type MotionSort,
} from '@/lib/motion-filter';
import { cn } from '@/lib/utils';
import type { PARTIES, ROLES } from '@/schema/promise';

interface Props {
  /** The first page, rendered into the HTML; replaced by the full list once it has loaded. */
  initialRows: MotionRowData[];
  total: number;
  /** The parties with a motion in the term. */
  parties: (typeof PARTIES)[number][];
  /** The answers that occur in the term. */
  results: MotionResult[];
  /** Role per party in the selected term, from the term record. */
  roles: Record<string, (typeof ROLES)[number]>;
  /** Site base path, with trailing slash. */
  base: string;
  /** URL of the full list (`<term>/motioner.json`). */
  dataUrl: string;
}

export default function MotionList({
  initialRows,
  total,
  parties,
  results,
  roles,
  base,
  dataUrl,
}: Props) {
  const [allRows, setAllRows] = useState<MotionRowData[] | null>(null);
  const [failed, setFailed] = useState(false);
  const rows = allRows ?? initialRows;
  const haystack = useMemo(() => rows.map(searchText), [rows]);
  const num = (n: number) => n.toLocaleString('sv-SE');

  useEffect(() => {
    fetch(dataUrl)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<MotionRowData[]>;
      })
      .then(setAllRows)
      .catch(() => setFailed(true));
  }, [dataUrl]);

  // `filters.q` is unused; the text query lives in `input` and its debounced copy `query`.
  const [filters, setFilters] = useState<MotionFilters>(EMPTY_FILTERS);
  const [input, setInput] = useState('');
  const [shown, setShown] = useState(PAGE_SIZE);
  const [loaded, setLoaded] = useState(false);
  const query = useDebounce(input);
  const effective = useMemo(() => ({ ...filters, q: query }), [filters, query]);
  const searching = effective.q.trim() !== '';

  // Read the URL once on mount (not in the initial state, to match the server render).
  useEffect(() => {
    const f = parseFilters(window.location.search);
    setFilters(f);
    setInput(f.q);
    setLoaded(true);
  }, []);

  // Keep the URL in sync so a filtered view can be shared. Wait until the URL has been read and
  // the debounced query has caught up with the input, so restoring never overwrites the URL.
  useEffect(() => {
    if (!loaded || query !== input) return;
    const qs = serializeFilters(effective);
    if (qs !== window.location.search) {
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${qs}${window.location.hash}`,
      );
    }
  }, [loaded, query, input, effective]);

  const update = (patch: Partial<MotionFilters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setShown(PAGE_SIZE);
  };

  const matched = useMemo(() => searchRows(rows, haystack, effective), [rows, haystack, effective]);

  const active = hasActiveFilters(effective);
  // Filtering and sorting need the full list; until it is here, do not show results from the first
  // page only.
  const waiting = (active || effective.sort !== '') && !allRows;
  const visible = waiting ? [] : matched.slice(0, shown);
  const matchCount = allRows ? matched.length : total;

  return (
    <>
      <form
        role="search"
        aria-label="Sök och filtrera motioner"
        className="grid grid-cols-[minmax(0,1fr)] gap-3 rounded border p-3.5"
        onSubmit={(e) => e.preventDefault()}
      >
        <div>
          <label htmlFor="motion-q" className="sr-only">
            Sök bland motioner
          </label>
          <Input
            id="motion-q"
            type="search"
            placeholder="Sök bland motioner"
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              setShown(PAGE_SIZE);
            }}
          />
        </div>
        <Chips
          legend="Parti"
          selected={filters.party}
          onSelect={(party) => update({ party })}
          options={[
            { value: '', label: 'Alla' },
            ...parties.map((p) => ({ value: partyParam(p), label: p })),
          ]}
        />
        <Chips
          legend="Riksdagens svar"
          selected={filters.result}
          onSelect={(result) => update({ result })}
          options={[
            { value: '', label: 'Alla' },
            ...results.map((value) => ({ value, label: MOTION_RESULT_LABELS[value] })),
          ]}
        />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <label className="flex min-w-0 max-w-full items-center gap-2">
            <span className={labelClass}>Sortera</span>
            <select
              className={cn(selectClass, 'min-w-0')}
              // While not searching, newest first is the default.
              value={!searching && filters.sort === 'senaste' ? '' : filters.sort}
              onChange={(e) => update({ sort: e.target.value as MotionSort })}
            >
              <option value="">{searching ? 'Bästa träff' : 'Senaste först'}</option>
              {searching && <option value="senaste">Senaste först</option>}
              <option value="aldst">Äldst först</option>
              <option value="loften">Flest löften</option>
            </select>
          </label>
          {active && (
            <button
              type="button"
              className="h-10 rounded border border-input bg-background px-4 text-sm font-medium hover:bg-accent"
              onClick={() => {
                setInput('');
                setFilters((f) => ({ ...EMPTY_FILTERS, sort: f.sort }));
                setShown(PAGE_SIZE);
              }}
            >
              Rensa filter
            </button>
          )}
        </div>
      </form>

      <p className="mt-4 text-sm text-muted-foreground" aria-live="polite">
        {waiting
          ? failed
            ? ''
            : 'Laddar motionerna…'
          : active
            ? `${num(matched.length)} av ${motionCount(total)}`
            : motionCount(total)}
      </p>
      {failed && (
        <p role="alert" className="mt-2 text-sm">
          Kunde inte ladda alla motioner. Ladda om sidan för att söka, filtrera, sortera och se
          fler.
        </p>
      )}
      <ul className="mt-2 divide-y">
        {visible.map((r) => (
          <MotionRow key={r.id} row={r} href={`${base}motion/${r.id}/`} roles={roles} />
        ))}
        {visible.length === 0 && !waiting && (
          <li className="px-3 py-6 text-center text-sm text-muted-foreground">
            Inga motioner matchar sökningen.
          </li>
        )}
      </ul>
      {!waiting && !failed && visible.length < matchCount && (
        <button
          type="button"
          className="mt-4 h-10 rounded border border-input bg-background px-4 text-sm font-medium hover:bg-accent"
          onClick={() => setShown((n) => n + PAGE_SIZE)}
        >
          Visa fler
        </button>
      )}
    </>
  );
}
