import uFuzzy from '@leeoniya/ufuzzy';
import { useEffect, useMemo, useRef, useState } from 'react';
import { PromiseRow } from '@/components/PromiseRow';
import { Input } from '@/components/ui/input';
import { PartyChip } from '@/components/ui/party-chip';
import { useDebounce } from '@/hooks/useDebounce';
import {
  EMPTY_FILTERS,
  LOFTER_PAGE_SIZE as PAGE_SIZE,
  hasActiveFilters,
  parseFilters,
  searchRows,
  searchText,
  serializeFilters,
  toggleValue,
  type LofterCounts,
  type LofterFilters,
  type LofterRow,
  type LofterSort,
} from '@/lib/lofter-filter';
import { cn } from '@/lib/utils';
import { PARTY_NAMES } from '@/lib/promise-labels';
import {
  AGREEMENT_OUTCOMES,
  AGREEMENT_OUTCOME_PHRASES,
  VERDICTS,
  verdictLabel,
} from '@/schema/promise';
import type { ROLES } from '@/schema/promise';
import { promisePath } from '@/lib/timeline';

interface Props {
  /** The first page, rendered into the HTML; replaced by the full list once it has loaded. */
  initialRows: LofterRow[];
  total: number;
  counts: LofterCounts;
  /** Role per party in the selected term, from the term record. */
  roles: Record<string, (typeof ROLES)[number]>;
  /** Site base path, with trailing slash. */
  base: string;
  /** URL of the full list (`<term>/lofter.json`). */
  dataUrl: string;
  areas: string[];
  /** The term's agreement, only when some promise has agreement evidence. */
  agreement?: { shortTitle?: string; title: string };
  /** The term has ended (see `verdictLabel`). */
  ended: boolean;
  /** Other terms with promises, so a text search can point to matches there. */
  otherTerms: { id: string; href: string; dataUrl: string; ended: boolean }[];
}

const selectClass =
  'h-10 w-full rounded border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

