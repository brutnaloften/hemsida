import { useEffect, useMemo, useState } from 'react';
import { PromiseRow } from '@/components/PromiseRow';
import { Input } from '@/components/ui/input';
import {
  EMPTY_PARTY_FILTER,
  PARTY_KINDS,
  filterPartyRows,
  groupRows,
  hasActivePartyFilter,
  limitGroups,
  parsePartyQuery,
  partyFacetCounts,
  serializePartyQuery,
  type PartyFilter,
  type PartyKind,
  type PartyRow,
  type PartySort,
} from '@/lib/party-page';
import { toggleValue } from '@/lib/lofter-filter';
import { cn } from '@/lib/utils';
import {
  AGREEMENT_OUTCOMES,
  AGREEMENT_OUTCOME_PHRASES,
  VERDICTS,
  VERDICT_LABELS,
} from '@/schema/promise';

const PAGE_SIZE = 50;

interface Props {
  rows: PartyRow[];
  areas: string[];
  /** The agreement the party stands behind, only when the term has one. */
  agreement?: { shortTitle?: string; title: string };
}

const selectClass =
  'h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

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
            className="flex min-h-9 cursor-pointer items-center gap-2 rounded px-1 text-sm hover:bg-accent"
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

const KIND_LABELS: Record<PartyKind, string> = {
  vallofte: 'Vallöften',
  ovrigt: 'Övriga utfästelser',
};

