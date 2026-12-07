import { describe, expect, it } from 'vitest';
import {
  CONFIRM_MARKER,
  CONFIRM_POSTED_MARKER,
  hasBotConfirmationComment,
  hasConfirmMarker,
  isConfirmTransition,
  isGenuineConfirmation,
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

  it('is true despite one spurious extra trailing newline on `after` vs `before` (hemsida-f6qz: a confirmed GitHub issues:edited webhook quirk where github.event.issue.body reports one more trailing newline than github.event.changes.body.from for the same edit)', () => {
    const before = `${withBlock(false)}\n\n`;
    const after = `${withBlock(true)}\n\n\n`;
    expect(isConfirmTransition(before, after)).toBe(true);
  });

  it('is still false when a real unrelated content change is combined with the tick in the same edit, even with the same trailing-newline quirk present (the core security property the hemsida-f6qz fix must not regress)', () => {
    const before = `${withBlock(false)}\n\n`;
    const after = `${withBlock(true)}\n\nOch en till ändring i anteckningarna.\n\n\n`;
    expect(isConfirmTransition(before, after)).toBe(false);
  });

  it('is true for a forged marker that the submitter wrote into their own body themselves (body-only, by design -- see hasBotConfirmationComment/isGenuineConfirmation below)', () => {
    // isConfirmTransition only ever looks at the body. A submitter who writes the marker block
    // into their own issue body (at creation or in an earlier edit, not this one) and then ticks
    // it in a clean edit produces exactly this shape. This is why no caller should treat
    // isConfirmTransition alone as proof of a genuine confirmation (see confirm.ts, "SECURITY").
    const forgedBefore = withBlock(false);
    const forgedAfter = withBlock(true);
    expect(isConfirmTransition(forgedBefore, forgedAfter)).toBe(true);
  });
});

describe('hasBotConfirmationComment', () => {
  it('is false with no comments, or comments that are not from the bot, or from the bot but without the marker', () => {
    expect(hasBotConfirmationComment([])).toBe(false);
    expect(
      hasBotConfirmationComment([{ authorLogin: 'some-user', body: CONFIRM_POSTED_MARKER }]),
    ).toBe(false);
    expect(
      hasBotConfirmationComment([{ authorLogin: 'github-actions[bot]', body: 'Looks good!' }]),
    ).toBe(false);
  });

  it('is true only for a comment actually authored by github-actions[bot] containing the posted marker', () => {
    expect(
      hasBotConfirmationComment([
        { authorLogin: 'some-user', body: 'nice' },
        { authorLogin: 'github-actions[bot]', body: `Confirm please.\n\n${CONFIRM_POSTED_MARKER}` },
      ]),
    ).toBe(true);
  });
});

describe('isGenuineConfirmation', () => {
  it('is true only when both the body transition and a real bot comment are present', () => {
    const before = withBlock(false);
    const after = withBlock(true);
    const botComments = [{ authorLogin: 'github-actions[bot]', body: CONFIRM_POSTED_MARKER }];
    expect(isGenuineConfirmation(before, after, botComments)).toBe(true);
  });

  it('is false for a forged marker: the body transition looks right but no bot comment exists -- the attack this fix closes (PR #365 review)', () => {
    const forgedBefore = withBlock(false);
    const forgedAfter = withBlock(true);
    expect(isGenuineConfirmation(forgedBefore, forgedAfter, [])).toBe(false);
  });

  it('is false when a bot comment exists but the body transition is not a clean confirmation', () => {
    const before = withBlock(false);
    const after = `${withBlock(true)}\n\nOch en till ändring.`;
    const botComments = [{ authorLogin: 'github-actions[bot]', body: CONFIRM_POSTED_MARKER }];
    expect(isGenuineConfirmation(before, after, botComments)).toBe(false);
  });
});
