/** Kind, outcome, method and reservations of an item, from the known sentences of shapes.ts only. */
import { partiesNamed, partyCode, partyMarks, squash } from './parties.ts';
import type { MinutesProfile } from './profile.ts';
import {
  ACCLAMATION,
  AFFIRMATIVE,
  APPROVALS,
  ATT_APPROVALS,
  ATT_FOR_THE_PROPOSAL,
  ATT_HANDLING,
  ATT_OUTCOMES,
  BESIDE,
  ELECTION_HELD,
  EXCEPTED,
  FOR_THE_PROPOSAL,
  HANDLING,
  LOOKS_INTO,
  MEMBERS_RESERVE,
  MEMBERS_RESERVE_WITH_TEXT,
  MORE_THAN_NOTING,
  MOTION_POINTS,
  NOTING,
  RESERVATION_WITH_TEXT,
  NEUTRAL,
  NOT_A_RESERVATION,
  NOTED,
  ON_THE_MOTION,
  NO_PLACE_SHAPES,
  OUTCOME_SHAPES,
  PROCEDURE,
  QUALIFIER,
  REJECTED_MOTION_OF,
  RESERVATIONS,
  WITHDRAWN_ACCOUNT,
  type PlaceShapes,
} from './shapes.ts';
import { sentences, votingSections, type Section } from './text.ts';
import type { LocalItemKind, LocalOutcome } from './types.ts';

/**
 * From the title, and from the decision where the title names only the body that is manned
 * ("Regionstyrelse 2026-10-15 - 2030-10-14").
 */
export function itemKind(title: string, parts: readonly Section[] = []): LocalItemKind {
  const kind = titleKind(title);
  if (kind !== 'decision') return kind;
  const decision = parts.find((p) => p.heading === 'Beslut');
  return decision && ELECTION_HELD.test(squash(decision.text)) ? 'election' : kind;
}

