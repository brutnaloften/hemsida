import { describe, expect, it } from 'vitest';
import {
  applyStretchScreen,
  renderStretchPrompt,
  STRETCH_KEYS,
  stretchDrops,
  stretchProblems,
  stretchScreenJudge,
  unflattenStretch,
  type StretchInput,
  type StretchKey,
} from './stretch-screen.ts';

const side = (text: string) => ({
  text,
  quote: { text: 'Ett citat ur dokumentet.', source: 'HE0334', by: 'Regeringen' },
});
const input: StretchInput = {
  perspectives: {
    by: 'ai',
    promise: { positive: side('För.'), negative: side('Emot.') },
    execution: { positive: side('Gjort.'), negative: side('Smalare än löftet.') },
  },
  effects: {
    by: 'ai',
    doc: 'HE0334',
    figures: [
      { value: '1', unit: 'mdkr', text: 'Kostnad.', quote: 'Kostnaden är 1 mdkr.' },
      { value: '2', unit: 'mdkr', text: 'Annat förslag.', quote: 'Det andra kostar 2 mdkr.' },
    ],
    notes: ['En effekt.'],
  },
};

/** A verdict for every key: keep, except the listed ones. */
const verdicts = (drop: StretchKey[] = []) =>
  unflattenStretch(
    Object.fromEntries(
      STRETCH_KEYS.flatMap((k) => [
        [`${k}_verdict`, drop.includes(k) ? 'drop' : 'keep'],
        [`${k}_elsewhere`, drop.includes(k) ? 'yes' : 'no'],
        [`${k}_unsupported`, 'no'],
        [`${k}_beside`, 'no'],
      ]),
    ),
  );

describe('stretch screen', () => {
  it('keeps everything when nothing is faulted', () => {
    expect(applyStretchScreen(input, verdicts())).toEqual(input);
  });

  it('drops the promise pair when one side goes', () => {
    const out = applyStretchScreen(input, verdicts(['promise_negative']));
    expect(out.perspectives?.promise).toBeUndefined();
    expect(out.perspectives?.execution).toEqual(input.perspectives!.execution);
  });

  it('keeps a lone execution side without its quote', () => {
    const out = applyStretchScreen(input, verdicts(['execution_positive']));
    expect(out.perspectives?.execution).toEqual({ negative: { text: 'Smalare än löftet.' } });
  });

  it('drops a lone side that says something is missing, which needs its quote', () => {
    const missing: StretchInput = {
      perspectives: {
        by: 'ai',
        execution: { positive: side('Gjort.'), negative: side('Förslaget saknar pengar.') },
      },
    };
    expect(applyStretchScreen(missing, verdicts(['execution_positive']))).toEqual({});
  });

  it('drops single figures and notes, and a section with nothing left', () => {
    const out = applyStretchScreen(input, verdicts(['figure_2']));
    expect(out.effects?.figures.map((f) => f.value)).toEqual(['1']);
    const none = applyStretchScreen(input, verdicts([...STRETCH_KEYS]));
    expect(none).toEqual({});
  });

  it('asks for a clear answer only where there is a text, and drops an unclear one', () => {
    const raw = verdicts();
    raw.figure_1.verdict = 'maybe';
    raw.note_4.verdict = '';
    expect(stretchProblems(raw, input)).toEqual([
      'figure_1: verdict must be "keep" or "drop", not "maybe"',
    ]);
    expect(stretchDrops(raw, input)).toHaveLength(1);
  });

  it('lists only the texts given, and the fake judge keeps them', async () => {
    const prompt = renderStretchPrompt('Löfte: x', input);
    expect(prompt).toContain('\n- figure_2: 2 mdkr: Annat förslag.');
    expect(prompt).not.toContain('- note_2:');
    const judge = stretchScreenJudge.createJudge('fake', 'fake');
    const res = await judge.judge({ instructions: '', context: { prompt } });
    expect(stretchDrops(unflattenStretch(res.output), input)).toEqual([]);
  });
});
