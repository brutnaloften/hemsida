/**
 * The checks on a decision headline that need no model (hemsida-5l60.11), used by the writer and by
 * the data test.
 */
export const MAX_HEADLINE = 90;
export const MAX_CHANGED_WORDS = 3;

export interface Headline {
  present: string;
  past: string;
}

const NUMBER_WORDS = new Map(
  (
    'två tre fyra fem sex sju åtta nio tio elva tolv tretton fjorton femton sexton sjutton ' +
    'arton nitton tjugo'
  )
    .split(' ')
    .map((word, i) => [word, String(i + 2)] as const)
    .concat(
      'trettio fyrtio femtio sextio sjuttio åttio nittio'
        .split(' ')
        .map((word, i) => [word, String((i + 3) * 10)] as const),
    ),
);

/**
 * The figures of a text: digits ("1 000" and "1000" are one figure, decimals keep the comma) and
 * number words from två up ("sex procent" is 6). "en" and "ett" are articles.
 */
export function figures(text: string): string[] {
  const digits = (text.match(/\d+(?:[ \u00a0\u202f]\d{3}(?!\d))*(?:[.,]\d+)?/g) ?? []).map((f) =>
    f.replace(/\s/g, '').replace('.', ','),
  );
  const words = (text.toLocaleLowerCase('sv').match(/\p{L}+/gu) ?? []).flatMap((w) => {
    const n = NUMBER_WORDS.get(w);
    return n ? [n] : [];
  });
  return [...digits, ...words];
}

/** Words in one sentence and not in the other, the larger of the two sides (by longest common
 * subsequence). */
export function changedWords(a: string, b: string): number {
  const x = a.split(/\s+/);
  const y = b.split(/\s+/);
  let row = new Array<number>(y.length + 1).fill(0);
  for (const word of x) {
    const next = [0];
    for (let j = 1; j <= y.length; j++) {
      next.push(word === y[j - 1] ? row[j - 1]! + 1 : Math.max(row[j]!, next[j - 1]!));
    }
    row = next;
  }
  return Math.max(x.length, y.length) - row[y.length]!;
}

/** Why a headline is refused; empty when it passes. `source` is what it was written from. */
export function headlineFailures({ present, past }: Headline, source: string): string[] {
  const out: string[] = [];
  const known = new Set(figures(source));
  for (const [form, text] of [
    ['present', present],
    ['past', past],
  ] as const) {
    if (!text.startsWith('Riksdagen ')) out.push(`${form}: does not start with "Riksdagen "`);
    if (text.length > MAX_HEADLINE) {
      out.push(`${form}: ${text.length} characters, at most ${MAX_HEADLINE}`);
    }
    if (text.includes('—')) out.push(`${form}: contains an em dash`);
    if (/[.\n]$|\n/.test(text)) out.push(`${form}: one sentence on one line, no full stop`);
    if (/avslut\p{L}* granskning/u.test(text)) {
      out.push(`${form}: the Riksdag closes a matter ("avslutar ärendet om"), not a review`);
    }
    if (/ och mer\.?$/.test(text)) out.push(`${form}: do not end with "och mer"`);
    const unknown = figures(text).filter((f) => !known.has(f));
    if (unknown.length > 0) {
      out.push(`${form}: figure ${unknown.join(', ')} is not in the source text`);
    }
    for (const [, quote] of text.matchAll(/["“”]([^"“”]+)["“”]/g)) {
      if (!source.includes(quote!)) out.push(`${form}: quote "${quote}" is not in the source text`);
    }
  }
  if (figures(present).sort().join() !== figures(past).sort().join()) {
    out.push('present and past do not have the same figures');
  }
  const changed = changedWords(present, past);
  if (changed === 0) out.push('present and past are identical; past needs the past tense');
  if (changed > MAX_CHANGED_WORDS) {
    out.push(`present and past differ in ${changed} words, at most ${MAX_CHANGED_WORDS}`);
  }
  return out;
}
