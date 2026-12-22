import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { VERDICTS, VERDICT_LABELS } from '@/schema/promise';
import {
  CARD_HEIGHT,
  CARD_WIDTH,
  cardTree,
  renderCard,
  titleSize,
  verdictColors,
} from './share-card';
import type { ShareCard } from './share-card';

const css = readFileSync(new URL('../styles/globals.css', import.meta.url), 'utf-8');

const card: ShareCard = {
  title: 'Bygg fler vårdplatser',
  parties: ['KD'],
  roles: { KD: 'government' },
  verdict: 'fulfilled',
  ai: true,
  term: '2022-2026',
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