function titleKind(title: string): LocalItemKind {
  // A matter tabled or sent back earlier keeps its kind.
  const t = title.toLowerCase().replace(/^(?:(?:bordlagd|återremitterad) )+/, '');
  if (
    /^(budgetdebatt|skifte av ordförande|ajournering|inledningsanförande|anförande av|särskild ordförande|välkomsthälsning|föredragningspromemoria|överlämnande$)(?!\p{L})/u.test(
      t,
    )
  ) {
    return 'procedural';
  }
  if (/^(bordlagda motioner)/.test(t)) return 'procedural';
  // What was sent round for the record, and motions their movers took back: nothing is decided.
  if (/^(meddelanden och |återtagande av motion)/.test(t)) return 'procedural';
  // The formalities a meeting opens with.
  if (
    /^(inledning och justering|bekräftande av fullmäktiges beslutsförhet|tillkännagivande av fullmäktiges sammanträde)(?!\p{L})/u.test(
      t,
    )
  ) {
    return 'procedural';
  }
  if (/^(anmälan av |inkomna |nyväckta |nya )(inkomna |nya )?motion/.test(t)) {
    return 'motions_filed';
  }
  if (/^inlämnade motion/.test(t)) return 'motions_filed';
  if (/^inlämnade (frågor|interpellationer)/.test(t)) return 'interpellation';
  if (/^(avskrivning|återrapport|redovisning)/.test(t)) return 'decision';
  if (/^(svar på |besvarande av )?motion/.test(t)) return 'motion_answer';
  if (
    /interpellation|frågestund|^(svar på |besvarande av |inkomna |enkel |enkla? )?fråg(a|or)(?!\p{L})/u.test(
      t,
    )
  ) {
    return 'interpellation';
  }
  if (
    /(?<!\p{L})(val|valärenden?|valförslag|fyllnadsval|avsägelser?)(?!\p{L})|entlediga|^val av|rösträkning och mandatfördelning/u.test(
      t,
    ) ||
    /^(befrielse från uppdrag|valberedningens förslag$)/u.test(t) ||
    // A replacement, also as the county administrative board reports it.
    /^(beslut från länsstyrelsen.* om )?(ny|nya) (ledamot|ledamöter|ersättare)(?!\p{L})/u.test(t)
  ) {
    return 'election';
  }
  if (
    /öppna|avslut|^mötet|^sammanträdet|^närvaro|justera(?![td])|justering|^upprop|föredragningslista|^anmäl|prisceremoni/.test(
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
  // Also after the board's lead-in, "… föreslår kommunfullmäktige besluta".
  const numbered = /^(?:.{0,60}?beslutar? (?:[Rr]egionfullmäktige:? )?)?1\. /u.test(flat);
  // A point starts with a capital letter, or is an "att …" that may end ", samt".
  const points = numbered ? flat.split(/(?:^|\s)\d{1,2}\. (?=\p{Lu}|att )/u) : [flat];
  return points
    .map((point) => point.trim().replace(/^([Aa]tt .*?),?(?: samt| och)?$/u, '$1'))
    .flatMap((point) => sentences(point))
    .filter(Boolean);
}

/** A word hyphenated over a line break, joined, so that "mo- tion" is still seen. */
const joined = (text: string) => text.replace(/(\p{Ll})- (?!och |eller )(?=\p{Ll})/gu, '$1');

const plain = (text: string) => squash(text).replace(/["”“]/g, '').replace(/\.$/, '').toLowerCase();

/** Whether the sentence's subject of a motion is the whole subject the item's title gives. */
const isSubjectOf = (title: string, object: string) =>
  plain(title).endsWith(` om ${plain(object)}`);

/**
 * Whether the words are the whole subject of a motion's title, none added and none left out. A mover
 * the title ends with must be the one the words are `from`. The one exception: a budget motion "om
 * Mål och budget …" is also called "om budget …".
 */
function isWholeSubject(title: string, object: string, from: string): boolean {
  const unmarked = (s: string) => plain(s.replace(/ \((?:\p{Lu}{1,3}|[-–])\)/gu, ''));
  const mover = ` från ${unmarked(from)}`;
  let subject = /^(?:svar på )?motion om (.+)$/u.exec(unmarked(title))?.[1];
  if (subject?.endsWith(mover)) subject = subject.slice(0, -mover.length);
  const said = unmarked(object);
  return subject === said || (said.startsWith('budget ') && subject === `mål och ${said}`);
}

const movers = (text: string) =>
  [...text.matchAll(/(\p{Lu}[\p{L}'’-]*(?: [\p{L}'’-]+){1,4}?) \((?:\p{Lu}{1,3}|[-–])\)/gu)].map(
    (m) => m[1]!.toLowerCase(),
  );

/** The subject a motion's title gives after its movers: "… (SD) om X", "… (V) - X". */
const titleSubject = (title: string) => /^.*\)\s*(?:om |- |– |: )(?:om )?(.+)$/u.exec(title)?.[1];

/**
 * Whether two wordings are one subject: the same words, or "att stärka …" for a title's
 * "stärk …". Nothing added, nothing left out.
 */
function sameSubject(title: string, object: string): boolean {
  const [first = '', ...rest] = plain(title).split(' ');
  const infinitive = /^att /iu.test(object);
  const [verb = '', ...said] = plain(object.replace(/^att /iu, '')).split(' ');
  return (
    (verb === first || (infinitive && verb === `${first}a`)) && said.join(' ') === rest.join(' ')
  );
}

/**
 * Whether the sentence names the same movers and the same subject as the title of the item's only
 * motion, although it words them otherwise than "motion om …".
 */
function isMotionOf(title: string, named: string | undefined, object: string): boolean {
  if (!named) return false;
  if (!/^(?:svar på )?motion /i.test(title) || title.match(/motion/gi)!.length !== 1) return false;
  const marks = title.match(/\((?:\p{Lu}{1,3}|[-–])\)/gu)?.length ?? 0;
  const said = movers(named);
  const lower = title.toLowerCase();
  const subject = titleSubject(title);
  return (
    said.length > 0 &&
    said.length === marks &&
    said.every((name) => lower.includes(name)) &&
    subject !== undefined &&
    sameSubject(subject, object)
  );
}

/** The outcome one sentence states, `none` for a known sentence without one, else undefined. */
function sentenceOutcome(
  sentence: string,
  kind: LocalItemKind | undefined,
  title: string,
  place: PlaceShapes,
): LocalOutcome | 'none' | undefined {
  if ([...NEUTRAL, ...place.neutral].some((shape) => shape.test(sentence))) return 'none';
  if (NOTING.some((shape) => shape.test(sentence)) && !MORE_THAN_NOTING.test(sentence)) {
    return 'other';
  }
  // A decision that leaves a part out is none of the plain outcomes, whatever shape it has.
  if (EXCEPTED.test(joined(sentence))) return undefined;
  if (kind === 'motion_answer') {
    const point = [...MOTION_POINTS, ...place.motionPoints].find(([, shape]) =>
      shape.test(sentence),
    );
    if (point) return point[0];
  }
  const rejected = REJECTED_MOTION_OF.exec(sentence)?.groups;
  if (rejected) {
    const { object = '', mover = '' } = rejected;
    return kind === 'motion_answer' && isWholeSubject(title, object, mover)
      ? 'rejected'
      : undefined;
  }
  for (const [outcome, shape] of [
    ...ON_THE_MOTION,
    ...OUTCOME_SHAPES,
    ...ATT_OUTCOMES,
    ...place.outcomes,
  ]) {
    const match = shape.exec(sentence);
    if (!match) continue;
    // A subject that says more than the title does may limit the decision to a part.
    const object = match.groups?.object;
    return object === undefined ||
      isSubjectOf(title, object) ||
      isMotionOf(title, match.groups?.movers, object)
      ? outcome
      : undefined;
  }
  // Adopting something says nothing about a motion.
  if (kind === 'motion_answer' || PUBLIC_PROPOSAL.test(joined(title))) return undefined;
  const own = joined(sentence);
  if (place.standalone?.some((shape) => shape.test(own))) {
    // Held to the same words as every other yes: a limit leaves it unread, and an assignment to
    // look into something is no yes by itself.
    if (QUALIFIER.test(own)) return undefined;
    return LOOKS_INTO.test(own) ? 'none' : 'approved';
  }
  for (const shape of [...APPROVALS, ...(place.soleApprovals ?? [])]) {
    const match = shape.exec(sentence);
    if (!match) continue;
    const object = match.groups?.object ?? '';
    // "godkänner att ärendet utgår" may do anything.
    return /^att(?!\p{L})/iu.test(object) || QUALIFIER.test(joined(object))
      ? undefined
      : 'approved';
  }
  return undefined;
}

/** A motion or a proposal from the public, about which a yes to the board may be a no. */
const PUBLIC_PROPOSAL =
  /motion|medborgarförslag|medborgarinitiativ|invånarförslag|ungdomsförslag|e-förslag|folkförslag|petition|förslag från (?:\p{L}+ )?(?:invånar|medborgar|allmänhet|ungdom)|initiativ/iu;

/** "dock längst till …", which may name the decision that would end the delegation. */
const DELEGATION_END =
  /, dock längst till (?:dess att kommunfullmäktige beslutar om att revidera eller upphäva )?/u;

/**
 * Whether a sentence of a decision is a known yes, or neutral. `undefined`: not known.
 * The whole of a yes is held to the same words as the object of an approval. An assignment to look
 * into something is neutral: a yes to it alone is not a yes to the matter.
 */
function affirmed(sentence: string, place: PlaceShapes): 'yes' | 'neutral' | undefined {
  if ([...NEUTRAL, ...BESIDE, ...place.neutral].some((shape) => shape.test(sentence)))
    return 'neutral';
  for (const shape of [
    ...APPROVALS,
    ...AFFIRMATIVE,
    ...ATT_APPROVALS,
    ...(place.soleApprovals ?? []),
    ...place.approvals,
  ]) {
    const match = shape.exec(sentence);
    if (!match) continue;
    const object = match.groups?.object ?? '';
    // Not doubtful: how long a delegation lasts.
    const whole = joined(sentence).replace(DELEGATION_END, ' till ');
    if (/^att(?!\p{L})/iu.test(object) || QUALIFIER.test(whole)) return undefined;
    return LOOKS_INTO.test(whole) ? 'neutral' : 'yes';
  }
  return undefined;
}

/**
 * Whether the council said yes to what its board proposed, in an ordinary decision. Every sentence
 * of the decision must be a known yes or neutral, and every sentence of the handling a known one:
 * the chair found for the board, or, where nothing is found, the decision is word for word the
 * proposal. Not where a vote, a motion or a proposal from the public is mentioned.
 */
function followedProposal(
  parts: readonly Section[],
  kind: LocalItemKind | undefined,
  title: string,
  decision: readonly string[],
  said: readonly string[],
  place: PlaceShapes,
): boolean {
  if (kind !== 'decision') return false;
  if ([title, ...said].some((s) => PUBLIC_PROPOSAL.test(joined(s)))) return false;
  if (parts.some((p) => VOTE_WORDS.test(withoutAcclamation(p.text)))) return false;
  const answers = said.map((s) => affirmed(s, place));
  if (answers.includes(undefined) || !answers.includes('yes')) return false;
  const handling = votingSections(parts)
    .filter((p) => p.heading !== 'Beslut')
    .flatMap((p) => sentences(p.text));
  let found = false;
  for (const sentence of handling) {
    if (
      [...FOR_THE_PROPOSAL, ...ATT_FOR_THE_PROPOSAL, ...place.forTheProposal].some((s) =>
        s.test(sentence),
      )
    )
      found = true;
    else if (
      ![...HANDLING, ...ATT_HANDLING, ...place.handling].some((shape) => shape.test(sentence))
    )
      return false;
  }
  if (found) return true;
  // Also written under "Yrkanden", as the only thing there.
  const claims = parts.filter((p) => p.heading === 'Yrkanden').flatMap((p) => sentences(p.text));
  if (
    handling.length === 0 &&
    claims.length === 1 &&
    ATT_FOR_THE_PROPOSAL.some((shape) => shape.test(claims[0]!))
  ) {
    return true;
  }
  const proposals = parts.filter((p) => p.heading === 'Förslag till beslut');
  if (proposals.length !== 1) return false;
  const proposed = squash(proposals[0]!.text);
  return (
    (place.proposalLead ? proposed.replace(place.proposalLead, '') : proposed) ===
    squash(decision.join('\n'))
  );
}

/**
 * The outcome of the decision: every sentence in it must be known, and those that state an outcome
 * must state the same one (several known ones are `other`). A decision with a sentence that is not
 * known is `approved` when it follows the board's proposal, and else `not_stated`.
 */
export function itemOutcome(
  parts: readonly Section[],
  kind?: LocalItemKind,
  title = '',
  place: PlaceShapes = NO_PLACE_SHAPES,
): LocalOutcome {
  const decision = parts.filter((p) => p.heading === 'Beslut').map((p) => p.text);
  const body = parts.map((p) => p.text).join('\n');
  // Without a "Beslut" heading, only a known sentence that tables something counts.
  if (decision.length === 0) {
    // What the council did with the item, printed under the board's proposal: the one sentence there.
    const handled = /^\s*Kommunfullmäktiges behandling\s*$([^]*)/mu.exec(body)?.[1];
    const account = handled ? sentences(handled) : [];
    if (
      kind === 'motion_answer' &&
      account.length === 1 &&
      place.withdrawn.some((shape) => shape.test(account[0]!))
    ) {
      return 'withdrawn';
    }
    const own = /^\s*Kommunfullmäktige bordlägger(?!\p{L})[^]*/mu.exec(body)?.[0] ?? '';
    const first = sentences(own)[0];
    return first && sentenceOutcome(first, kind, title, place) === 'tabled'
      ? 'tabled'
      : 'not_stated';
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
    const outcome = sentenceOutcome(sentence, kind, title, place);
    if (outcome === undefined) {
      return followedProposal(parts, kind, title, decision, said, place)
        ? 'approved'
        : 'not_stated';
    }
    if (outcome !== 'none') stated.add(outcome);
  }
  if (stated.size === 0) return 'not_stated';
  return stated.size === 1 ? [...stated][0]! : 'other';
}

/** A text without "utan omröstning", which says that there was no vote. */
const withoutAcclamation = (text: string) => squash(text).replace(/utan omröstning/giu, '');

const VOTE_WORDS =
  /omröstning|votering|röstetal|(?<!\p{L})röst(er|ar|at|ade)?(?!\p{L})|ja-röst|nej-röst|\d+ (ja|nej) /iu;

/**
 * `no_vote` only when the handling is recorded in known sentences that show acclamation and nothing
 * mentions a vote. `unread`: a vote is mentioned but no figures were read.
 */
export function itemMethod(
  parts: readonly Section[],
  figures: number,
  place: PlaceShapes = NO_PLACE_SHAPES,
): { method: 'vote' | 'no_vote' | 'not_stated'; unread: boolean } {
  if (figures > 0) return { method: 'vote', unread: false };
  const council = votingSections(parts);
  if (council.some((p) => VOTE_WORDS.test(withoutAcclamation(p.text)))) {
    return { method: 'not_stated', unread: true };
  }
  const handling = council.filter((p) => p.heading !== 'Beslut').flatMap((p) => sentences(p.text));
  const yes = [...ACCLAMATION, ...ATT_FOR_THE_PROPOSAL, ...place.forTheProposal];
  const known = (s: string) =>
    [...yes, ...PROCEDURE, ...place.handling].some((shape) => shape.test(s));
  const acclaimed = handling.every(known) && handling.some((s) => yes.some((r) => r.test(s)));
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
): { parties: string[]; unclear: boolean; missed?: boolean } {
  const parties = new Set<string>();
  let unclear = parts
    .filter((p) => p.heading === 'Beslut' || p.heading === '')
    .some((p) => /reserverar? sig|reservation(?! i kommunstyrelsen)/i.test(squash(p.text)));
  let ownText = false;
  let missed = false;
  for (const sentence of parts
    .filter((p) => HEADED.test(p.heading))
    // A misprint, "Name, (P) Next Name (P)": the mark goes back to its name.
    .flatMap((p) =>
      sentences(p.text.replace(/(\p{Ll}), (\((?:\p{Lu}{1,3}|Ör[Pp])\))(?= )/gu, '$1 $2,')),
    )) {
    if (NOT_A_RESERVATION.some((shape) => shape.test(sentence))) continue;
    const withText =
      RESERVATION_WITH_TEXT.exec(sentence) ??
      MEMBERS_RESERVE_WITH_TEXT.exec(sentence) ??
      profile.shapes?.reservationsWithText?.map((shape) => shape.exec(sentence)).find(Boolean);
    const match =
      withText ??
      [...(profile.shapes?.reservations ?? []), MEMBERS_RESERVE, ...RESERVATIONS]
        .map((shape) => shape.exec(sentence))
        .find(Boolean);
    if (!match) {
      // What a party wrote as the grounds of its reservation.
      if (!ownText) unclear = true;
      else if (/reserverar? sig/iu.test(sentence)) missed = true;
      continue;
    }
    if (withText) ownText = true;
    const { who = '', all = '', marks = '', list = '', codes = '' } = match.groups ?? {};
    const stated = partiesNamed(all, profile);
    const abbreviated = [
      ...[...marks.matchAll(partyMarks())].map((m) => m[1]!),
      ...[...list.matchAll(/ för (\p{Lu}{1,3}) till förmån/gu)].map((m) => m[1]!),
      // Written without parentheses: "Ledamöterna från M och D".
      ...(codes ? codes.split(/, | och /) : []),
    ];
    for (const mark of abbreviated) {
      const code = partyCode(mark, profile);
      if (code && code !== 'other') parties.add(code);
      else unclear = true;
    }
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
  return { parties: unclear ? [] : [...parties].sort(), unclear, ...(missed ? { missed } : {}) };
}
