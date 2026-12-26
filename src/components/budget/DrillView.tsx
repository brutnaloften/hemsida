import { useCallback, useMemo, type MouseEvent, type Ref } from 'react';
import { Breadcrumbs, type Crumb } from '@/components/budget/Breadcrumbs';
import { DataTable } from '@/components/budget/DataTable';
import { MinusStrip } from '@/components/budget/MinusStrip';
import { PrelimBadge } from '@/components/budget/PrelimBadge';
import { makeBoxes, Treemap } from '@/components/budget/Treemap';
import { LABEL_WIDTH } from '@/components/budget/BalanceView';
import type { Advanced, OpenHandler, Personal } from '@/components/budget/types';
import { YearSelect, type YearOption } from '@/components/budget/YearSelect';
import {
  formatAmountWords,
  formatMdkr,
  formatPercentWords,
  formatPercent,
  shareOf,
} from '@/lib/budget/format';
import { formatPart, krWords, partOf, periodLabel } from '@/lib/budget/salary-view';
import { sideGap, splitChildren, type BudgetNode } from '@/lib/budget/core';
import { revenueExplanation } from '@/lib/budget/revenue-labels';
import { FRAME_ASPECT, layoutNodes } from '@/lib/budget/treemap';

type Props = {
  node: BudgetNode;
  side: 'utgifter' | 'inkomster';
  year: number;
  /** statens utgifter / inkomster for the year: the base of the "av statens ..." share. */
  sideTotal: number;
  crumbs: Crumb[];
  years: YearOption[];
  /** Revenue is preliminary for this year and the view is on the revenue side. */
  preliminary: boolean;
  onYear: (year: number) => void;
  onOpen: OpenHandler;
  onCrumb: (crumb: Crumb, event: MouseEvent<HTMLAnchorElement>) => void;
  h1Ref: Ref<HTMLHeadingElement>;
  personal?: Personal;
  advanced?: Advanced;
};

