/** Kind, outcome, method and reservations of an item, from the known sentences of shapes.ts only. */
import { partiesNamed, partyCode, partyMarks, squash } from './parties.ts';
import type { MinutesProfile } from './profile.ts';
import {
  ACCLAMATION,
  APPROVALS,
  NEUTRAL,
  NOT_A_RESERVATION,
  NOTED,
  ON_THE_MOTION,
  OUTCOME_SHAPES,
  PROCEDURE,
  QUALIFIER,
  RESERVATIONS,
  WITHDRAWN_ACCOUNT,
} from './shapes.ts';
import { sentences, votingSections, type Section } from './text.ts';
import type { LocalItemKind, LocalOutcome } from './types.ts';

export function itemKind(title: string): LocalItemKind {
  const t = title.toLowerCase();
  if (/^(bordlagda motioner)/.test(t)) return 'procedural';
  if (/^(anmälan av |inkomna |nyväckta |nya )(inkomna |nya )?motion/.test(t)) {
    return 'motions_filed';
  }
  if (/^(avskrivning|återrapport|redovisning)/.test(t)) return 'decision';
  if (/^(svar på |besvarande av )?motion/.test(t)) return 'motion_answer';
  if (
    /interpellation|frågestund|^(svar på |besvarande av |inkomna |enkla? )?fråg(a|or)(?!\p{L})/u.test(
      t,
    )
  ) {
    return 'interpellation';
  }
  if (
    /(?<!\p{L})(val|valärenden?|valförslag|fyllnadsval|avsägelser?)(?!\p{L})|entlediga|^ny ledamot|^val av/u.test(
      t,
    )
  ) {
    return 'election';
  }
  if (
    /öppna|avslut|^mötet|^sammanträdet|^närvaro|justera|justering|^upprop|föredragningslista|^anmäl|prisceremoni/.test(
      t,
    )
  ) {
    return 'procedural';
  }
  return 'decision';
}

/** The numbered points of a decision, each cut into sentences. */
function decisionSentences(text: string): string[] {
  const flat = squash(text);
  const numbered = /^(?:.{0,40}?beslutar )?1\. /u.test(flat);
  const points = numbered ? flat.split(/(?:^|\s)\d{1,2}\. (?=\p{Lu})/u) : [flat];
  return points.flatMap((point) => sentences(point.trim())).filter(Boolean);
}

