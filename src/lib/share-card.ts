/**
 * Per-promise share cards (Open Graph images), rendered at build time by
 * `src/pages/og/[id].png.ts`. Satori lays the card out and turns all text into SVG paths, so sharp
 * can rasterise it without any system fonts; fonts come from the @fontsource packages.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import satori, { type Font } from 'satori';
import sharp from 'sharp';
import { verdictLabel, type VERDICTS, type PARTIES, type ROLES } from '@/schema/promise';
import { partyName } from '@/lib/promise-labels';

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;

type Verdict = (typeof VERDICTS)[number];
type Party = (typeof PARTIES)[number];
type Role = (typeof ROLES)[number];

export interface ShareCard {
  title: string;
  parties: readonly Party[];
  roles: Partial<Record<Party, Role>>;
  verdict: Verdict;
  /** True when a model set the verdict; the card then says so, like the AI tag on the page. */
  ai: boolean;
  term?: string | undefined;
  /** The promise's term has ended (see `verdictLabel`). */
  ended: boolean;
}

export interface BadgeColors {
  bg: string;
  fg: string;
  border: string;
}

const INK = '#14161a';
const SOFT = '#3a3e45';
const HIGHLIGHT = '#ffe14d';

/** Light-theme verdict colours, read from globals.css so the cards cannot drift from the site. */
export function verdictColors(css: string, verdict: Verdict): BadgeColors {
  const read = (part: keyof BadgeColors) => {
    // The first match is the `:root` (light) block; `.dark` comes after it.
    const match = new RegExp(`--verdict-${verdict}-${part}:\\s*([^;]+);`).exec(css);
    if (!match?.[1]) throw new Error(`Missing --verdict-${verdict}-${part} in globals.css`);
    return match[1].trim();
  };
  return { bg: read('bg'), fg: read('fg'), border: read('border') };
}

/** Longer titles get a smaller size so that they fit in four lines. */
export function titleSize(title: string): number {
  if (title.length <= 40) return 76;
  if (title.length <= 80) return 64;
  return 54;
}

type Node = { type: string; props: { style: Record<string, unknown>; children?: unknown } };

const box = (style: Record<string, unknown>, children?: unknown): Node => ({
  type: 'div',
  props: { style: { display: 'flex', ...style }, children },
});

const SANS = 'Inter, Inter Ext';
const SERIF = 'Source Serif, Source Serif Ext';

function chip(party: Party, role: Role | undefined): Node {
  const filled = role === 'government' || role === 'support';
  return box(
    {
      width: 68,
      height: 60,
      alignItems: 'center',
      justifyContent: 'center',
      border: `3px ${role === undefined ? 'dashed' : 'solid'} ${INK}`,
      borderRadius: 4,
      backgroundColor: filled ? INK : '#ffffff',
      color: filled ? '#ffffff' : INK,
      fontSize: 26,
      fontWeight: 700,
    },
    party,
  );
}

/** The white card with the yellow top rule that every share card shares. */
function frame(children: Node[]): Node {
  return box(
    {
      width: CARD_WIDTH,
      height: CARD_HEIGHT,
      flexDirection: 'column',
      boxSizing: 'border-box',
      backgroundColor: '#ffffff',
      color: INK,
      fontFamily: SANS,
      borderTop: `20px solid ${HIGHLIGHT}`,
      padding: '40px 64px 48px',
    },
    children,
  );
}

/** Logo on the left, the term on the right. */
function header(term: string | undefined): Node {
  return box({ justifyContent: 'space-between', alignItems: 'center' }, [
    box({ alignItems: 'center', fontFamily: SERIF, fontWeight: 700, fontSize: 38 }, [
      box({ marginRight: 10 }, 'Brutna'),
      box({ backgroundColor: HIGHLIGHT, padding: '0 8px' }, 'Löften'),
    ]),
    term ? box({ fontSize: 24, color: SOFT }, `Mandatperioden ${term.replace('-', '–')}`) : box({}),
  ]);
}

function verdictPill(css: string, verdict: Verdict, text: string, fontSize: number): Node {
  const colors = verdictColors(css, verdict);
  const dashed = verdict === 'unassessed' || verdict === 'no_evidence';
  return box(
    {
      padding: fontSize > 30 ? '14px 32px' : '10px 22px',
      border: `3px ${dashed ? 'dashed' : 'solid'} ${colors.border}`,
      borderRadius: 4,
      backgroundColor: colors.bg,
      color: colors.fg,
      fontSize,
      fontWeight: 700,
    },
    text,
  );
}

