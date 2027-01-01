import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { VERDICTS, VERDICT_LABELS } from '@/schema/promise';
import {
  CARD_HEIGHT,
  CARD_WIDTH,
  cardTree,
  facitCardTree,
  renderFacitCard,
  renderCard,
  titleSize,
  verdictColors,
} from './share-card';
import type { FacitShareCard, ShareCard } from './share-card';

const css = readFileSync(new URL('../styles/globals.css', import.meta.url), 'utf-8');

const card: ShareCard = {
  title: 'Bygg fler vårdplatser',
  parties: ['KD'],
  roles: { KD: 'government' },
  verdict: 'fulfilled',
  ai: true,
  term: '2022-2026',
  ended: false,
};

describe('share cards', () => {
  it('finds the light colours of every verdict', () => {
    for (const verdict of VERDICTS) expect(verdictColors(css, verdict).fg).toBeTruthy();
    expect(verdictColors(css, 'broken').bg).toBe('#991b1b');
  });

  it('shrinks long titles', () => {
    expect(titleSize('Kort')).toBeGreaterThan(titleSize('x'.repeat(120)));
  });

  it('shows the title, verdict, term and AI note', () => {
    const text = JSON.stringify(cardTree(card, css));
    for (const expected of [
      card.title,
      VERDICT_LABELS.fulfilled,
      'Mandatperioden 2022–2026',
      'Bedömd av en AI-modell',
      'Kristdemokraterna',
    ]) {
      expect(text).toContain(expected);
    }
    expect(JSON.stringify(cardTree({ ...card, ai: false }, css))).not.toContain('AI-modell');
  });

  it('renders a PNG of the Open Graph size', async () => {
    const meta = await sharp(await renderCard(card, css)).metadata();
    expect(meta).toMatchObject({ format: 'png', width: CARD_WIDTH, height: CARD_HEIGHT });
  });
});

describe('facit share cards', () => {
  const facit: FacitShareCard = {
    party: 'M',
    role: 'government',
    term: '2022-2026',
    ended: false,
    total: 1234,
    rows: [
      { verdict: 'fulfilled', n: 12 },
      { verdict: 'broken', n: 0 },
    ],
    dateText: '1 december 2026',
  };

  it('shows party, total, every outcome row, the AI note and the date while running', () => {
    const text = JSON.stringify(facitCardTree(facit, css));
    for (const expected of [
      'Moderaterna',
      'Läget hittills',
      '1\u00a0234 vallöften',
      `${VERDICT_LABELS.fulfilled} 12`,
      `${VERDICT_LABELS.broken} 0`,
      'Mandatperioden 2022–2026',
      'AI-modell',
      'Läget den 1 december 2026',
    ]) {
      expect(text).toContain(expected);
    }
  });

  it('says Facit and drops the date once the term has ended', () => {
    const text = JSON.stringify(facitCardTree({ ...facit, ended: true, total: 1 }, css));
    expect(text).toContain('Facit');
    expect(text).toContain('1 vallöfte"');
    expect(text).not.toContain('Läget');
  });

  it('renders a PNG of the Open Graph size', async () => {
    const meta = await sharp(await renderFacitCard(facit, css)).metadata();
    expect(meta).toMatchObject({ format: 'png', width: CARD_WIDTH, height: CARD_HEIGHT });
  });
});
