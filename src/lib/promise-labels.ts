import {
  EXPIRED_FALLBACK,
  type PROMISE_TYPES,
  type PARTIES,
  type EVIDENCE_KINDS,
  type VERDICTS,
  type EvidenceFigure,
} from '@/schema/promise';

type Party = (typeof PARTIES)[number];
type PromiseType = (typeof PROMISE_TYPES)[number];
type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

/** Full Swedish party names. */
export const PARTY_NAMES: Record<Party, string> = {
  S: 'Socialdemokraterna',
  M: 'Moderaterna',
  SD: 'Sverigedemokraterna',
  C: 'Centerpartiet',
  V: 'Vänsterpartiet',
  KD: 'Kristdemokraterna',
  L: 'Liberalerna',
  MP: 'Miljöpartiet',
};

/** Swedish labels for promise types. */
export const TYPE_LABELS: Record<PromiseType, string> = {
  legislative: 'Lagförslag',
  inquiry: 'Utredning',
  budget: 'Budget',
  outcome: 'Resultatmål',
  other_action: 'Annan åtgärd',
  vague: 'Vagt löfte',
};

/** Swedish labels for evidence document kinds. */
export const EVIDENCE_KIND_LABELS: Record<EvidenceKind, string> = {
  dir: 'Direktiv',
  sou: 'SOU',
  ds: 'Ds',
  prop: 'Proposition',
  bet: 'Betänkande',
  sfs: 'Lag (SFS)',
  mot: 'Motion',
  skr: 'Skrivelse',
};

/** A förordning is published in SFS like a law and recorded as kind `sfs`, but is not a law. */
export function isForordning(e: { kind: EvidenceKind; title: string }): boolean {
  return e.kind === 'sfs' && e.title.startsWith('Förordning ');
}

export function evidenceKindLabel(e: { kind: EvidenceKind; title: string }): string {
  return isForordning(e) ? 'Förordning (SFS)' : EVIDENCE_KIND_LABELS[e.kind];
}

export function partyName(code: string): string {
  return PARTY_NAMES[code as Party] ?? code;
}

/** Swedish labels for who is speaking in an evidence figure's quote. */
export const SPEAKER_ROLE_LABELS: Record<EvidenceFigure['speaker']['role'], string> = {
  government: 'Regeringen',
  committee: 'Utskottet',
  reservation: 'Reservation',
  statement: 'Särskilt yttrande',
};

/** One-sentence Swedish explanation per verdict value, shown on om-metoden. */
export const VERDICT_DESCRIPTIONS: Record<(typeof VERDICTS)[number], string> = {
  unassessed: 'Löftet har inte bedömts ännu. Det betyder inte att det är uppfyllt eller brutet.',
  no_evidence:
    'Det finns dokument från riksdagen om löftet, men inget av dem visar att arbetet med det har kommit i gång. Motiveringen säger vad dokumenten gör och varför det inte räcker.',
  in_progress:
    'Arbetet pågår, till exempel i form av en utredning, ett förslag eller en proposition, men ingen beslutad lag finns ännu.',
  fulfilled:
    'Löftet har genomförts som det formulerades. En beslutad lag räknas, även om den träder i kraft först senare. För löften om en utredning räcker det att utredningen har tillsatts genom ett direktiv; ett senare betänkande visas som underlag men ändrar inte bedömningen.',
  partially_fulfilled:
    'Löftet har genomförts, men i väsentligt snävare eller svagare form än utlovat, eller bara till vissa delar. En beslutad lag räknas, även om den träder i kraft först senare.',
  unfulfilled:
    'En bestämd åtgärd skulle ha genomförts under mandatperioden men gjordes tydligt inte.',
  abandoned: 'De partier som gav löftet har uttryckligen släppt det.',
  broken: 'Partierna har gjort tvärtemot löftet eller röstat emot det.',
  not_assessable: 'Löftet är för vagt för att kunna bedömas.',
  expired:
    'Mandatperioden löpte ut utan att det gick att göra en avgörande bedömning. Det säger inte att löftet har svikits.',
};

interface TaggedVerdict {
  value: (typeof VERDICTS)[number];
  assessedBy?: 'ai' | 'human' | undefined;
  reasoning: string;
  /** Earlier verdicts, oldest first; the last one is the verdict this one replaced. */
  history?: readonly { value: (typeof VERDICTS)[number] }[] | undefined;
}

/**
 * Whether the rule-based term-end sweep set this `expired` ("Löpt ut") verdict. The sweep only
 * converts `unassessed` and `in_progress` verdicts, and it alone writes the fallback reasoning (which
 * can follow another value, when a corrected verdict was expired again). Any other `expired` verdict
 * is a model's own re-judgement (e.g. the starting-point rule, docs/data-model.md).
 */
export function isSweptVerdict(v: TaggedVerdict): boolean {
  if (v.value !== 'expired') return false;
  const reasoning = v.reasoning.trim();
  if (reasoning === '' || reasoning === EXPIRED_FALLBACK) return true;
  const replaced = v.history?.at(-1)?.value;
  return replaced === 'unassessed' || replaced === 'in_progress';
}

/**
 * What the AI tag next to a verdict marks, if anything. A swept verdict is set by fixed rules
 * (although it records `assessedBy: 'ai'`), so there the tag can only mark a model-written
 * reasoning, which the sweep keeps, not the verdict. List rows show no reasoning, so they tag only
 * `verdict`.
 */
export function aiTagKind(v: TaggedVerdict): 'verdict' | 'reasoning' | undefined {
  if (v.assessedBy !== 'ai') return undefined;
  if (!isSweptVerdict(v)) return 'verdict';
  const reasoning = v.reasoning.trim();
  return reasoning === '' || reasoning === EXPIRED_FALLBACK ? undefined : 'reasoning';
}
