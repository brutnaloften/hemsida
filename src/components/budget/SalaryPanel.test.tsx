// @vitest-environment jsdom
import { act, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SalaryPanel, usePersistedSalary } from '@/components/budget/SalaryPanel';
import { SALARY_STORAGE_KEY } from '@/lib/budget/salary-storage';
import { DEFAULT_INPUTS, estimateFor } from '@/lib/budget/salary-view';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Harness({
  year,
  navKey = 'a',
  remount = false,
}: {
  year: number;
  navKey?: string;
  /** Remount the panel on every navigation, as the island does when the view changes. */
  remount?: boolean;
}) {
  const [state, setState] = usePersistedSalary(navKey);
  const estimate = useMemo(
    () =>
      state.applied === null
        ? null
        : estimateFor({ ...state.inputs, monthly: state.applied }, year),
    [state, year],
  );
  return (
    <SalaryPanel
      key={remount ? navKey : undefined}
      state={state}
      onChange={setState}
      estimate={estimate}
      year={year}
    />
  );
}

let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  host.remove();
});

async function openPanel() {
  await act(async () =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Vad betalar jag?')!.click(),
  );
}

function expanded() {
  return host.querySelector('button[aria-controls]')!.getAttribute('aria-expanded');
}

function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('SalaryPanel', () => {
  it('shows the estimate with the honesty copy and keeps the salary out of the URL and sessionStorage', async () => {
    const root = createRoot(host);
    await act(async () => root.render(<Harness year={2026} />));
    await openPanel();
    const input = host.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
    await act(async () => type(input, '41 237'));
    await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());

    const status = host.querySelector('[role="status"]')!;
    expect(status.textContent).toMatch(/^Ungefär .* per år av det du och din arbetsgivare/);
    expect(host.textContent).toContain('Det här är en grov uppskattning, inte din faktiska skatt.');
    expect(host.textContent).toMatch(
      /Uppgiften\s+sparas bara i din webbläsare på den här enheten och skickas aldrig någonstans\.\s+Knappen\s+Rensa tar bort den\./,
    );
    expect(host.textContent).toContain('Arbetsgivaravgifter (statens del)');

    const needles = ['41237', '41 237', '494844', '494 844'];
    const hay = [window.location.href, JSON.stringify({ ...sessionStorage })].join('\n');
    for (const n of needles) expect(hay).not.toContain(n);
    expect(sessionStorage.length).toBe(0);
    expect(Object.keys(localStorage)).toEqual([SALARY_STORAGE_KEY]);

    await act(async () =>
      [...host.querySelectorAll('button')].find((b) => b.textContent === 'Rensa')!.click(),
    );
    expect(host.querySelector('[role="status"]')!.textContent).toBe('');
    expect(input.value).toBe('');
    expect(localStorage.length).toBe(0);
    await act(async () => root.unmount());
  });

  it('restores the estimate after a remount (leaf navigation) with the panel collapsed', async () => {
    let root = createRoot(host);
    await act(async () => root.render(<Harness year={2026} />));
    await openPanel();
    await act(async () =>
      type(host.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!, '41237'),
    );
    await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    const before = host.querySelector('[role="status"]')!.textContent;
    expect(before).toMatch(/^Ungefär/);
    await act(async () => root.unmount());

    host.replaceChildren();
    root = createRoot(host);
    await act(async () => root.render(<Harness year={2026} />));
    expect(expanded()).toBe('false');
    expect(host.querySelector('[role="status"]')!.textContent).toBe(before);
    expect(host.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!.value).toBe('41237');
    await act(async () => root.unmount());
  });

  it('collapses when the view changes but keeps the estimate', async () => {
    const root = createRoot(host);
    await act(async () => root.render(<Harness year={2026} navKey="a" />));
    await openPanel();
    expect(expanded()).toBe('true');
    await act(async () => root.render(<Harness year={2026} navKey="b" />));
    expect(expanded()).toBe('false');
    await act(async () => root.unmount());
  });

  it('switches between per år and per månad and persists the choice', async () => {
    let root = createRoot(host);
    await act(async () => root.render(<Harness year={2026} />));
    await openPanel();
    await act(async () =>
      type(host.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!, '41237'),
    );
    await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    const status = () => host.querySelector('[role="status"]')!.textContent!;
    const yearly = status();
    expect(yearly).toMatch(/per år av det du/);
    const radio = (label: string) =>
      [...host.querySelectorAll('label')]
        .find((l) => l.textContent === label)!
        .querySelector<HTMLInputElement>('input')!;
    expect(radio('per år').checked).toBe(true);

    await act(async () => radio('per månad').click());
    const monthly = status();
    expect(monthly).toMatch(/per månad av det du/);
    const num = (t: string) => Number(t.match(/Ungefär ([\d\s]+)\skr/)![1].replace(/\D/g, ''));
    expect(Math.abs(num(monthly) - num(yearly) / 12)).toBeLessThanOrEqual(10);
    expect(JSON.parse(localStorage.getItem(SALARY_STORAGE_KEY)!).period).toBe('month');
    await act(async () => root.unmount());

    host.replaceChildren();
    root = createRoot(host);
    await act(async () => root.render(<Harness year={2026} />));
    expect(radio('per månad').checked).toBe(true);
    expect(status()).toBe(monthly);
    await act(async () => root.unmount());
  });

  it('does not round a small monthly total down to "0 kronor"', async () => {
    const root = createRoot(host);
    await act(async () => root.render(<Harness year={2026} />));
    await openPanel();
    await act(async () =>
      type(host.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!, '100'),
    );
    await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    const status = () => host.querySelector('[role="status"]')!.textContent!;
    expect(status()).toMatch(/^Ungefär .* per år av det du/);
    await act(async () =>
      [...host.querySelectorAll('label')]
        .find((l) => l.textContent === 'per månad')!
        .querySelector<HTMLInputElement>('input')!
        .click(),
    );
    expect(status()).toMatch(/^Ungefär .* per månad av det du/);
    expect(status()).not.toMatch(/ungefär 0 kronor/);
    await act(async () => root.unmount());
  });

  it('loads a value stored before the period existed as per år, and keeps it on mount', async () => {
    const old = JSON.stringify({
      monthly: '41237',
      consumption: '85',
      vat: '11,4',
      applied: '41237',
    });
    localStorage.setItem(SALARY_STORAGE_KEY, old);
    const root = createRoot(host);
    await act(async () => root.render(<Harness year={2026} />));
    expect(host.querySelector('[role="status"]')!.textContent).toMatch(/per år av det du/);
    expect(JSON.parse(localStorage.getItem(SALARY_STORAGE_KEY)!)).toEqual({
      ...JSON.parse(old),
      period: 'year',
    });
    await act(async () => root.unmount());
  });

  it('does not touch storage on the initial mount', async () => {
    const spy = vi.spyOn(Storage.prototype, 'removeItem');
    const root = createRoot(host);
    await act(async () => root.render(<Harness year={2026} />));
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    await act(async () => root.unmount());
  });

  it('ignores corrupt or old stored values', async () => {
    for (const bad of ['{not json', '"x"', '{"monthly":5}', '{"monthly":"1","consumption":"85"}']) {
      localStorage.setItem(SALARY_STORAGE_KEY, bad);
      const root = createRoot(host);
      await act(async () => root.render(<Harness year={2026} />));
      expect(host.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!.value).toBe('');
      expect(host.querySelector('[role="status"]')!.textContent).toBe('');
      await act(async () => root.unmount());
      host.replaceChildren();
    }
  });

  it('keeps "Ändra antaganden" open across a remount and states the default assumptions', async () => {
    const root = createRoot(host);
    await act(async () => root.render(<Harness year={2026} navKey="a" remount />));
    await openPanel();
    const details = host.querySelector('details')!;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain(
      `Standardvärdena är ${DEFAULT_INPUTS.consumption} procent och ${DEFAULT_INPUTS.vat} procent`,
    );
    await act(async () => {
      details.open = true;
      details.dispatchEvent(new Event('toggle'));
    });
    await act(async () => root.render(<Harness year={2026} navKey="b" remount />));
    expect(expanded()).toBe('false');
    await openPanel();
    expect(host.querySelector('details')!.open).toBe(true);
    await act(async () => root.unmount());
  });

  it('lets the assumptions be edited', async () => {
    const root = createRoot(host);
    await act(async () => root.render(<Harness year={2026} />));
    await openPanel();
    const [salary, consumption] = [...host.querySelectorAll<HTMLInputElement>('input')];
    await act(async () => type(salary, '40000'));
    await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    const before = host.querySelector('[role="status"]')!.textContent;
    await act(async () => type(consumption, '0'));
    expect(host.querySelector('[role="status"]')!.textContent).not.toBe(before);
    await act(async () => root.unmount());
  });
});