function CheckGroup<T extends string>({
  legend,
  options,
  selected,
  onToggle,
}: {
  legend: string;
  options: { value: T; label: string; count: number }[];
  selected: readonly T[];
  onToggle: (value: T) => void;
}) {
  return (
    <fieldset>
      <legend className="mb-1 text-sm font-semibold">{legend}</legend>
      <div className="space-y-0.5">
        {options.map((o) => (
          <label
            key={o.value}
            className="rounded flex min-h-9 cursor-pointer items-center gap-2 px-1 text-sm hover:bg-accent"
          >
            <input
              type="checkbox"
              className="size-4 accent-[var(--foreground)]"
              checked={selected.includes(o.value)}
              onChange={() => onToggle(o.value)}
            />
            <span className="flex-1">{o.label}</span>
            <span className="text-xs text-muted-foreground">{o.count}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export default function LofterList({
  initialRows,
  total,
  counts,
  roles,
  base,
  dataUrl,
  areas,
  agreement,
  ended,
  otherTerms,
}: Props) {
  const [allRows, setAllRows] = useState<LofterRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const rows = allRows ?? initialRows;
  const fuzzy = useMemo(() => new uFuzzy({ intraMode: 1 }), []);
  const haystack = useMemo(() => rows.map((r) => searchText(r, ended)), [rows, ended]);

  useEffect(() => {
    fetch(dataUrl)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<LofterRow[]>;
      })
      .then(setAllRows)
      .catch(() => setFailed(true));
  }, [dataUrl]);

  // `filters.q` is unused; the text query lives in `input` and its debounced copy `query`.
  const [filters, setFilters] = useState<LofterFilters>(EMPTY_FILTERS);
  const [input, setInput] = useState('');
  const [shown, setShown] = useState(PAGE_SIZE);
  const [loaded, setLoaded] = useState(false);
  const query = useDebounce(input);
  const effective = useMemo(() => ({ ...filters, q: query }), [filters, query]);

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

  const update = (patch: Partial<LofterFilters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setShown(PAGE_SIZE);
  };

  const matched = useMemo(
    () => searchRows(fuzzy, rows, haystack, effective),
    [rows, haystack, fuzzy, effective],
  );

  // The other terms' lists are fetched on the first text search only.
  const searching = effective.q.trim() !== '';
  const [otherRows, setOtherRows] = useState<Record<string, LofterRow[]>>({});
  const requested = useRef(false);
  useEffect(() => {
    if (!searching || requested.current) return;
    requested.current = true;
    for (const t of otherTerms) {
      // A failure only hides the hint about that term.
      fetch(t.dataUrl)
        .then((res) => (res.ok ? (res.json() as Promise<LofterRow[]>) : []))
        .then((r) => setOtherRows((prev) => ({ ...prev, [t.id]: r })))
        .catch(() => {});
    }
  }, [searching, otherTerms]);

  const elsewhere = useMemo(() => {
    if (!searching) return [];
    return otherTerms.flatMap((t) => {
      const r = otherRows[t.id];
      if (!r) return [];
      const count = searchRows(
        fuzzy,
        r,
        r.map((row) => searchText(row, t.ended)),
        effective,
      ).length;
      return count > 0 ? [{ ...t, count }] : [];
    });
  }, [searching, otherTerms, otherRows, fuzzy, effective]);

  const partyOptions = Object.keys(counts.party)
    .sort()
    .map((p) => ({
      value: p,
      label: `${PARTY_NAMES[p as keyof typeof PARTY_NAMES] ?? p}`,
      count: counts.party[p] ?? 0,
    }));
  const verdictOptions = VERDICTS.filter((v) => v in counts.verdict).map((v) => ({
    value: v,
    label: verdictLabel(v, ended),
    count: counts.verdict[v] ?? 0,
  }));
  const outcomeOptions = AGREEMENT_OUTCOMES.filter((o) => o in counts.outcome).map((o) => ({
    value: o,
    label: agreement
      ? `${AGREEMENT_OUTCOME_PHRASES[o]} ${agreement.shortTitle ?? agreement.title}`
      : o,
    count: counts.outcome[o] ?? 0,
  }));

  const active = hasActiveFilters(effective);
  // Filtering and sorting need the full list; until it is here, do not show results from the first
  // page only.
  const waiting = (active || effective.sort !== '') && !allRows;
  const visible = waiting ? [] : matched.slice(0, shown);
  const matchCount = allRows ? matched.length : total;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-8 md:grid-cols-[16rem_minmax(0,1fr)]">
      <form
        role="search"
        aria-label="Sök och filtrera löften"
        className="space-y-5"
        onSubmit={(e) => e.preventDefault()}
      >
        <div>
          <label htmlFor="lofter-q" className="mb-1 block text-sm font-semibold">
            Sök bland löften
          </label>
          <Input
            id="lofter-q"
            type="search"
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              setShown(PAGE_SIZE);
            }}
          />
        </div>
        <CheckGroup
          legend="Parti"
          options={partyOptions}
          selected={filters.parties}
          onToggle={(v) => update({ parties: toggleValue(filters.parties, v) })}
        />
        <CheckGroup
          legend="Bedömning"
          options={verdictOptions}
          selected={filters.verdicts}
          onToggle={(v) => update({ verdicts: toggleValue(filters.verdicts, v) })}
        />
        {agreement && outcomeOptions.length > 0 && (
          <CheckGroup
            legend={`I ${agreement.shortTitle ?? agreement.title}`}
            options={outcomeOptions}
            selected={filters.outcomes}
            onToggle={(v) => update({ outcomes: toggleValue(filters.outcomes, v) })}
          />
        )}
        <div>
          <label htmlFor="lofter-area" className="mb-1 block text-sm font-semibold">
            Område
          </label>
          <select
            id="lofter-area"
            className={selectClass}
            value={filters.area}
            onChange={(e) => update({ area: e.target.value })}
          >
            <option value="">Alla områden</option>
            {areas.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </div>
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
      </form>

      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {waiting
              ? failed
                ? ''
                : 'Laddar löften…'
              : active
                ? `${matched.length} av ${total} löften`
                : `${total} löften`}
          </p>
          <label className="flex items-center gap-2 text-sm">
            Sortera efter
            <select
              className={cn(selectClass, 'w-auto')}
              // While not searching, title order is the default.
              value={!searching && filters.sort === 'titel' ? '' : filters.sort}
              onChange={(e) => update({ sort: e.target.value as LofterSort })}
            >
              <option value="">{searching ? 'Bästa träff' : 'Titel (A–Ö)'}</option>
              {searching && <option value="titel">Titel (A–Ö)</option>}
              <option value="omrade">Område</option>
              <option value="bedomning">Bedömning</option>
            </select>
          </label>
        </div>
        <div aria-live="polite">
          {elsewhere.map((t) => (
            <p key={t.id} className="mt-1 text-sm">
              <a
                href={`${t.href}${serializeFilters(effective)}`}
                className="underline underline-offset-2"
              >
                {t.count} {t.count === 1 ? 'träff' : 'träffar'} i perioden {t.id}
              </a>
            </p>
          ))}
        </div>
        {failed && (
          <p role="alert" className="mt-2 text-sm">
            Kunde inte ladda alla löften. Ladda om sidan för att söka, filtrera, sortera och se
            fler.
          </p>
        )}
        <ul className="mt-2 divide-y">
          {visible.map((r) => (
            <PromiseRow
              ended={ended}
              key={r.id}
              id={r.id}
              href={`${base}${promisePath(r.id)}`}
              title={r.title}
              area={r.area}
              verdict={r.verdict}
              aiTag={r.aiTag}
              outcome={r.outcome}
              agreement={agreement}
              chips={
                <span className="flex shrink-0 gap-1">
                  {r.parties.map((p) => (
                    <PartyChip
                      key={p}
                      party={p}
                      role={roles[p]}
                      size="inline"
                      title={PARTY_NAMES[p as keyof typeof PARTY_NAMES]}
                    />
                  ))}
                </span>
              }
            />
          ))}
          {visible.length === 0 && !waiting && (
            <li className="px-3 py-6 text-center text-sm text-muted-foreground">
              Inga löften matchar sökningen.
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
      </div>
    </div>
  );
}