const plain = (text: string) => squash(text).replace(/["”“]/g, '').replace(/\.$/, '').toLowerCase();

/** Whether the sentence's subject of a motion is the whole subject the item's title gives. */
const isSubjectOf = (title: string, object: string) =>
  plain(title).endsWith(` om ${plain(object)}`);

/** The outcome one sentence states, `none` for a known sentence without one, else undefined. */
function sentenceOutcome(
  sentence: string,
  kind: LocalItemKind | undefined,
  title: string,
): LocalOutcome | 'none' | undefined {
  if (NEUTRAL.some((shape) => shape.test(sentence))) return 'none';
  for (const [outcome, shape] of [...ON_THE_MOTION, ...OUTCOME_SHAPES]) {
    const match = shape.exec(sentence);
    if (!match) continue;
    // A subject that says more than the title does may limit the decision to a part.
    const object = match.groups?.object;
    return object === undefined || isSubjectOf(title, object) ? outcome : undefined;
  }
  // Adopting something says nothing about a motion.
  if (kind === 'motion_answer' || /motion/i.test(title)) return undefined;
  for (const shape of APPROVALS) {
    const match = shape.exec(sentence);
    if (!match) continue;
    const object = match.groups?.object ?? '';
    // "godkänner att ärendet utgår" may do anything.
    return /^att(?!\p{L})/iu.test(object) || QUALIFIER.test(object) ? undefined : 'approved';
  }
  return undefined;
}

/**
 * The outcome of the decision: every sentence in it must be known, and those that state an outcome
 * must state the same one. Anything else is `other`.
 */
export function itemOutcome(
  parts: readonly Section[],
  kind?: LocalItemKind,
  title = '',
): LocalOutcome {
  const decision = parts.filter((p) => p.heading === 'Beslut').map((p) => p.text);
  const body = parts.map((p) => p.text).join('\n');
  // Without a "Beslut" heading, only a known sentence that tables something counts.
  if (decision.length === 0) {
    const own = /^\s*Kommunfullmäktige bordlägger(?!\p{L})[^]*/mu.exec(body)?.[0] ?? '';
    const first = sentences(own)[0];
    return first && sentenceOutcome(first, kind, title) === 'tabled' ? 'tabled' : 'not_stated';
  }
  const said = decision.flatMap(decisionSentences);
  if (said.length === 0) return 'not_stated';
  if (said.length === 1 && NOTED.test(said[0]!)) {
    const withdrawn = parts
      .filter((p) => p.heading === 'Ärendet i korthet')
      .flatMap((p) => sentences(p.text))
      .some((s) => WITHDRAWN_ACCOUNT.test(s));
    return withdrawn && kind === 'motion_answer' ? 'withdrawn' : 'other';
  }
  const stated = new Set<LocalOutcome>();
  for (const sentence of said) {
    const outcome = sentenceOutcome(sentence, kind, title);
    if (outcome === undefined) return 'other';
    if (outcome !== 'none') stated.add(outcome);
  }
  return stated.size === 1 ? [...stated][0]! : 'other';
}

const VOTE_WORDS =
  /omröstning|votering|röstetal|(?<!\p{L})röst(er|ar|at|ade)?(?!\p{L})|ja-röst|nej-röst|\d+ (ja|nej) /iu;

/**
 * `no_vote` only when the handling is recorded in known sentences that show acclamation and nothing
 * mentions a vote. `unread`: a vote is mentioned but no figures were read.
 */
export function itemMethod(
  parts: readonly Section[],
  figures: number,
): { method: 'vote' | 'no_vote' | 'not_stated'; unread: boolean } {
  if (figures > 0) return { method: 'vote', unread: false };
  const council = votingSections(parts);
  if (council.some((p) => VOTE_WORDS.test(squash(p.text)))) {
    return { method: 'not_stated', unread: true };
  }
  const handling = council.filter((p) => p.heading !== 'Beslut').flatMap((p) => sentences(p.text));
  const known = (s: string) => [...ACCLAMATION, ...PROCEDURE].some((shape) => shape.test(s));
  const acclaimed =
    handling.every(known) && handling.some((s) => ACCLAMATION.some((shape) => shape.test(s)));
  return { method: acclaimed ? 'no_vote' : 'not_stated', unread: false };
}

const HEADED = /^Reservation(er)?( och särskilda yttranden)?$/;

/**
 * Parties that reserved themselves, read only under a reservation heading and only when every
 * sentence there is known. `unclear`: something about a reservation was not understood, and no
 * party is given for the item.
 */
export function itemReservations(
  parts: readonly Section[],
  profile: MinutesProfile,
): { parties: string[]; unclear: boolean } {
  const parties = new Set<string>();
  let unclear = parts
    .filter((p) => p.heading === 'Beslut' || p.heading === '')
    .some((p) => /reserver|reservation/i.test(p.text));
  for (const sentence of parts
    .filter((p) => HEADED.test(p.heading))
    .flatMap((p) => sentences(p.text))) {
    if (NOT_A_RESERVATION.some((shape) => shape.test(sentence))) continue;
    const match = RESERVATIONS.map((shape) => shape.exec(sentence)).find(Boolean);
    if (!match) {
      unclear = true;
      continue;
    }
    const { who = '', all = '' } = match.groups ?? {};
    const stated = partiesNamed(all, profile);
    const members = who ? who.split(/, | och /) : [];
    for (const member of members) {
      const mark = [...member.matchAll(partyMarks())].at(-1)?.[1];
      // "(-)" is known to have no party.
      if (mark === '-' || mark === '–') continue;
      if (mark === undefined) {
        // One member's party may be given by "som samtliga ledamöter i X".
        if (members.length > 1 || stated.length === 0) unclear = true;
        continue;
      }
      const code = partyCode(mark, profile);
      if (code && code !== 'other') parties.add(code);
      else unclear = true;
    }
    for (const code of stated) parties.add(code);
  }
  return { parties: unclear ? [] : [...parties].sort(), unclear };
}
