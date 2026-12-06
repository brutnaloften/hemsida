import { describe, expect, it } from 'vitest';
import {
  CONFIRM_MARKER,
  hasConfirmMarker,
  isConfirmTransition,
  renderConfirmation,
} from './confirm.ts';

const ORIGINAL_BODY = '### Typ av inskick\n\nNytt löfte\n';

function withBlock(checked: boolean): string {
  return `${ORIGINAL_BODY}\n${CONFIRM_MARKER}\n- [${checked ? 'x' : ' '}] Jag förstår att detta startar en automatisk granskning och kan leda till en ändring på sajten.`;
}

describe('renderConfirmation', () => {
  it('starts unchecked and includes the marker', () => {
    const block = renderConfirmation();
    expect(block).toContain(CONFIRM_MARKER);
    expect(block).toMatch(/- \[ \] /);
    expect(block).not.toMatch(/- \[x\]/i);
  });
});

describe('hasConfirmMarker', () => {
  it('is false when the marker is absent, true once appended', () => {
    expect(hasConfirmMarker(ORIGINAL_BODY)).toBe(false);
    expect(hasConfirmMarker(`${ORIGINAL_BODY}\n${renderConfirmation()}`)).toBe(true);
  });
});

describe('isConfirmTransition', () => {
  it('is true for the clean unchecked -> checked transition with nothing else changed', () => {
    expect(isConfirmTransition(withBlock(false), withBlock(true))).toBe(true);
  });

  it('is false for an unrelated edit that never touches the checkbox', () => {
    const before = withBlock(false);
    const after = `${before}\n\nEn extra rad.`;
    expect(isConfirmTransition(before, after)).toBe(false);
  });

  it('is false for a forged marker block present only in `after`', () => {
    const before = ORIGINAL_BODY;
    const after = withBlock(true);
    expect(isConfirmTransition(before, after)).toBe(false);
  });

  it('is false for checked -> unchecked', () => {
    expect(isConfirmTransition(withBlock(true), withBlock(false))).toBe(false);
  });

  it('is false when the checkbox was already checked in `before` (re-saving an unchanged checked body)', () => {
    expect(isConfirmTransition(withBlock(true), withBlock(true))).toBe(false);
  });

  it('is false when the tick is combined with another body change in the same edit', () => {
    const before = withBlock(false);
    const after = `${withBlock(true)}\n\nOch en till ändring.`;
    expect(isConfirmTransition(before, after)).toBe(false);
  });

  it('is false when neither body has the marker at all', () => {
    expect(isConfirmTransition(ORIGINAL_BODY, `${ORIGINAL_BODY}\n\nnågot annat`)).toBe(false);
  });
});