export default function PartyList({ rows, areas, agreement }: Props) {
  const [filter, setFilter] = useState<PartyFilter>(EMPTY_PARTY_FILTER);
  const [shown, setShown] = useState(PAGE_SIZE);
  const [sort, setSort] = useState<PartySort>('titel');
  const [loaded, setLoaded] = useState(false);
  // The kind group only appears when the party has both kinds of rows.
  const bothKinds = rows.some((r) => r.other) && rows.some((r) => !r.other);

  // Read the URL once on mount (not in the initial state, to match the server render).
  useEffect(() => {
    const q = parsePartyQuery(window.location.search);
    // A value the sidebar does not offer (a verdict or area without promises, a kind when the
    // party has only one) would narrow the list behind an option the reader cannot untick.
    setFilter({
      ...q.filter,
      verdicts: q.filter.verdicts.filter((v) => rows.some((r) => r.verdict === v)),
      outcomes: agreement ? q.filter.outcomes.filter((o) => rows.some((r) => r.outcome === o)) : [],
      area: areas.includes(q.filter.area) ? q.filter.area : '',
      kinds: bothKinds ? q.filter.kinds : [],
    });
    setSort(q.sort);
    setLoaded(true);
    // Props are static build-time data, so the URL is read exactly once.
  }, []);

  // Keep the URL in sync so a filtered view can be shared; never before it has been read.
  useEffect(() => {
    if (!loaded) return;
    const qs = serializePartyQuery(filter, sort);
    if (qs !== window.location.search) {
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${qs}${window.location.hash}`,
      );
    }
  }, [loaded, filter, sort]);
  const update = (patch: Partial<PartyFilter>) => {
    setFilter((f) => ({ ...f, ...patch }));
    setShown(PAGE_SIZE);
  };

  const matched = useMemo(() => filterPartyRows(rows, filter), [rows, filter]);
  const groups = useMemo(
    () => limitGroups(groupRows(matched, sort), shown),
    [matched, sort, shown],
  );

  const counts = useMemo(() => partyFacetCounts(rows, filter), [rows, filter]);

  // Options come from all rows, so a ticked or empty option never disappears while filtering.
  const verdictOptions = VERDICTS.filter((v) => rows.some((r) => r.verdict === v)).map((v) => ({
    value: v,
    label: VERDICT_LABELS[v],
    count: counts.verdict[v],
  }));
  const outcomeOptions = AGREEMENT_OUTCOMES.filter((o) => rows.some((r) => r.outcome === o)).map(
    (o) => ({
      value: o,
      label: agreement
        ? `${AGREEMENT_OUTCOME_PHRASES[o]} ${agreement.shortTitle ?? agreement.title}`
        : o,
      count: counts.outcome[o],
    }),
  );
  const kindOptions = bothKinds
    ? PARTY_KINDS.map((k) => ({ value: k, label: KIND_LABELS[k], count: counts.kind[k] }))
    : [];
  const active = hasActivePartyFilter(filter);
  const shownCount = groups.reduce((n, g) => n + g.rows.length, 0);

  return (
    <div className="grid grid-cols-1 gap-8 md:grid-cols-[16rem_minmax(0,1fr)]">
      <form
        role="search"
        aria-label="Filtrera partiets löften"
        className="space-y-5"
        onSubmit={(e) => e.preventDefault()}
      >
        <div>
          <label htmlFor="party-q" className="mb-1 block text-sm font-semibold">
            Sök i titlar
          </label>
          <Input
            id="party-q"
            type="search"
            value={filter.q}
            onChange={(e) => update({ q: e.target.value })}
          />
        </div>
        <CheckGroup
          legend="Bedömning"
          options={verdictOptions}
          selected={filter.verdicts}
          onToggle={(v) => update({ verdicts: toggleValue(filter.verdicts, v) })}
        />
        {agreement && outcomeOptions.length > 0 && (
          <CheckGroup
            legend={`I ${agreement.shortTitle ?? agreement.title}`}
            options={outcomeOptions}
            selected={filter.outcomes}
            onToggle={(v) => update({ outcomes: toggleValue(filter.outcomes, v) })}
          />
        )}
        {kindOptions.length > 0 && (
          <CheckGroup
            legend="Typ"
            options={kindOptions}
            selected={filter.kinds}
            onToggle={(v) => update({ kinds: toggleValue(filter.kinds, v) })}
          />
        )}
        <div>
          <label htmlFor="party-area" className="mb-1 block text-sm font-semibold">
            Område
          </label>
          <select
            id="party-area"
            className={selectClass}
            value={filter.area}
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
            className="h-10 rounded-md border border-input bg-background px-4 text-sm font-medium hover:bg-accent"
            onClick={() => {
              setFilter(EMPTY_PARTY_FILTER);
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
            {active ? `${matched.length} av ${rows.length} löften` : `${rows.length} löften`}
          </p>
          <label className="flex items-center gap-2 text-sm">
            Sortera efter
            <select
              className={cn(selectClass, 'w-auto')}
              value={sort}
              onChange={(e) => {
                setSort(e.target.value as PartySort);
                setShown(PAGE_SIZE);
              }}
            >
              <option value="titel">Titel (A–Ö)</option>
              <option value="bedomning">Bedömning</option>
            </select>
          </label>
        </div>
        {groups.map((g) => (
          <section key={g.area ?? 'other'} className="mt-5">
            <h3 className="mb-2 text-base font-semibold">
              {g.area ?? 'Övriga utfästelser'}{' '}
              <span className="text-sm font-normal text-muted-foreground">
                {g.rows.length} {g.rows.length === 1 ? 'löfte' : 'löften'}
              </span>
            </h3>
            {g.area === null && (
              <p className="mb-2 text-sm text-muted-foreground">
                Utfästelser som partiet gjort utanför valmanifestet.
              </p>
            )}
            <ul className="divide-y rounded-md border">
              {g.rows.map((r) => (
                <PromiseRow
                  key={r.id}
                  id={r.id}
                  href={r.href}
                  title={r.title}
                  page={r.page}
                  verdict={r.verdict}
                  assessedBy={r.assessedBy}
                  outcome={r.outcome}
                  agreement={agreement}
                />
              ))}
            </ul>
          </section>
        ))}
        {matched.length === 0 && (
          <p className="mt-4 rounded-md border px-3 py-6 text-center text-sm text-muted-foreground">
            Inga löften matchar filtren.
          </p>
        )}
        {shownCount < matched.length && (
          <button
            type="button"
            className="mt-4 h-10 rounded-md border border-input bg-background px-4 text-sm font-medium hover:bg-accent"
            onClick={() => setShown(shownCount + PAGE_SIZE)}
          >
            Visa fler ({matched.length - shownCount} kvar)
          </button>
        )}
      </div>
    </div>
  );
}