export function cardTree(card: ShareCard, css: string): Node {
  const names = card.parties.map(partyName).join(', ');
  return frame([
    header(card.term),
    box({ marginTop: 36, alignItems: 'center', gap: 12 }, [
      ...card.parties.map((p) => chip(p, card.roles[p])),
      // Several full names do not fit beside the chips; the chips already identify them.
      ...(card.parties.length === 1
        ? [box({ marginLeft: 8, fontSize: 30, color: SOFT }, names)]
        : []),
    ]),
    box({ flexGrow: 1, alignItems: 'center' }, [
      box(
        {
          display: 'block',
          width: '100%',
          fontFamily: SERIF,
          fontWeight: 700,
          fontSize: titleSize(card.title),
          lineHeight: 1.15,
          lineClamp: 4,
          wordBreak: 'break-word',
        },
        card.title,
      ),
    ]),
    box({ justifyContent: 'space-between', alignItems: 'center' }, [
      box({ alignItems: 'center', gap: 20 }, [
        box({ fontSize: 26, fontWeight: 600 }, 'Vår bedömning'),
        verdictPill(css, card.verdict, verdictLabel(card.verdict, card.ended), 36),
      ]),
      card.ai ? box({ fontSize: 22, color: SOFT }, 'Bedömd av en AI-modell') : box({}),
    ]),
  ]);
}

/** Share card of a party's report card ("Facit") for one term, `src/pages/og/facit/`. */
export interface FacitShareCard {
  party: Party;
  role: Role | undefined;
  term: string;
  ended: boolean;
  /** The party's manifesto promises in the term. */
  total: number;
  /** The report card's outcome rows, in the page's order. */
  rows: readonly { verdict: Verdict; n: number }[];
  /** Latest verdict date, formatted ("1 december 2026"); shown while the term is running. */
  dateText: string;
}

export function facitCardTree(card: FacitShareCard, css: string): Node {
  const count = `${card.total.toLocaleString('sv-SE')} ${card.total === 1 ? 'vallöfte' : 'vallöften'}`;
  return frame([
    header(card.term),
    box({ marginTop: 36, alignItems: 'center', gap: 20 }, [
      chip(card.party, card.role),
      box({ fontFamily: SERIF, fontWeight: 700, fontSize: 64 }, partyName(card.party)),
    ]),
    box({ marginTop: 20, fontSize: 32, color: SOFT }, [
      box(
        { fontWeight: 600, color: INK, marginRight: 12 },
        card.ended ? 'Facit' : 'Läget hittills',
      ),
      box({}, `för ${count}`),
    ]),
    box({ flexGrow: 1, alignItems: 'center' }, [
      box(
        { flexWrap: 'wrap', gap: 14 },
        card.rows.map((r) =>
          verdictPill(
            css,
            r.verdict,
            `${verdictLabel(r.verdict, card.ended)} ${r.n.toLocaleString('sv-SE')}`,
            28,
          ),
        ),
      ),
    ]),
    box({ justifyContent: 'space-between', alignItems: 'center', fontSize: 22, color: SOFT }, [
      box(
        {},
        `Bedömningarna är gjorda av en AI-modell${card.ended ? ' eller efter fasta regler' : ''}`,
      ),
      card.ended ? box({}) : box({}, `Läget den ${card.dateText}`),
    ]),
  ]);
}

let fontCache: Font[] | undefined;

function fonts(): Font[] {
  // Resolved from the project root: the built endpoint runs from a bundle inside dist/.
  const require = createRequire(resolve('package.json'));
  const load = (name: string, pkg: string, weight: 400 | 600 | 700): Font[] =>
    (['latin', 'latin-ext'] as const).map((subset) => ({
      name: subset === 'latin' ? name : `${name} Ext`,
      weight,
      style: 'normal',
      data: readFileSync(
        require.resolve(`@fontsource/${pkg}/files/${pkg}-${subset}-${weight}-normal.woff`),
      ),
    }));
  // Satori caches parsed fonts per array, so the same array is reused for every card.
  fontCache ??= [
    ...load('Inter', 'inter', 400),
    ...load('Inter', 'inter', 600),
    ...load('Inter', 'inter', 700),
    ...load('Source Serif', 'source-serif-4', 700),
  ];
  return fontCache;
}

/** PNG of the card. A palette keeps each file small; there are thousands of them. */
export async function renderCard(card: ShareCard, css: string): Promise<Buffer> {
  return renderTree(cardTree(card, css));
}

export async function renderFacitCard(card: FacitShareCard, css: string): Promise<Buffer> {
  return renderTree(facitCardTree(card, css));
}

async function renderTree(tree: Node): Promise<Buffer> {
  const svg = await satori(tree as Parameters<typeof satori>[0], {
    width: CARD_WIDTH,
    height: CARD_HEIGHT,
    fonts: fonts(),
  });
  return sharp(Buffer.from(svg)).png({ palette: true, colours: 64, effort: 1 }).toBuffer();
}
