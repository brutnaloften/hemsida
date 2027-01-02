import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { localItemSchema, type LocalItem } from '../schema.ts';
import { createModelPass, refusal } from './model-pass.ts';
import { parseMinutes } from './protocol/parse.ts';
import { minutesProfile } from './protocol/profile.ts';
import type { UnreadItem } from './protocol/types.ts';

const item: LocalItem = {
  paragraph: '3',
  title: 'Taxa för bussen',
  kind: 'decision',
  outcome: 'not_stated',
  method: 'not_stated',
  votes: [],
  reservations: [],
};
const QUOTE = 'Fullmäktige godkänner den nya taxan.';
const source: UnreadItem = {
  paragraph: '3',
  text: `§ 3 Taxa för bussen Regionstyrelsen föreslår att fullmäktige avslår den. ${QUOTE}`,
  decision: QUOTE,
};
const check = (outcome: LocalItem['outcome'], quote: string, kind = item.kind, said = source) =>
  refusal({ outcome, quote }, { ...item, kind }, said);

describe('refusal', () => {
  it('takes an outcome with a quote of the decision', () => {
    expect(check('approved', QUOTE)).toBeUndefined();
  });

  it('refuses a quote that is not in the item, word for word', () => {
    expect(check('approved', 'Fullmäktige godkänner taxan helt.')).toBe('quote not in the item');
    expect(check('approved', '')).toBe('no quote');
  });

  it('refuses a proposal, also one that is in the item', () => {
    const quote = 'Regionstyrelsen föreslår att fullmäktige avslår den.';
    const said = { paragraph: '3', text: quote, decision: quote };
    expect(check('rejected', quote, 'decision', said)).toBe('quote is a proposal');
  });

  it('refuses a quote that does not say the outcome', () => {
    expect(check('rejected', QUOTE)).toBe('quote does not say the outcome');
    expect(check('answered', QUOTE)).toBe('quote does not say the outcome');
  });

  it('takes "as the board proposed" only where nobody moved to reject', () => {
    const quote = 'Fullmäktige beslutar enligt regionstyrelsens förslag.';
    const said = (text: string) => ({ paragraph: '3', text, decision: quote });
    expect(check('approved', quote, 'decision', said(quote))).toBeUndefined();
    expect(check('approved', quote, 'decision', said(`X yrkar avslag. ${quote}`))).toBe(
      'unknown proposal',
    );
    const member = 'Fullmäktige beslutar enligt X X (S) förslag.';
    expect(
      check('approved', member, 'decision', { paragraph: '3', text: member, decision: member }),
    ).toBe('unknown proposal');
  });

  it('refuses one part of a decision that also says something else', () => {
    const said = { ...source, decision: `${QUOTE} Det andra förslaget avslås.` };
    expect(check('approved', QUOTE, 'decision', said)).toBe('the decision says more');
  });

  it('refuses approved for a motion that was not granted', () => {
    expect(check('approved', QUOTE, 'motion_answer')).toBe('motion not granted');
  });

  it('refuses where negation, a part, noting or an amendment makes the reading doubtful', () => {
    const doubtful: [LocalItem['outcome'], string, LocalItem['kind'], string?][] = [
      ['approved', 'Fullmäktige beslutar att förslaget inte ska antas.', 'decision'],
      ['approved', 'Fullmäktige beviljar inte ansvarsfrihet för nämnden.', 'decision'],
      ['approved', 'Fullmäktige beslutar att delvis bifalla motionen.', 'motion_answer'],
      ['approved', 'Fullmäktige beslutar att anta taxan med undantag för punkt 3.', 'decision'],
      ['approved', 'Fullmäktige beslutar att anta taxan förutom bilaga 2.', 'decision'],
      ['approved', 'Fullmäktige beslutar att anta taxan såvitt avser punkt 1.', 'decision'],
      ['approved', 'Fullmäktige bifaller motionens första att-sats.', 'motion_answer'],
      ['approved', 'Fullmäktige bifaller kommunstyrelsens förslag.', 'motion_answer'],
      [
        'approved',
        'Fullmäktige beslutar enligt presidiets förslag.',
        'decision',
        'Fullmäktige noterar rapporten.',
      ],
      ['rejected', 'Fullmäktige avslår ändringsyrkandet.', 'decision'],
      ['rejected', 'Fullmäktige avslår Moderaternas förslag.', 'decision'],
      ['rejected', 'Fullmäktige avslår motionen.', 'motion_answer', 'Taxan godkänns.'],
      ['rejected', 'Fullmäktige beslutar att inte avslå motionen.', 'motion_answer'],
      [
        'answered',
        'Fullmäktige anser motionen besvarad.',
        'motion_answer',
        'Fullmäktige bifaller motionen.',
      ],
      ['referred', 'Fullmäktige beslutar att inte återremittera ärendet.', 'decision'],
      ['referred', 'Beslutet överlämnas till kommunstyrelsen för verkställighet.', 'decision'],
      ['tabled', 'Fullmäktige beslutar att inte bordlägga ärendet.', 'decision'],
      ['withdrawn', 'Fullmäktige beslutar att dra tillbaka tillståndet.', 'decision'],
    ];
    for (const [outcome, quote, kind, beside = ''] of doubtful) {
      const decision = `${beside} ${quote}`.trim();
      const said = { paragraph: '3', text: decision, decision };
      expect(check(outcome, quote, kind, said), quote).toBeDefined();
    }
  });

  it('does not take what ends of an earlier decision for a part left out', () => {
    const quote = 'Fullmäktige beslutar att anta organisationen för kommunalråd.';
    const decision = `${quote} Därmed upphör tidigare antagen organisation vad avser kommunalråd.`;
    const said = { paragraph: '3', text: decision, decision };
    expect(check('approved', quote, 'decision', said)).toBeUndefined();
  });

  it('checks a quote against the decision, and a motion against the board, without a heading', () => {
    const quote = 'Ordföranden finner att fullmäktige bifaller kommunstyrelsens förslag.';
    const board = 'Kommunstyrelsen föreslår att motionen avslås.';
    const said = { paragraph: '3', text: `${board} ${quote}`, decision: '' };
    expect(check('approved', quote, 'decision', said)).toBe('unknown proposal');
    const outside = { paragraph: '3', text: `${quote} Taxan noteras.`, decision: 'Taxan noteras.' };
    expect(check('approved', quote, 'decision', outside)).toBe('quote not about the decision');
  });

  it('takes a motion that is granted or rejected by name', () => {
    for (const [outcome, quote] of [
      ['approved', 'Fullmäktige bifaller motionen.'],
      ['rejected', 'Fullmäktige avslår motionen.'],
      ['answered', 'Fullmäktige anser motionen besvarad.'],
    ] as const) {
      const said = { paragraph: '3', text: quote, decision: quote };
      expect(check(outcome, quote, 'motion_answer', said), quote).toBeUndefined();
    }
  });

  it("refuses another body's decision", () => {
    const quote = 'Regionstyrelsen beslutar att godkänna taxan.';
    const said = { paragraph: '3', text: quote, decision: quote };
    expect(check('approved', quote, 'decision', said)).toBe("quote is another body's");
  });
});