/** One template for every drill level on both sides (P3): the children of a node as a treemap. */
export function DrillView({
  node,
  side,
  year,
  sideTotal,
  crumbs,
  years,
  preliminary,
  onYear,
  onOpen,
  onCrumb,
  h1Ref,
  personal,
  advanced,
}: Props) {
  const split = useMemo(() => splitChildren(node), [node]);
  const sideLabel = side === 'utgifter' ? 'statens utgifter' : 'statens inkomster';
  const value = node.value ?? 0;
  // The root's total is the sum of its boxes; the "av statens ..." share below is taken of the side
  // total, which can be larger. Say so instead of leaving two different numbers unexplained.
  const gap = node.id.startsWith('root:') ? sideGap(side, value, sideTotal) : undefined;
  const explanation = side === 'inkomster' ? revenueExplanation(node.id) : undefined;
  const caption =
    split.strip.length === 0 || split.base === 0
      ? `Andel av ${formatMdkr(split.base)} (${node.name})`
      : side === 'inkomster'
        ? `Andel av ${formatMdkr(split.base)}, bruttobelopp före avdrag (${node.name})`
        : `Andel av ${formatMdkr(split.base)} före avdrag (${node.name})`;

  // Kr mode (P8): spending boxes get a pro rata share of the estimate, revenue boxes the
  // estimate's own components (`revenue` below); boxes without one stay in percent.
  const kr = personal?.total != null && side === 'utgifter' ? personal.total : null;
  const revenue = side === 'inkomster' ? (personal?.revenue ?? null) : null;
  // Spending is spread pro rata over the side; revenue shows the panel's own breakdown, and only
  // on the nodes it covers (revenue boxes are gross, so pro rata would not add up).
  const partFor = useCallback(
    (n: BudgetNode): number | null =>
      kr !== null ? partOf(kr, n.value ?? 0, sideTotal) : revenue ? revenue(n.id) : null,
    [kr, revenue, sideTotal],
  );
  const boxes = useMemo(
    () =>
      makeBoxes(split.boxes, layoutNodes(split.boxes), FRAME_ASPECT, LABEL_WIDTH, (n) => {
        const share = shareOf(n.value ?? 0, split.base);
        const context = `${formatPercentWords(share)} av ${node.name}, ${formatAmountWords(n.value ?? 0)}`;
        const part = partFor(n);
        // (P7) The accessible name must start with the tile's own visible text (name, then
        // value, space-separated — Treemap.tsx adds that prefix centrally), with the rest as
        // added context.
        if (part === null) {
          const value = formatPercent(share);
          return { value, context, link: true };
        }
        const value = formatPart(part);
        return {
          value,
          context: `${context}. Din del: ${krWords(part)} ${periodLabel(personal?.period ?? 'year')}`,
          link: true,
        };
      }),
    [split, node.name, partFor],
  );

  // The table lists every item individually, so grouped small ones are expanded again.
  const tableRows = [
    ...split.boxes.flatMap((n) => (n.kind === 'smaller' ? (n.children ?? []) : [n])),
    ...split.table,
  ].map((n) => ({ node: n, share: shareOf(n.value ?? 0, split.base) }));
  // Only skatt på arbete (1100) can go negative: the skattereduktioner are counted, the
  // kommunalskatt they are mostly taken from is not.
  const negativePart =
    revenue !== null &&
    [node, ...tableRows.map((r) => r.node)].some((n) => (revenue(n.id) ?? 0) < 0);

  return (
    <>
      <Breadcrumbs crumbs={crumbs} onOpen={onCrumb} />
      <h1 ref={h1Ref} tabIndex={-1} className="mt-3 text-2xl font-bold outline-none md:text-3xl">
        {node.name}
      </h1>
      {advanced?.header}
      {explanation && <p className="mt-2 max-w-prose">{explanation}</p>}
      {preliminary && (
        <div className="mt-2">
          <PrelimBadge />
        </div>
      )}
      <p className="mt-2 text-muted-foreground">
        {formatAmountWords(value)} {year}
        {value > 0 && sideTotal > 0 && !node.id.startsWith('root:') && (
          <>
            , {formatPercent(shareOf(value, sideTotal))} av {sideLabel}
          </>
        )}
        .
      </p>
      {gap && (
        <p className="mt-2 max-w-prose text-sm text-muted-foreground">
          Statens {side === 'utgifter' ? 'utgifter' : 'inkomster'} är {formatMdkr(sideTotal)} {year}
          . Det är {formatMdkr(Math.abs(gap.gap))} {gap.gap > 0 ? 'mer' : 'mindre'} än summan här.{' '}
          {gap.text}
        </p>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2">
        <YearSelect years={years} value={year} onChange={onYear} side={side} />
        {personal?.panel}
        {advanced?.controls}
      </div>

      {negativePart && (
        <p className="mt-4 max-w-prose text-sm text-muted-foreground">
          En negativ del betyder att skattereduktionerna, till exempel jobbskatteavdraget, är större
          än den statliga inkomstskatten. Kommunalskatten räknas inte med.
        </p>
      )}
      {boxes.length > 0 ? (
        <>
          <p className="mt-4 text-sm text-muted-foreground">{caption}</p>
          <p className="sr-only">
            Ytorna är proportionella mot beloppen. Samma uppgifter finns i tabellen nedan.
          </p>
          <div className="mt-1">
            <Treemap
              label={`${node.name} ${year}, största först`}
              boxes={boxes}
              side={side === 'utgifter' ? 'out' : 'in'}
              aspect={FRAME_ASPECT}
              onOpen={onOpen}
            />
          </div>
        </>
      ) : split.strip.length === 0 ? (
        <p className="mt-4">Inga poster med belopp {year}.</p>
      ) : (
        // Only deducted items: no boxes, but the base the table's shares are taken of is still
        // stated, as "Andel av 0,0 mdkr".
        <p className="mt-4 text-sm text-muted-foreground">{caption}</p>
      )}
      <MinusStrip
        items={split.strip}
        onOpen={onOpen}
        equation={
          split.base > 0
            ? {
                base: split.base,
                stripTotal: split.stripTotal,
                total: value,
                baseLabel: node.id === 'rev:skatter' ? 'Bruttobelopp' : 'Summan av rutorna',
                name: node.name,
              }
            : undefined
        }
      />

      {advanced?.chart}

      <DataTable
        caption={caption}
        advanced={advanced}
        onOpen={onOpen}
        personal={
          kr === null && !revenue
            ? undefined
            : {
                part: (n) => {
                  const p = partFor(n);
                  return p === null ? '–' : formatPart(p);
                },
                label: `Din del (kr ${periodLabel(personal?.period ?? 'year')})`,
                total: (() => {
                  const p = partFor(node);
                  return p === null ? undefined : formatPart(p);
                })(),
              }
        }
        sections={[
          { rows: tableRows },
          ...(split.strip.length
            ? [
                {
                  heading: 'Dras av',
                  rows: split.strip.map((n) => ({ node: n, share: null })),
                },
              ]
            : []),
        ]}
        total={{ label: `Summa ${node.name}`, value }}
      />
    </>
  );
}
