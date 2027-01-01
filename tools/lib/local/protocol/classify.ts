/** Kind, outcome, method and reservations of an item, from fixed phrasings only. */
import { partiesNamed, partyCode, squash } from './parties.ts';
import type { MinutesProfile } from './profile.ts';
import { sentences, type Section } from './text.ts';
import type { LocalItemKind, LocalOutcome } from './types.ts';

export function itemKind(title: string): LocalItemKind {
  const t = title.toLowerCase();
  if (/^(bordlagda motioner)/.test(t)) return 'procedural';
  if (/^(anmälan av |inkomna |nyväckta |nya )(inkomna |nya )?motion/.test(t)) {
    return 'motions_filed';
  }
  if (/^(avskrivning|återrapport|redovisning)/.test(t)) return 'decision';
  if (/^(svar på )?motion/.test(t)) return 'motion_answer';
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

const OUTCOMES: [Exclude<LocalOutcome, 'other' | 'not_stated'>, RegExp][] = [
  ['answered', /\bbesvar(ad|at|ade|as|ar)\b/],
  ['rejected', /\b(avslå|avslår|avslås|avslagit|avslog)\b/],
  ['lapsed', /\b(avskrivs|avskriver|avskriva)\b/],
  [
    'withdrawn',
    /(?<!\p{L})(dragits tillbaka|återtagits|återkallats|drar tillbaka|utgår)(?!\p{L})/u,
  ],
  ['tabled', /\b(bordlägger|bordläggs|bordlades|bordlagd(es)?)\b/],
  ['referred', /(?<!\p{L})(åter)?remitter\p{L}*|för (vidare )?beredning/u],
  [
    'approved',
    /(?<!\p{L})(bifaller|bifalla|bifalls|bifallits|bifall|godkänner|godkänna|godkänns|antar|anta|antas|fastställer|fastställa|fastställs|beviljar|beviljas|entledigar|utser|väljer|förrättar|medger|medges|utses|uppdrar|ger)(?!\p{L})/u,
  ],
];

const NOTED = /\b(noter(ar|as)|lägg(er|s)? (den |det |dem )?till handlingarna)\b/;

/** The outcome the decision's own words give. */
export function itemOutcome(parts: readonly Section[]): LocalOutcome {
  const decision = parts.filter((p) => p.heading === 'Beslut').map((p) => p.text);
  const body = parts.map((p) => p.text).join('\n');
  // Without a "Beslut" heading, only a sentence in which the council itself acts counts.
  const text = squash(
    decision.length
      ? decision.join(' ')
      : (sentences(
          // From the first line that opens with it, so that a title above is not glued on.
          /^\s*(?:Kommun|Region)fullmäktige (?:bordlägger|avslår|bifaller|godkänner)(?!\p{L})[^]*/mu.exec(
            body,
          )?.[0] ?? '',
        )[0] ?? ''),
  ).toLowerCase();
  if (!text) return 'not_stated';
  const found = new Set(OUTCOMES.filter(([, p]) => p.test(text)).map(([o]) => o));
  if (found.size === 0) {
    // A motion that is only noted because its mover took it back.
    if (
      NOTED.test(text) &&
      /motionen [^.]{0,80}?(dragits tillbaka|återtagits|återkallats)/.test(squash(body))
    ) {
      return 'withdrawn';
    }
    return 'other';
  }
  if (found.has('answered')) return 'answered';
  // Points that went different ways have no single outcome.
  if (found.has('approved') && found.has('rejected')) return 'other';
  return found.size === 1 ? [...found][0]! : 'other';
}

const VOTE_HELD =
  /(omröstning|votering)(en)? (begär(s|des) och (verkställ|genomför)|genomförs|verkställs|genomfördes)|röstetalen|voteringslista/i;
const NO_VOTE =
  /ordförande\p{L}* (först |sedan |slutligen )?(ställer [^.]*? och )?(finner|konstaterar)|ordförande\p{L}* (först )?finner|bifalle(r|t) (genom|med) acklamation|utan (om|v)rösta?ning|finner att (kommun|region)fullmäktige/iu;

export function itemMethod(text: string, figures: number): 'vote' | 'no_vote' | 'not_stated' {
  const flat = squash(text);
  if (figures > 0 || VOTE_HELD.test(flat)) return 'vote';
  return NO_VOTE.test(flat) ? 'no_vote' : 'not_stated';
}

const RESERVING =
  /reserver(ar|ade) sig|(anmäler|inkommit med|lämnar) [^.]*reservation|reservation(en)? (mot|till förmån)/i;

/**
 * Parties that reserved themselves. Read under a reservation heading, or else from sentences in the
 * present tense, never from the list of documents behind the item.
 */
export function itemReservations(
  parts: readonly Section[],
  profile: MinutesProfile,
): { parties: string[]; unread: boolean } {
  const headed = parts.filter((p) =>
    /^Reservation(er)?( och särskilda yttranden)?$/.test(p.heading),
  );
  const source = headed.length
    ? headed.flatMap((p) => sentences(p.text)).filter((s) => /reserv/i.test(s))
    : parts
        .filter((p) => p.heading === 'Beslut' || p.heading === '')
        .flatMap((p) => sentences(p.text))
        .filter((s) => RESERVING.test(s) && !/nämnd|styrelsen\b/i.test(s));
  const parties = new Set<string>();
  let reserving = false;
  for (const sentence of source) {
    // The party whose proposal is supported is not thereby the one reserving.
    const who = sentence.replace(
      /till förmån för .*?(förslag(et)?|yrkande(t|n)?)(?!\p{L})/giu,
      ' ',
    );
    if (!RESERVING.test(sentence)) continue;
    reserving = true;
    for (const m of who.matchAll(/\(([^()]{1,45})\)/g)) {
      const code = partyCode(m[1]!, profile);
      if (code && code !== 'other') parties.add(code);
    }
    for (const code of partiesNamed(who, profile)) parties.add(code);
  }
  return { parties: [...parties].sort(), unread: reserving && parties.size === 0 };
}