describe('createModelPass', () => {
  let cacheDir: string;
  beforeEach(() => {
    cacheDir = mkdtempSync(join(tmpdir(), 'model-pass-'));
  });
  afterEach(() => rmSync(cacheDir, { recursive: true, force: true }));

  const answering = (output: unknown, cost_usd = 0.001) => {
    let calls = 0;
    return {
      ask: async () => ({ output, tokens: 1, cost_usd: (calls++, cost_usd) }),
      calls: () => calls,
    };
  };
  const good = { outcome: 'approved', quote: QUOTE };

  it('fills and marks the outcome, and asks once', async () => {
    const fake = answering(good);
    const pass = createModelPass({ ask: fake.ask, maxCostUsd: 1, cacheDir });
    const filled = await pass.read(item, source);
    expect(filled).toEqual({ ...item, outcome: 'approved', outcomeSource: 'model' });
    expect(localItemSchema.parse(filled)).toEqual(filled);
    await pass.read(item, source);
    expect(fake.calls()).toBe(1);
    expect(pass.take()).toMatchObject({ filled: 2, asked: 1, cached: 1 });
    expect(pass.take()).toMatchObject({ filled: 0, asked: 0 });
  });

  it('leaves the item unread on a bad answer', async () => {
    for (const output of [{ outcome: 'approved', quote: 'nej' }, { outcome: 'yes' }, null]) {
      const pass = createModelPass({ ask: answering(output).ask, maxCostUsd: 1, cacheDir });
      expect(await pass.read({ ...item, title: JSON.stringify(output) }, source)).toMatchObject({
        outcome: 'not_stated',
      });
    }
  });

  it('keeps nothing without a cache directory', async () => {
    const fake = answering(good);
    const pass = createModelPass({ ask: fake.ask, maxCostUsd: 1 });
    await pass.read(item, source);
    await pass.read(item, source);
    expect(fake.calls()).toBe(2);
  });

  it('asks nothing over the cap, on a dry run or after three failures', async () => {
    const fake = answering(good);
    const capped = createModelPass({ ask: fake.ask, maxCostUsd: 0.000001, cacheDir });
    expect(await capped.read(item, source)).toBeUndefined();
    const dry = createModelPass({ ask: fake.ask, maxCostUsd: 1, cacheDir });
    expect(await dry.read(item, source, true)).toBeUndefined();
    expect(fake.calls()).toBe(0);

    let failed = 0;
    const down = createModelPass({
      ask: async () => {
        failed++;
        throw new Error('down');
      },
      maxCostUsd: 1,
      cacheDir,
    });
    for (let i = 0; i < 5; i++) await down.read({ ...item, title: `Nr ${i}` }, source);
    expect(failed).toBe(3);
    expect(down.take()).toMatchObject({ failed: 3, notAsked: 2 });
  });
});

describe('the text a model gets', () => {
  it('has no names', () => {
    const page = [
      '§ 1 Taxa för bussen',
      'Beslut',
      'Det får vila hos Anna Andersson (S).',
      'Ärendet',
      'Enligt Berit Bengtsson, anna.andersson@example.se, är taxan dyr. Bussen går.',
      'tel 019-602 63 00 eller 0701234567. Dnr 2025/1234, 2026-05-28, 12 500 000 kronor.',
    ].join('\n');
    const { unread } = parseMinutes({ pages: [page] }, minutesProfile('region/halland'));
    expect(unread).toHaveLength(1);
    const { text, decision } = unread![0]!;
    expect(text).not.toMatch(/Anna|Andersson|Berit|Bengtsson|example/);
    expect(text).toContain('är taxan dyr');
    expect(text).toContain('tel X eller X.');
    expect(text).toContain('2025/1234, 2026-05-28, 12 500 000 kronor');
    expect(decision).toContain('Det får vila hos X X (S).');
  });
});
