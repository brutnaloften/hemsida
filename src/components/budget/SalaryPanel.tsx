import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { clearSalary, loadSalary, saveSalary } from '@/lib/budget/salary-storage';
import {
  DEFAULT_INPUTS,
  fallbackNotice,
  formatPart,
  formatTotal,
  krWords,
  maxVatPercent,
  perPeriod,
  periodLabel,
  type Period,
  type Estimate,
  type SalaryInputs,
} from '@/lib/budget/salary-view';

/**
 * What the island keeps about the salary panel (P8). The inputs and the applied value are mirrored
 * to localStorage (see salary-storage.ts) by the island; `open` is never stored. Nothing here is
 * written to the URL or sessionStorage or sent anywhere.
 */
export type SalaryState = {
  open: boolean;
  inputs: SalaryInputs;
  /** The monthly salary the estimate was computed for; null until "Räkna". */
  applied: string | null;
  /** Whether kr amounts are shown per year (default) or per month. Persisted with the estimate. */
  period: Period;
  /**
   * Whether "Ändra antaganden" is expanded. Kept here, not in the <details>, so it survives the
   * panel's remount when the view changes; never stored.
   */
  assumptionsOpen: boolean;
};

export const INITIAL_SALARY_STATE: SalaryState = {
  open: false,
  inputs: DEFAULT_INPUTS,
  applied: null,
  period: 'year',
  assumptionsOpen: false,
};

/**
 * The salary state, mirrored to localStorage. The stored value is read after mount (so the server
 * HTML and the first client render match) and every change is written back; Rensa removes it. The
 * panel closes whenever `navKey` changes (drill, year change), and starts closed on every page load.
 */
export function usePersistedSalary(navKey: string) {
  const [state, setState] = useState<SalaryState>(INITIAL_SALARY_STATE);
  const loaded = useRef(false);
  const isFirstSave = useRef(true);
  useEffect(() => {
    const s = loadSalary();
    if (s) {
      const { applied, period, ...inputs } = s;
      setState((prev) => ({ ...prev, inputs, applied, period }));
    }
    loaded.current = true;
  }, []);
  useEffect(() => {
    // The first run is the initial state, before the stored value has been applied: saving it would
    // delete the stored value and rewrite it. Only changes after that are written back.
    if (isFirstSave.current) {
      isFirstSave.current = false;
      return;
    }
    if (!loaded.current) return;
    if (state.applied === null && state.inputs.monthly.trim() === '' && state.period === 'year') {
      clearSalary();
    } else saveSalary({ ...state.inputs, applied: state.applied, period: state.period });
  }, [state.inputs, state.applied, state.period]);
  useEffect(() => {
    setState((prev) => (prev.open ? { ...prev, open: false } : prev));
  }, [navKey]);
  return [state, setState] as const;
}

type Props = {
  state: SalaryState;
  onChange: (next: SalaryState) => void;
  /** The estimate for the year on screen, or null when none is applied or the input is invalid. */
  estimate: Estimate | null;
  year: number;
};

const FIELD =
  'h-9 rounded-md border border-input bg-background px-2 text-sm tabular-nums focus-visible:outline-2 focus-visible:outline-ring';

/**
 * The disclosure button "Vad betalar jag?" and its panel (P8). Rendered inside the controls row:
 * the panel takes the full width of the row, under the other controls, so the treemap stays visible.
 */
