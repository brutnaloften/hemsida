import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseDecision } from '../decisions.ts';
import { CapReachedError } from '../match/model.ts';
import { CHECK_INSTRUCTIONS } from './prompt.ts';
import { checkedHeadline, type Send } from './write.ts';

const decision = parseDecision(
  readFileSync(new URL('../fixtures/decisions/hb01mju5.xml', import.meta.url), 'utf8'),
)!;
const headline = { present: 'Riksdagen sänker skatten', past: 'Riksdagen sänkte skatten' };

/** A model that writes `headline` and answers the checks in turn; `null` is a failed request. */
function stub(checks: (boolean | null | 'cap')[]) {
  const prompts: string[] = [];
  const send: Send = async (request, parse) => {
    prompts.push(request.prompt);
    if (request.instructions !== CHECK_INSTRUCTIONS) return parse(headline);
    const ok = checks.shift();
    if (ok === 'cap') throw new CapReachedError('cap');
    return ok === null || ok === undefined
      ? undefined
      : parse({ ok, problem: ok ? '' : 'too wide' });
  };
  return { send, prompts };
}
const run = (send: Send) => checkedHeadline(decision, send, { write: 'w', check: 'c' });

describe('checkedHeadline', () => {
  it('approves what the checking model accepts', async () => {
    expect(await run(stub([true]).send)).toEqual({ headline, reasons: [], retried: false });
  });

  it('asks once more after a no, with the objection', async () => {
    const { send, prompts } = stub([false, true]);
    expect(await run(send)).toMatchObject({ reasons: [], retried: true });
    expect(prompts[2]).toContain('too wide');
  });

  it('approves nothing after a second no or a failed check, and passes the cap on', async () => {
    expect(await run(stub([false, false]).send)).toMatchObject({ reasons: ['too wide'] });
    expect(await run(stub([null]).send)).toBeUndefined();
    await expect(run(stub(['cap']).send)).rejects.toThrow(CapReachedError);
  });
});
