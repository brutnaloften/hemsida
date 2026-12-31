import uFuzzy from '@leeoniya/ufuzzy';
import { useEffect, useMemo, useState } from 'react';
import { DecisionRow } from '@/components/DecisionRow';
import { Input } from '@/components/ui/input';
import { useDebounce } from '@/hooks/useDebounce';
import {
  DECISION_PAGE_SIZE as PAGE_SIZE,
  EMPTY_FILTERS,
  hasActiveFilters,
  parseFilters,
  searchRows,
  searchText,
  serializeFilters,
  type DecisionCounts,
  type DecisionFilters,
  type DecisionRowData,
  type DecisionSort,
} from '@/lib/decision-filter';
import { cn } from '@/lib/utils';
import type { ROLES } from '@/schema/promise';

interface Props {
  /** The first page, rendered into the HTML; replaced by the full list once it has loaded. */
  initialRows: DecisionRowData[];
  counts: DecisionCounts;
  /** The committees with a decision in the term. */
  committees: { value: string; label: string }[];
  /** Role per party in the selected term, from the term record. */
  roles: Record<string, (typeof ROLES)[number]>;
  /** Site base path, with trailing slash. */
  base: string;
  /** URL of the full list (`<term>/beslut.json`). */
  dataUrl: string;
}

const selectClass =
  'h-10 max-w-full border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const labelClass = 'text-xs font-semibold uppercase tracking-wider text-muted-foreground';

function Chips<T extends string>({
  legend,
  options,
  selected,
  onSelect,
}: {
  legend: string;
  options: { value: T; label: string }[];
  selected: T;
  onSelect: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={legend} className="flex flex-wrap items-center gap-1.5">
      <span aria-hidden="true" className={cn(labelClass, 'mr-1')}>
        {legend}
      </span>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={selected === o.value}
          onClick={() => onSelect(o.value)}
          className={cn(
            'min-h-9 border-[1.5px] px-2.5 text-[0.8125rem] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
            selected === o.value
              ? 'border-foreground bg-foreground text-background'
              : 'border-border hover:bg-accent',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export default function DecisionList({
  initialRows,
  counts,
  committees,
  roles,
  base,
  dataUrl,
}: Props) {
  const [allRows, setAllRows] = useState<DecisionRowData[] | null>(null);
  const [failed, setFailed] = useState(false);
  const rows = allRows ?? initialRows;
  const fuzzy = useMemo(() => new uFuzzy({ intraMode: 1 }), []);
  const haystack = useMemo(() => rows.map(searchText), [rows]);
  const { total, withPromises } = counts;
  const num = (n: number) => n.toLocaleString('sv-SE');

  useEffect(() => {
    fetch(dataUrl)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<DecisionRowData[]>;
      })
      .then(setAllRows)
      .catch(() => setFailed(true));
  }, [dataUrl]);

  // `filters.q` is unused; the text query lives in `input` and its debounced copy `query`.
  const [filters, setFilters] = useState<DecisionFilters>(EMPTY_FILTERS);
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

  const update = (patch: Partial<DecisionFilters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setShown(PAGE_SIZE);
  };

  const matched = useMemo(
    () => searchRows(fuzzy, rows, haystack, effective),
    [rows, haystack, fuzzy, effective],
  );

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
        aria-label="Sök och filtrera beslut"
        className="grid grid-cols-[minmax(0,1fr)] gap-3 border p-3.5"
        onSubmit={(e) => e.preventDefault()}
      >
        <div>
          <label htmlFor="beslut-q" className="sr-only">
            Sök bland beslut
          </label>
          <Input
            id="beslut-q"
            type="search"
            placeholder="Sök bland beslut"
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              setShown(PAGE_SIZE);
            }}
          />
        </div>
        <Chips
          legend="Löften"
          selected={filters.promises}
          onSelect={(promises) => update({ promises })}
          options={[
            { value: '', label: `Alla ${num(total)}` },
            { value: 'med', label: `Med löften ${num(withPromises)}` },
            { value: 'utan', label: `Utan kopplat löfte ${num(total - withPromises)}` },
          ]}
        />
        <Chips
          legend="Omröstning"
          selected={filters.vote}
          onSelect={(vote) => update({ vote })}
          options={[
            { value: '', label: 'Alla' },
            { value: 'olika', label: 'Partierna röstar olika' },
            { value: 'utan', label: 'Utan omröstning' },
          ]}
        />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <label className="flex min-w-0 max-w-full items-center gap-2">
            <span className={labelClass}>Utskott</span>
            <select
              className={cn(selectClass, 'min-w-0')}
              value={filters.committee}
              onChange={(e) => update({ committee: e.target.value })}
            >
              <option value="">Alla utskott</option>
              {committees.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-0 max-w-full items-center gap-2">
            <span className={labelClass}>Sortera</span>
            <select
              className={cn(selectClass, 'min-w-0')}
              // While not searching, newest first is the default.
              value={!searching && filters.sort === 'senaste' ? '' : filters.sort}
              onChange={(e) => update({ sort: e.target.value as DecisionSort })}
            >
              <option value="">{searching ? 'Bästa träff' : 'Senaste först'}</option>
              {searching && <option value="senaste">Senaste först</option>}
              <option value="aldst">Äldst först</option>
              <option value="loften">Flest löften</option>
              <option value="titel">Titel (A–Ö)</option>
            </select>
          </label>
          {active && (
            <button
              type="button"
              className="h-10 border border-input bg-background px-4 text-sm font-medium hover:bg-accent"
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
            : 'Laddar besluten…'
          : active
            ? `${num(matched.length)} av ${num(total)} beslut`
            : `${num(total)} beslut`}
      </p>
      {failed && (
        <p role="alert" className="mt-2 text-sm">
          Kunde inte ladda alla beslut. Ladda om sidan för att söka, filtrera, sortera och se fler.
        </p>
      )}
      <ul className="mt-2 divide-y border-y">
        {visible.map((r) => (
          <DecisionRow key={r.id} row={r} href={`${base}beslut/${r.id}/`} roles={roles} />
        ))}
        {visible.length === 0 && !waiting && (
          <li className="px-3 py-6 text-center text-sm text-muted-foreground">
            Inga beslut matchar sökningen.
          </li>
        )}
      </ul>
      {!waiting && !failed && visible.length < matchCount && (
        <button
          type="button"
          className="mt-4 h-10 border border-input bg-background px-4 text-sm font-medium hover:bg-accent"
          onClick={() => setShown((n) => n + PAGE_SIZE)}
        >
          Visa fler
        </button>
      )}
    </>
  );
}