export function SalaryPanel({ state, onChange, estimate, year }: Props) {
  const id = useId();
  const panelId = `${id}-panel`;
  const { open, inputs, applied, period } = state;
  const set = (patch: Partial<SalaryInputs>) =>
    onChange({ ...state, inputs: { ...inputs, ...patch } });
  const apply = () =>
    onChange({ ...state, applied: inputs.monthly.trim() === '' ? null : inputs.monthly });
  const clear = () => onChange({ ...state, inputs: { ...inputs, monthly: '' }, applied: null });
  const unit = periodLabel(period);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    apply();
  };
  const maxVat = String(Math.floor(maxVatPercent(year) * 10) / 10).replace('.', ',');
  const b = estimate?.breakdown;
  const fallback = b ? fallbackNotice(b) : null;
  const total = b ? perPeriod(b.total, period) : 0;
  const headline = b
    ? total < (period === 'month' ? 5 : 50)
      ? `Din del av statens budget är ungefär 0 kronor ${unit} (uppskattning för ${year}): avdragen är lika stora som det du betalar in.`
      : `Ungefär ${formatTotal(total, period)} ${unit} av det du och din arbetsgivare betalar går till statens budget (uppskattning för ${year}).`
    : '';
  const invalidSalary = applied !== null && !estimate;

  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => onChange({ ...state, open: !open })}
        className="h-9 rounded-md border border-input bg-background px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring"
      >
        Vad betalar jag?
      </button>
      <div id={panelId} hidden={!open} className="basis-full rounded-md border p-4">
        <h2 className="text-base font-semibold">Vad betalar jag till staten?</h2>
        <form onSubmit={submit} className="mt-3 flex flex-wrap items-end gap-3">
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-monthly`} className="text-sm font-medium">
              Månadslön före skatt
            </label>
            <div className="flex items-center gap-2">
              <input
                id={`${id}-monthly`}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                value={inputs.monthly}
                onChange={(e) => set({ monthly: e.target.value })}
                onBlur={apply}
                aria-invalid={invalidSalary}
                aria-describedby={invalidSalary ? `${id}-error` : undefined}
                placeholder="35 000"
                className={`${FIELD} w-32`}
              />
              <span className="text-sm">kr</span>
            </div>
          </div>
          <button
            type="submit"
            className="h-9 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            Räkna
          </button>
        </form>
        {invalidSalary && (
          <p id={`${id}-error`} role="alert" className="mt-2 text-sm text-destructive">
            Skriv lönen som ett tal, till exempel 35 000.
          </p>
        )}

        <div role="status" aria-live="polite" aria-atomic="true">
          {b && (
            <>
              <p className="mt-4 max-w-prose">{headline}</p>
              {fallback && <p className="mt-1 text-sm text-muted-foreground">{fallback}</p>}
              <dl className="mt-3 max-w-md divide-y text-sm">
                {b.components.map((c) => (
                  <div key={c.id} className="flex justify-between gap-4 py-1.5">
                    <dt>
                      {c.amount < 0 ? '– ' : ''}
                      {c.label}
                    </dt>
                    <dd className="tabular-nums whitespace-nowrap">
                      <span className="sr-only">
                        {krWords(perPeriod(Math.abs(c.amount), period))}
                      </span>
                      <span aria-hidden="true">
                        {formatPart(perPeriod(Math.abs(c.amount), period))}
                      </span>
                    </dd>
                  </div>
                ))}
              </dl>
            </>
          )}
        </div>

        <details
          className="mt-4"
          open={state.assumptionsOpen}
          onToggle={(e) => {
            const opened = e.currentTarget.open;
            if (opened !== state.assumptionsOpen) onChange({ ...state, assumptionsOpen: opened });
          }}
        >
          <summary className="cursor-pointer text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">
            Ändra antaganden
          </summary>
          <div className="mt-2 flex flex-col gap-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor={`${id}-consumption`}>
                Andel av lönen efter skatt som du handlar för
              </label>
              <input
                id={`${id}-consumption`}
                type="text"
                inputMode="decimal"
                value={inputs.consumption}
                onChange={(e) => set({ consumption: e.target.value })}
                aria-invalid={estimate?.invalid.consumption ?? false}
                className={`${FIELD} w-20`}
              />
              <span>%</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor={`${id}-vat`}>Genomsnittlig moms på det du handlar</label>
              <input
                id={`${id}-vat`}
                type="text"
                inputMode="decimal"
                value={inputs.vat}
                onChange={(e) => set({ vat: e.target.value })}
                aria-invalid={estimate?.invalid.vat ?? false}
                className={`${FIELD} w-20`}
              />
              <span>%</span>
            </div>
            {estimate && (estimate.invalid.consumption || estimate.invalid.vat) && (
              <p className="max-w-prose text-muted-foreground">
                Ett antagande är utanför det som går att räkna med (andelen 0 till 100 procent,
                momsen 0 till {maxVat} procent), så standardvärdet används för det.
              </p>
            )}
            <p className="max-w-prose text-muted-foreground">
              Båda är antaganden, inte officiella siffror. Standardvärdena är{' '}
              {DEFAULT_INPUTS.consumption} procent och {DEFAULT_INPUTS.vat} procent i genomsnitt.
            </p>
          </div>
        </details>

        <h3 className="mt-4 text-sm font-semibold">Så räknar vi</h3>
        <p className="mt-1 max-w-prose text-sm">
          Det här är en grov uppskattning, inte din faktiska skatt. Den bygger på skattereglerna för{' '}
          {b ? b.paramsYear : year} och antagandena ovan. Kommunalskatten räknas inte med, eftersom
          den går till kommunen och regionen, inte till staten. Beloppen i rutorna visar hur din del
          skulle fördelas om den följde samma proportioner som statens utgifter. Uppgiften sparas
          bara i din webbläsare på den här enheten och skickas aldrig någonstans. Knappen Rensa tar
          bort den. Per månad är beloppen årsbeloppet delat med tolv, avrundat till närmaste tio
          kronor.
        </p>
        <p className="mt-2 max-w-prose text-sm">
          Av arbetsgivaravgifterna räknas bara statens del med, inte pensionsdelen som går till
          AP-fonderna. Jobbskatteavdraget dras av, eftersom staten betalar tillbaka det till
          kommunerna.
        </p>

        <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2">
          <button
            type="button"
            onClick={clear}
            className="h-9 rounded-md border border-input bg-background px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring"
          >
            Rensa
          </button>
          <fieldset className="flex items-center gap-3 text-sm">
            <legend className="sr-only">Visa beloppen</legend>
            {(['year', 'month'] as const).map((p) => (
              <label key={p} className="flex items-center gap-1.5">
                <input
                  type="radio"
                  name={`${id}-period`}
                  checked={period === p}
                  onChange={() => onChange({ ...state, period: p })}
                />
                {periodLabel(p)}
              </label>
            ))}
          </fieldset>
        </div>
      </div>
    </>
  );
}
