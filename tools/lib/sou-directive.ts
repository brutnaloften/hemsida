/**
 * Whether a linked betänkande (SOU) comes from the inquiry a linked kommittédirektiv appointed
 * (hemsida-wygp): an SOU names the directive that appointed its committee in its account of the
 * assignment ("Av direktiven (Dir. 2020:70) som ligger till grund för utredningsuppdraget ...") and
 * annexes it ("Bilaga 1 Kommittédirektiv 2020:70"). Pure apart from the `readRaw` callback.
 */
import { annotateParagraphs, parseRiksdagText } from './riksdag-text.ts';

/**
 * Sections where a directive reference is the SOU's own: the assignment chapter, the
 * introduction or foreword, and the annexes (the SOU's own directives). Text before the first
 * section counts too. The assignment chapter often comes after a long summary and the proposed
 * legislation, so position in the text is no guide.
 */
const OWN_SECTION = /uppdrag|inledning|förord|bilaga|direktiv|utredningens arbete/i;
/** A reference list cites other inquiries' directives as readily as the SOU's own. */
const REFERENCE_SECTION = /referens|källförteckning|litteratur/i;

/** `"Dir. 2020:30"` -> `{ year: "2020", n: "30" }`; null for anything else. */
export function directiveNumber(designation: string): { year: string; n: string } | null {
  const m = /^dir\.?\s*(\d{4})\s*:\s*(\d+)$/i.exec(designation.trim());
  return m ? { year: m[1]!, n: m[2]! } : null;
}

/**
 * The SOU's own text names the directive (`dir. 2020:30` or `Kommittédirektiv 2020:30`, any case or
 * spacing) in one of its own sections (`OWN_SECTION`), not in a reference list.
 */
export function souCitesDirective(raw: string, dirDesignation: string): boolean {
  const d = directiveNumber(dirDesignation);
  if (!d) return false;
  const re = new RegExp(
    String.raw`\b(?:dir\.?|kommittédirektiv)\s*${d.year}\s*:\s*${d.n}(?!\d)`,
    'i',
  );
  return annotateParagraphs(parseRiksdagText(raw), 'sou').some(
    (p) =>
      re.test(p.text) &&
      (p.section === '' || OWN_SECTION.test(p.section)) &&
      !REFERENCE_SECTION.test(p.section),
  );
}

/**
 * True when the evidence has at least one `dir` and one `sou`, and every `sou` names one of the
 * linked directives (`souCitesDirective`). An SOU whose text is not available counts as
 * unverified, so the result is false: the reasoning writer then keeps the unattributed framing.
 */
export function souVerifiedFromDir(
  evidence: readonly { kind: string; dok_id?: string; designation?: string }[],
  readRaw: (dokId: string) => string | undefined,
): boolean {
  const dirs = evidence.filter((e) => e.kind === 'dir' && e.designation).map((e) => e.designation!);
  const sous = evidence.filter((e) => e.kind === 'sou' && e.dok_id);
  if (dirs.length === 0 || sous.length === 0) return false;
  return sous.every((s) => {
    const raw = readRaw(s.dok_id!);
    return raw !== undefined && dirs.some((d) => souCitesDirective(raw, d));
  });
}
