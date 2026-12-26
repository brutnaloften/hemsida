// @vitest-environment jsdom
import { act, createRef, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BalanceView } from '@/components/budget/BalanceView';
import { DrillView } from '@/components/budget/DrillView';
import { LeafView } from '@/components/budget/LeafView';
import type { Personal } from '@/components/budget/types';
import { balanceFrom, type BudgetNode } from '@/lib/budget/core';
import { DEFAULT_INPUTS, estimateFor, revenuePartOf } from '@/lib/budget/salary-view';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const node = (id: string, name: string, value: number, kind: 'group' | 'leaf'): BudgetNode => ({
  id,
  name,
  href: `/budget/stat/inkomster/${id.replace(':', '-')}/`,
  value,
  kind,
});
// Gross huvudgrupper (sum 2 000) are larger than the net side total (1 000), like the real data.
const skatter: BudgetNode = {
  ...node('rev:skatter', 'Skatter, netto', 1000, 'group'),
  children: [
    node('rev:1100', 'Skatt på inkomst', 900, 'group'),
    node('rev:1200', 'Socialavgifter', 500, 'group'),
    node('rev:1300', 'Skatt på kapital', 300, 'group'),
    node('rev:1400', 'Skatt på konsumtion', 300, 'group'),
  ],
};
const SIDE_TOTAL = 1000;

const breakdown = estimateFor({ ...DEFAULT_INPUTS, monthly: '40000' }, 2026)!.breakdown;
const personal = (on: boolean, period: Personal['period'] = 'year'): Personal => ({
  panel: null,
  period,
  total: on ? breakdown.total : null,
  revenue: on ? (id) => revenuePartOf(breakdown, id) : null,
});

let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
});
afterEach(() => host.remove());

async function render(el: ReactElement) {
  const r = createRoot(host);
  await act(async () => r.render(el));
  return r;
}
// The accessible name starts with the tile's own visible name, then its value, space-separated
// (P7, hemsida-o86) — match on that leading "name " prefix.
const label = (name: string) =>
  host.querySelector(`a[aria-label^="${name} "]`)?.getAttribute('aria-label') ?? '';
const noop = () => {};
const common = {
  crumbs: [],
  years: [],
  onYear: noop,
  onOpen: noop,
  onCrumb: noop,
  h1Ref: createRef<HTMLHeadingElement>(),
};

describe('revenue boxes in kr mode', () => {
  it('DrillView: only covered boxes get a kr figure, from the breakdown', async () => {
    const r = await render(
      <DrillView
        {...common}
        node={skatter}
        side="inkomster"
        year={2026}
        sideTotal={SIDE_TOTAL}
        preliminary={false}
        personal={personal(true)}
      />,
    );
    expect(label('Skatt på inkomst')).toContain('Din del:');
    expect(label('Socialavgifter')).toContain('Din del:');
    expect(label('Skatt på konsumtion')).toContain('Din del:');
    // 1300 is not covered by the estimate: percent only, no pro rata share.
    expect(label('Skatt på kapital')).not.toContain('Din del');
    expect(label('Skatt på kapital')).toContain('procent');
    // The three boxes add up to the breakdown total, not to twice it.
    const sum = ['rev:1100', 'rev:1200', 'rev:1400'].reduce(
      (s, id) => s + revenuePartOf(breakdown, id)!,
      0,
    );
    expect(sum).toBeCloseTo(breakdown.total);
    await act(async () => r.unmount());
  });

  it('DrillView: stays in percent without an estimate', async () => {
    const r = await render(
      <DrillView
        {...common}
        node={skatter}
        side="inkomster"
        year={2026}
        sideTotal={SIDE_TOTAL}
        preliminary={false}
        personal={personal(false)}
      />,
    );
    expect(host.innerHTML).not.toContain('Din del');
    await act(async () => r.unmount());
  });

  it('BalanceView: Skatter netto shows kr, uncovered boxes and saldo do not', async () => {
    const spending: BudgetNode = {
      id: 'root:utgifter',
      name: 'Utgifter',
      href: '/u/',
      value: 1100,
      kind: 'group',
      children: [node('uo:1', 'Rikets styrelse', 1100, 'group')],
    };
    const revenue: BudgetNode = {
      id: 'root:inkomster',
      name: 'Inkomster',
      href: '/i/',
      value: 1100,
      kind: 'group',
      children: [skatter, node('rev:2000', 'Statens verksamhet', 100, 'group')],
    };
    const balance = balanceFrom(
      2026,
      { utgifter: 1200, inkomster: 1100, saldo: -100 } as never,
      spending,
      revenue,
    );
    const r = await render(
      <BalanceView
        {...common}
        balance={balance}
        years={[]}
        preliminary={false}
        personal={personal(true)}
      />,
    );
    expect(label('Skatter, netto')).toContain('Din del:');
    expect(label('Statens verksamhet')).not.toContain('Din del');
    expect(label('Rikets styrelse')).toContain('Din del:');
    // The saldo box is a plain (non-link) tile, so it has `title`, not `aria-label` — select on
    // `title`, which it shares with the link boxes (the same accessible-name string, P7).
    const saldo = [...host.querySelectorAll('[title]')].find((e) =>
      e.getAttribute('title')?.startsWith(balance.saldo.name),
    );
    expect(saldo).toBeDefined();
    expect(saldo?.getAttribute('title') ?? '').not.toContain('Din del');
    await act(async () => r.unmount());
  });

  it('LeafView: a covered revenue leaf shows Din del, an uncovered one does not', async () => {
    for (const [n, expected] of [
      [node('rev:1400', 'Skatt på konsumtion', 300, 'leaf'), true],
      [node('rev:1300', 'Skatt på kapital', 300, 'leaf'), false],
    ] as const) {
      const r = await render(
        <LeafView
          {...common}
          node={n}
          parent={skatter}
          side="inkomster"
          year={2026}
          sideTotal={SIDE_TOTAL}
          personal={personal(true)}
        />,
      );
      expect(host.textContent?.includes('Din del:')).toBe(expected);
      await act(async () => r.unmount());
    }
  });

  it("tile accessible name starts with the tile's own full visible text, name and value space-separated exactly as rendered (axe label-content-name-mismatch, hemsida-o86)", async () => {
    const spending: BudgetNode = {
      id: 'root:utgifter',
      name: 'Utgifter',
      href: '/u/',
      value: 1100,
      kind: 'group',
      children: [node('uo:1', 'Rikets styrelse', 1100, 'group')],
    };
    const revenue: BudgetNode = {
      id: 'root:inkomster',
      name: 'Inkomster',
      href: '/i/',
      value: 1100,
      kind: 'group',
      children: [skatter, node('rev:2000', 'Statens verksamhet', 100, 'group')],
    };
    const balance = balanceFrom(
      2026,
      { utgifter: 1200, inkomster: 1100, saldo: -100 } as never,
      spending,
      revenue,
    );
    // Every box with a title has an accessible name (title/aria-label are the same string, P7).
    // Read the actual rendered text of the content block (the aria-hidden span that holds the
    // name and value spans) rather than re-deriving it, so a regression that drops the space
    // between the name and value spans (the axe-reported bug) makes this fail: the accessible
    // name must start with exactly that rendered text, space included, followed by ":".
    const assertBoxesStartWithTheirVisibleText = () => {
      const boxes = [...host.querySelectorAll('[title]')];
      expect(boxes.length).toBeGreaterThan(0);
      let checked = 0;
      for (const box of boxes) {
        const contentEl = box.querySelector('[aria-hidden="true"]');
        const visibleText = contentEl?.textContent ?? '';
        if (visibleText === '') continue; // tiny tiles render no label at all
        checked += 1;
        const title = box.getAttribute('title') ?? '';
        expect(title.startsWith(`${visibleText}:`)).toBe(true);
        // Non-saldo tiles show a name span: the visible text must start with it followed by a
        // real space, not glued directly to the value (the exact bug axe flagged).
        const nameEl = contentEl?.querySelector('.font-semibold');
        if (nameEl?.textContent) {
          expect(visibleText.startsWith(`${nameEl.textContent} `)).toBe(true);
        }
      }
      expect(checked).toBeGreaterThan(0);
    };

    let r = await render(
      <BalanceView
        {...common}
        balance={balance}
        years={[]}
        preliminary={false}
        personal={personal(true)}
      />,
    );
    assertBoxesStartWithTheirVisibleText();
    await act(async () => r.unmount());

    r = await render(
      <DrillView
        {...common}
        node={skatter}
        side="inkomster"
        year={2026}
        sideTotal={SIDE_TOTAL}
        preliminary={false}
        personal={personal(true)}
      />,
    );
    assertBoxesStartWithTheirVisibleText();
    await act(async () => r.unmount());
  });

  it('per månad: aria text, table header, and the leaf use the monthly amount', async () => {
    const monthly = (id: string) => (revenuePartOf(breakdown, id) ?? 0) / 12;
    const p: Personal = {
      panel: null,
      period: 'month',
      total: breakdown.total / 12,
      revenue: (id) => (revenuePartOf(breakdown, id) === null ? null : monthly(id)),
    };
    let r = await render(
      <DrillView
        {...common}
        node={skatter}
        side="inkomster"
        year={2026}
        sideTotal={SIDE_TOTAL}
        preliminary={false}
        personal={p}
      />,
    );
    expect(label('Skatt på konsumtion')).toContain('per månad');
    expect(label('Skatt på konsumtion')).not.toContain('per år');
    expect(host.textContent).toContain('Din del (kr per månad)');
    await act(async () => r.unmount());

    r = await render(
      <LeafView
        {...common}
        node={node('rev:1400', 'Skatt på konsumtion', 300, 'leaf')}
        parent={skatter}
        side="inkomster"
        year={2026}
        sideTotal={SIDE_TOTAL}
        personal={p}
      />,
    );
    const line = [...host.querySelectorAll('p')].find((e) =>
      e.textContent?.startsWith('Din del:'),
    )!;
    // The visible figure is hidden from screen readers, which hear the words instead (not both).
    expect(line.querySelector('[aria-hidden="true"]')!.textContent).toMatch(/^≈\s[\d\s]+\skr$/);
    expect(line.querySelector('.sr-only')!.textContent).toMatch(/^ungefär [\d\s]+ kronor$/);
    expect(line.textContent).toMatch(/per månad$/);
    await act(async () => r.unmount());
  });

  it('DrillView: explains a negative part (1100 at a low salary), and only then', async () => {
    const low = estimateFor({ ...DEFAULT_INPUTS, monthly: '15000' }, 2026)!.breakdown;
    for (const [b, expected] of [
      [low, revenuePartOf(low, 'rev:1100')! < 0],
      [breakdown, revenuePartOf(breakdown, 'rev:1100')! < 0],
    ] as const) {
      const r = await render(
        <DrillView
          {...common}
          node={skatter}
          side="inkomster"
          year={2026}
          sideTotal={SIDE_TOTAL}
          preliminary={false}
          personal={{ ...personal(true), revenue: (id) => revenuePartOf(b, id) }}
        />,
      );
      expect(host.textContent?.includes('En negativ del betyder')).toBe(expected);
      await act(async () => r.unmount());
    }
    expect(revenuePartOf(low, 'rev:1100')!).toBeLessThan(0);
  });
});
