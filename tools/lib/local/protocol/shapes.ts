/**
 * Every sentence the parser understands, as the minutes of the places write them. Each is matched
 * against a whole sentence; anything else is not understood, and the item then says less
 * (`other`, `not_stated`, totals only, no reservations) with a warning. Add a shape only for a
 * sentence seen in real minutes, and never one that matches a part of a sentence.
 */
import type { LocalItemKind, LocalOutcome } from './types.ts';

/** The whole sentence; its full stop may be missing at the end of a section. */
const whole = (source: string, flags = 'u') => new RegExp(`^(?:${source})\\.?$`, flags);

const COUNCIL = String.raw`(?:Kommunful+mäktige|Regionfullmäktige|Fullmäktige)`;

/** A first and a last name, possibly with a party mark. */
const NAME = String.raw`\p{Lu}[\p{L}'’\-]*(?: (?:(?:af|von|van|de) )*\p{Lu}[\p{L}'’\-]*){1,4}(?: \((?:\p{Lu}{1,3}|[-–])\)s?)?`;
const NAMES = `${NAME}(?:(?:, | och )${NAME})*`;
/** Names of which some are printed without a party mark. */
const NAMES_ANY = String.raw`\p{Lu}[\p{L}'’\-]*(?: \p{Lu}[\p{L}'’\-]*){1,4}(?: \(\p{Lu}{1,3}\))?(?:(?:, | och )\p{Lu}[\p{L}'’\-]*(?: \p{Lu}[\p{L}'’\-]*){1,4}(?: \(\p{Lu}{1,3}\))?)*`;

const PARTY = String.raw`(?:Malmölistan|Socialdemokraterna|Moderaterna|Sverigedemokraterna|Vänsterpartiet|Centerpartiet|Kristdemokraterna|Liberalerna|Miljöpartiet de gröna|Miljöpartiet De Gröna|Miljöpartiet)`;
const PARTIES = `${PARTY}(?:(?:, | och )${PARTY})*`;

/**
 * A part of the matter is left out or singled out, which makes a yes to it no plain yes. An
 * exemption stays readable only as the object itself ("godkänner undantag från taxan"), and an
 * amount "exklusive moms" leaves nothing out. "Upphör … vad avser" says what of an earlier
 * decision ends.
 */
export const EXCEPTED =
  /med (?:\p{L}+ )?undantag|(?<!\p{L})undantaget(?! från)(?!\p{L})|(?<!\p{L})(?:undantas|undantages|undantagna|frånsett|bortsett från|så när som på|till vissa delar)|(?<!\p{L})(?:exklusive|exkl)(?!\p{L})(?!\.? (?:moms|mervärdesskatt))|(?<!upphör [^.]*)(?<!\p{L})(?:såvitt|vad) (?:avser|gäller)(?!\p{L})|(?<!\p{L})i (?:den|de) del(?:en|ar|arna)? (?:som )?(?:avser|gäller|rör)(?!\p{L})/iu;

/** Words that turn a decision around, limit it or point at something other than the item. */
export const QUALIFIER = new RegExp(
  String.raw`(?<!\p{L})(inte|ej|icke|ingen|inga|inget|varken|aldrig|delvis|utom|förutom|dock|men|utgår)(?!\p{L})|skjut(?:s|as) upp|avslå|avslag|bifall|yrkande|återremi|remitt|bordl|avskri|upphäv|besvar|att-sats|motion|vilande|(?:utred|bered)\p{L}*(?: [^.]*?)??(?<! tills) vidare(?!\p{L})|vidare (?:utred|bered)|${EXCEPTED.source}`,
  'iu',
);

/** An assignment to look into something: beside a yes it changes nothing, alone it is no yes. */
export const LOOKS_INTO =
  /(?<!\p{L})(utreda|utvärdera|undersöka|analysera|överväga|pröva|se över|kartlägga|återkomma|arbeta vidare)(?!\p{L})|översyn|utredning|förstudie|kartläggning/iu;

// ---- Outcomes

/** The verbs with which the council says yes to something. */
const VERBS = 'antar|godkänner|fastställer|utser|utökar|ändrar|beviljar|befriar|uppdrar|uppmanar';

/**
 * Verbs that, inside the reason of a referral, make it unclear whether more was decided
 * ("återremitterar ärendet för vidare beredning och anslår 5 mnkr").
 */
const ALSO_DECIDES = `${VERBS}|anslår|avsätter|tillför|anvisar|omfördelar|avslår|bifaller|beslutar|begär|upphäver|avbryter|stoppar|ger`;

/** What an approval is about; free text without a qualifier or a second verb. */
const OBJECT = String.raw`(?<object>.+?)`;

export const APPROVALS: readonly RegExp[] = [
  whole(`${COUNCIL} (?:antar|godkänner|fastställer|utser|entledigar) ${OBJECT}`),
  whole(`${COUNCIL} beslutar(?: att)? (?:anta|godkänna|fastställa) ${OBJECT}`),
  // "X godkänns enligt bilaga 1 till utlåtandet."
  whole(
    String.raw`(?<object>(?:(?! att ).)+?),? (?:godkänns|antas|fastställs|beviljas)(?: för \d{4} till [\d,]+ procent|, att gälla från [\d\- ]+ till [\d\- ]+| (?:enligt|i enlighet med) bilaga(?: \d+)?(?: till utlåtandet)?)?`,
  ),
  whole(String.raw`\p{Lu}\p{Ll}+nämnden medges rätt att (?:genomföra|fortsätta planera) ${OBJECT}`),
  whole(`${COUNCIL} förrättar valen enligt valberedningens förslag`),
];

/** The reason given after the subject of a motion. */
const REASON = '(?: med hänvisning till vad som redovisas i ärendet)?';
const MOTION_ABOUT = String.raw`motion(?:en)?(?: (?:av|från) (?<movers>${NAMES}))? om (?<object>.+?)${REASON}`;

/** The council's own verb on the motion itself. */
export const ON_THE_MOTION: readonly [LocalOutcome, RegExp][] = [
  ['rejected', whole(`${COUNCIL} avslår ${MOTION_ABOUT}`)],
  ['rejected', whole(String.raw`${COUNCIL} avslår ${NAMES} motion om (?<object>.+?)${REASON}`)],
  ['rejected', whole(`(?:${COUNCIL} avslår motionen|Motionen avslås)`)],
  ['approved', whole(`${COUNCIL} bifaller ${MOTION_ABOUT}`)],
  ['approved', whole(`(?:${COUNCIL} bifaller motionen|Motionen bifalls)`)],
  ['answered', whole(`${COUNCIL} anser ${MOTION_ABOUT.replace(REASON, '')} besvarad${REASON}`)],
];

/**
 * The council takes note of something and decides nothing else: an outcome that is none of the
 * others (`other`). Not with a word that says more than that.
 */
export const NOTING: readonly RegExp[] = [
  whole('(?:Informationen|Redovisningen) noteras'),
  whole(`${COUNCIL} lägger .+? till handlingarna`),
  whole(String.raw`.+? läggs till handlingarna`),
  whole(String.raw`.+? noteras inkomna`),
  whole(
    String.raw`[Aa]tt (?:tillstyrka (?:att )?regionfullmäktige (?:besluta|beslutar) att )?lägga (?:(?! att ).)+? till handlingarna`,
  ),
];

export const MORE_THAN_NOTING =
  /(?<!\p{L})(inte|ej|men|dock)(?!\p{L})|avslå|avslag|bifall|återremi|godkän|fastställ|antas|antar/iu;

/** One point of a decision on a motion with several. */
export const MOTION_POINTS: readonly [LocalOutcome, RegExp][] = [
  ['answered', whole(String.raw`Motionens \p{L}+ yrkande anses besvarat`)],
  ['rejected', whole(String.raw`Motionens \p{L}+ yrkande avslås`)],
  ['approved', whole(String.raw`Motionens \p{L}+ yrkande bifalls`)],
];

export const OUTCOME_SHAPES: readonly [LocalOutcome, RegExp][] = [
  ['rejected', whole(`(?:Medborgarförslaget avslås|${COUNCIL} avslår medborgarförslaget)`)],
  ['answered', whole('(?:Motionen|Interpellationen|Frågan) anses besvarad')],
  ['answered', whole('Interpellationen är besvarad')],
  ['answered', whole('Motionen besvaras med hänvisning till vad som sägs i utlåtandet')],
  ['answered', whole(`${COUNCIL} anser motionen besvarad${REASON}`)],
  ['tabled', whole(`${COUNCIL} bordlägger ärendet till ett kommande sammanträde`)],
  [
    'referred',
    whole(
      // The reason may not go on into a second decision.
      String.raw`${COUNCIL} återremitterar ärendet(?: till \p{Ll}+(?:nämnden|styrelsen))?(?: för (?:att )?(?:(?! (?:inte|samtidigt|${ALSO_DECIDES}) ).)+)?`,
    ),
  ],
  [
    'referred',
    whole(
      String.raw`Ärendet återremitteras med stöd av kommunallagens regler om minoritetsåterremiss(?: och med motivering som anförs i (?:(?! (?:inte|samtidigt|${ALSO_DECIDES}) ).)+)?`,
    ),
  ],
  [
    'tabled',
    whole(
      String.raw`${COUNCIL} bordlägger (?:motionen|ärendet|interpellationen(?: med nummer \d+ på föredragningslistan)?)`,
    ),
  ],
  [
    'tabled',
    whole(String.raw`${COUNCIL} bordlägger motionerna med nummer [\d, och\-]+ i kungörelsen`),
  ],
  [
    'referred',
    whole(
      String.raw`${COUNCIL} överlämnar motion(?:en)?(?: från ${NAMES})?(?: om [^,;]+?)? till \p{Ll}+styrelsen för beredning`,
    ),
  ],
  [
    'referred',
    whole(
      String.raw`(?:Ärendet återremitteras till \p{Ll}+|${COUNCIL} beslutar att återremittera ärendet)`,
    ),
  ],
  ['withdrawn', whole('Motionen (?:har )?(?:dragits tillbaka|återtagits)')],
  ['lapsed', whole(`${COUNCIL} avskriver motionen`)],
  [
    'lapsed',
    whole(
      String.raw`(?:Motioner|Interpellationer) som väckts under föregående mandatperiod(?:(?! inte ).)*, avskrivs från vidare behandling`,
    ),
  ],
];

/** Sentences of a decision that say nothing about its outcome. */
export const NEUTRAL: readonly RegExp[] = [
  whole(`${COUNCIL} beslutar`),
  whole('(?:Interpellationen|Frågan) får ställas'),
  whole(`${COUNCIL} justerar paragrafen omedelbart`),
  whole(String.raw`(?:${COUNCIL} beslutar att b|B)eslutet träder i kraft [\d\-]+`),
  whole('Beslutet gäller från kungörandet'),
  whole(String.raw`Ärendet anmäls till \p{Ll}+nämnden`),
  whole(String.raw`Utgifterna(?: för [^,]+?)? (?:ska rymmas inom|behandlas i) [^,]+`),
  whole(String.raw`Sammanträdet ajourneras mellan kl\. [\d.\- ]+`),
  whole('Paragrafen förklaras omedelbart justerad'),
  whole(String.raw`Sammanträdet ajourneras för \p{Ll}+ överläggning kl\. [\d.\- ]+`),
  whole(String.raw`Justering sker \p{L}+ [\d\-]+ klockan [\d:.]+ i [^.]+`),
];

/** A decision that begins by holding an election: the item is one, whatever its title says. */
export const ELECTION_HELD = /^\p{Lu}?\p{Ll}*fullmäktige förrättar val(en|et)?(?!\p{L})/iu;

/** "Informationen noteras" with this account of the item means the motion was withdrawn. */
export const NOTED = whole('Informationen noteras');
export const WITHDRAWN_ACCOUNT = whole(
  String.raw`Anmäls att motionen från ${NAMES}(?:, alla \(\p{Lu}{1,3}\))?,? har dragits tillbaka`,
);

// ---- Acclamation

const MEMBERS = String.raw`(?:kommunfullmäktige|regionfullmäktige|fullmäktige)`;
const PROPOSAL = String.raw`(?:enligt|i enlighet med) (?:\p{Ll}+styrelsens|presidiets) förslag`;
const ADDED = String.raw`(?: med tillägg från borgarråd(?:et)? ${NAMES})?`;

export const ACCLAMATION: readonly RegExp[] = [
  whole(
    `Ordföranden ställer (?:förslagen|bägge yrkandena|de bägge förslagen) mot varandra och finner att ${MEMBERS} (?:beslutar|beslutat) (?:${PROPOSAL}${ADDED}|att avslå motionen)`,
  ),
  whole(`Ordföranden finner att ${MEMBERS} beslutar ${PROPOSAL}${ADDED}`),
  whole(
    String.raw`Ordföranden finner först att det bara föreligger (?:bifall|bifallsyrkanden) till \p{Ll}+styrelsens förslag och finner att ${MEMBERS} bifallit detsamma`,
  ),
  whole(
    String.raw`Ordföranden ställer (?:först|sedan|slutligen) (?:[\p{L} ]+?(?:yrkandet|yrkandena|yrkande|yrkanden|förslag)) under proposition, bifall mot avslag(?: mot avslag)?, och finner att ${MEMBERS} (?:beslutat att avslå(?: avslagit)? \p{Ll}+|avslagit \p{Ll}+|beslutat ${PROPOSAL})`,
  ),
  whole(`Ordföranden finner att ${MEMBERS} (?:beslutar|beslutat) ${PROPOSAL}`),
  whole(
    'Ordföranden konstaterar att det finns ett förslag till beslut och att kommunfullmäktige beslutar enligt det förslaget',
  ),
  whole(
    `${COUNCIL} beslutar utan omröstning med bifall till de föreliggande och framställda förslagen`,
  ),
  whole(
    `Ordförande ställer proposition(?: (?:på|mellan) förslagen)? och finner att ${MEMBERS} beslutar (?:${PROPOSAL}|enligt detta)`,
  ),
  whole(
    String.raw`Ordförande ställer \p{Ll}+styrelsens förslag mot yrkandet från ${NAME}(?: med flera)? och finner att ${MEMBERS} beslutar ${PROPOSAL}`,
  ),
];

export const PROCEDURE: readonly RegExp[] = [
  whole(
    `Ordföranden konstaterar att det finns ett förslag till beslut och det är kommunstyrelsens förslag(?: med tillägg från borgarråd(?:et)? ${NAMES})?`,
  ),
  whole(
    String.raw`Då överläggningarna avslutats finner ordförande att endast \p{Ll}+(?: presidiums)? förslag till beslut föreligger`,
  ),
  whole(
    'Ordföranden frågar om kommunfullmäktige godtar kompletteringen av ärendets beslutsunderlag och finner att så är fallet',
  ),
];

// ---- A yes to the proposal of the board

/** Free text inside one sentence, without an "att" clause, which may hold any decision. */
const THING = String.raw`(?:(?! att ).)+?`;
const DATE = String.raw`(?:den )?(?:\d{4}-\d\d-\s?\d\d|\d{1,2} \p{Ll}+ \d{4})`;
/** What may follow "godkänns", "antas" and "fastställs". */
const AFTER = String.raw`(?:,? att (?:börja )?gälla (?:från(?: och med)?|till(?: och med)?) ${DATE}(?: till (?:och med )?${DATE})?|,? och börjar gälla från ${DATE}|,? (?:enligt|i enlighet med) bilaga(?: [\d\-]+)?(?: till utlåtandet)?| med hänvisning till vad som sägs i utlåtandet| med föreslagna förändringar| i sin helhet)*`;
const ASSEMBLY = String.raw`(?:Kommunful+mäktige|Regionfullmäktige|Fullmäktige)`;

/** A number as the minutes write how many of something there are to be. */
const COUNT = String.raw`(?:\d+|en|ett|två|tre|fyra|fem|sex|sju|åtta|nio|tio|elva|tolv)`;

/** What "att X ska …" may go on with; anything else ("ska vara avslagen") is not read. */
const SHALL = [
  String.raw`vara ${COUNT}(?:, med befattningar motsvarande heltid \(\d+/\d+\))?`,
  String.raw`(?:utbetalas|betalas ut) till [^:]+(?:: .+)?`,
  String.raw`gälla (?:till och med|från(?: och med)?) ${DATE}`,
  String.raw`gälla med omedelbar verkan fr\.o\.m\. ${ASSEMBLY}s beslut i ärendet`,
].join('|');

/**
 * The sentences of a decision that say yes to something or carry it out. A decision is read as the
 * board's proposal adopted only when each of its sentences is one of these, an approval
 * (`APPROVALS`) or neutral. The object of one is held to the same words as an approval's.
 */
export const AFFIRMATIVE: readonly RegExp[] = [
  whole(
    String.raw`${ASSEMBLY} (?:${VERBS}) (?<object>${THING}(?:,? att (?:börja )?gälla ${THING})?)`,
  ),
  whole(String.raw`${ASSEMBLY} anser uppdrag (?<object>${THING}) som fullgjort`),
  whole(
    String.raw`${ASSEMBLY} beslutar(?: att)? (?:godkänna|anta|fastställa|uppdra) (?<object>.+?)`,
  ),
  whole(
    String.raw`${ASSEMBLY} beslutar att tillsammans med (?<object>${THING}) bilda (?:den|en) ideella föreningen ${THING}`,
  ),
  whole(
    String.raw`${ASSEMBLY} beslutar att (?<object>${THING}) (?:ska (?:${SHALL})|avvecklas från och med ${DATE}|utbetalas till ${THING}(?:: .+)?)`,
  ),
  whole(String.raw`(?<object>${THING}),? (?:godkänns|antas|fastställs)${AFTER}`),
  whole(
    String.raw`\p{Lu}[\p{Ll}\-]+(?:nämnden|styrelsen) medges (?:rätt att (?:genomföra|fortsätta planera)|finansiering (?:om|med)) (?<object>.+?)`,
  ),
  whole(
    String.raw`\p{Lu}[\p{Ll}\-]+(?:nämnden|styrelsen) (?:ges delegation att|får i uppdrag att|ska (?:genomföra|besluta om|utveckla|i den centrala upphandlingen)) (?<object>.+?)`,
  ),
  whole(
    String.raw`(?:\p{Lu}\p{Ll}+ )?Stadshus AB uppmanas (?:att för egen del |ge )(?<object>.+?)`,
  ),
  whole(String.raw`Samtliga nämnder ska inarbeta (?<object>.+?)`),
  whole(
    String.raw`Arvode för (?<object>${THING}) om \d+ % av helt arvode (?:ska utges|upphör) från(?: och med)? ${THING}`,
  ),
  whole(
    String.raw`(?:Kommunal inkomstskatt|Begravningsavgift) utdebiteras år \d{4} med (?<object>.+?)`,
  ),
  whole(String.raw`Partistöd utbetalas för \d{4} till (?<object>.+?)`),
  whole(String.raw`(?<object>Revisorskollegiet) tilldelas \d[\d ]* tkr${THING}`),
  whole(String.raw`(?<object>${THING}),? upphör därmed att gälla`),
  // Wordings met in the pilot. Each is held to what it says there.
  whole(
    String.raw`(?<object>(?:Riktlinjer|Finanspolicy) .+?),? upphör därmed att gälla(?: när den nya enligt punkt \d+ börjar att gälla)?`,
  ),
  whole(
    String.raw`(?<object>${THING}) godkänns och \p{Ll}+(?:nämnden|styrelsen) medges rätt att träffa (?:överenskommelsen?|erforderliga)(?: ${THING})?`,
  ),
  whole(
    String.raw`${ASSEMBLY} uppmanar (?<object>\p{Ll}+ (?:nämnden|styrelsen)) att beakta ${THING}`,
  ),
  whole(
    String.raw`\p{Lu}\p{Ll}+styrelsen utgör pensionsmyndighet och har i uppgift att tolka och tillämpa (?<object>${THING})`,
  ),
  whole(
    String.raw`Delegation enligt punkt(?:en|erna) (?<object>[\d och,]+) ovan gäller tills vidare(?:, dock längst till .+)?`,
  ),
];

/** Sentences in a decision that decide nothing: a lead-in, a publication, an answer to a referral. */
export const BESIDE: readonly RegExp[] = [
  whole('Kommunstyrelsen föreslår kommunfullmäktige besluta'),
  whole(
    'Föreskrifterna kungörs genom att det på kommunens digitala anslagstavla tillkännages att protokoll för de beslutade föreskrifterna har justerats',
  ),
  whole(String.raw`Som svar på minoritetsåterremissen hänvisas till vad som sägs i ${THING}`),
];

/** A finding by the chair, or by the council itself, that the board's proposal is the decision. */
const BOARD = String.raw`(?:(?:kommun|region)styrelsens|presidiets) förslag(?: till beslut)?`;
const BODY = String.raw`(?:kommun|region)?fullmäktige`;
const PUT = String.raw`(?:ställer (?:(?! finner | bifalls| avslås).)+? och )?`;
export const FOR_THE_PROPOSAL: readonly RegExp[] = [
  whole(
    String.raw`Ordföranden? ${PUT}finner att ${BODY} (?:beslutar|beslutat) (?:enligt|i enlighet med) ${BOARD}(?: med tillägg från borgarråd(?:et)? ${NAMES})?`,
  ),
  whole(
    String.raw`Ordföranden? ${PUT}(?:finner|konstaterar) att ${BODY} (?:beslutat att bifalla|bifallit(?: samtliga beslutspunkter i)?) ${BOARD}(?: samt att kommunfullmäktige avslagit (?:ändringsyrkandet|tilläggsyrkandet))?`,
  ),
  whole(
    String.raw`Ordföranden? (?:finner|konstaterar) att det (?:finns|bara föreligger) ett förslag till beslut och att ${BODY} (?:beslutar enligt det(?:ta)? förslag(?:et)?|bifallit detsamma)`,
  ),
  whole(
    `${COUNCIL} beslutar utan omröstning med bifall till de föreliggande och framställda förslagen`,
  ),
];

/** Other sentences of the handling that conclude nothing. */
export const HANDLING: readonly RegExp[] = [
  whole(
    String.raw`Ordföranden konstaterar att det finns ett förslag till beslut och det är kommunstyrelsens förslag(?: med tillägg från borgarråd(?:et)? ${NAMES})?`,
  ),
  whole(
    String.raw`Ordföranden konstaterar att det finns (?:två|tre|fyra|fem|sex|sju) förslag till beslut, kommunstyrelsens förslag(?:(?:,| samt| och) (?:\p{Lu}\p{Ll}+s(?: och \p{Lu}\p{Ll}+s)? förslag))+`,
  ),
  whole(String.raw`Under överläggningen i ärendet yttrar sig även ${NAMES}`),
  whole(`${COUNCIL} godkänner följande propositionsordning`),
  whole(
    String.raw`${COUNCIL} godkänner en propositionsordning som innebär att (?:samtliga förslag ställs mot varandra|ordföranden först ställer varje beslutspunkt (?:(?! finner ).)+)`,
  ),
  whole('Protokollet för detta ärende läses upp och förklaras omedelbart justerat'),
  whole(
    'Ordföranden frågar om kommunfullmäktige godtar kompletteringen av ärendets beslutsunderlag och finner att så är fallet',
  ),
];

// ---- Votes

/** The figures of a vote: yes, no. */
export const FIGURES: readonly RegExp[] = [
  whole(
    String.raw`Omröstning(?:en)? (?:genomförs med omröstningsapparat och )?utfaller med (\d+) ja-röster mot (\d+) nej-röster`,
  ),
  whole(
    String.raw`(?:Omröstningsresultat )?Omröstning \d+, med (\d+) ja-röster (?:mot|och) (\d+) nej-röster beslutar kommunfullmäktige enligt .+?`,
  ),
  whole(
    String.raw`Med (\d+) ja-röster mot (\d+) nej-röster(?: och (\d+) som avstår)? finner ordförand(?:en|e) att kommunfullmäktige (?:beslutat att bifalla|bifaller) kommunstyrelsens? förslag(?: att besvara (?:motionen|de tre första att-satserna i motionen)(?: med föredragningen i ärendet)?)?`,
  ),
  whole(String.raw`Vid omröstning lämnas (\d+) JA-röster och (\d+) NEJ-röster`),
  whole(
    String.raw`Efter avslutad omröstning konstaterar ordförande att (\d+) ledamöter röstat JA och (\d+) ledamöter röstat NEJ`,
  ),
];

/** Abstentions and absences, directly after the figures. */
export const ABSTAINED = whole(String.raw`(\d+) ledamöter avstår från att delta i omröstningen`);
export const ABSTAINED_ABSENT = whole(
  String.raw`(Inga|\d+) ledamöter avstår och (inga|\d+) (?:ledamöter|ledamot) är frånvarande`,
);

/** What a yes and a no stand for. */
export const WORDING_BOTH: readonly RegExp[] = [
  whole(
    String.raw`Kommunfullmäktige godkänner följande omröstningsproposition: Rösta (?:JA|Ja) för att (?<yes>(?:(?! för ).)+?), (?:rösta )?(?:NEJ|Nej) för (?:att )?(?<no>(?:(?! röst).)+)`,
  ),
  whole(
    String.raw`De ledamöter som vill (?<yes>(?:(?! röstar ).)+) röstar ja, de ledamöter som vill (?<no>(?:(?! röstar ).)+) röstar nej`,
  ),
  whole(
    String.raw`Ordföranden föreslår följande omröstningsordning: Den som stöder (?<yes>(?:(?! röstar ).)+) röstar JA och den som stöder (?<no>(?:(?! röstar ).)+) röstar NEJ`,
  ),
];
export const WORDING_YES = whole(
  String.raw`(?:Ordförande \p{L}+ följande omröstningsproposition och får den godkänd[.:] )?Den röstar ja som vill (?<yes>.+?)`,
);
export const WORDING_NO = whole('Den röstar nej som vill (?<no>.+?)');

/** A wording with the number of its vote: "Omröstning 2, den som vill … röstar ja." */
export const NUMBERED_YES = whole(
  String.raw`Omröstning (?<n>\d+), den som vill (?<yes>(?:(?! röstar ).)+) röstar ja`,
);
export const NUMBERED_NO = whole(String.raw`Den som vill (?<no>(?:(?! röstar ).)+) röstar nej`);
export const NUMBERED_FIGURES = /^(?:Omröstningsresultat )?Omröstning (\d+),/u;

/** May stand between the wording and its figures. */
export const BEFORE_FIGURES: readonly RegExp[] = [
  whole('Vinner nej har (?:kommunfullmäktige|regionfullmäktige?) beslutat .+'),
  whole('Fullmäktige godkänner ordningen'),
  whole('Omröstning begärs och genomförs'),
];

// ---- Reservations

const COURT = String.raw`(?:kommun|region)fullmäktiges`;
const ALL_OF = String.raw`(?:,? som samtliga ledamöter i (?<all>${PARTIES})(?: ställer)? sig bakom)?`;
const MARK = String.raw`\(\p{Lu}{1,3}\)`;
const ALL_SERVING = 'Samtliga tjänstgörande ledamöter och ersättare för';

/**
 * A reservation; the parties are the party marks (`who`, `marks`), the party names after
 * "ledamöter" (`all`) and, in a list of group reservations, the abbreviations after "för" (`list`).
 */
export const RESERVATIONS: readonly RegExp[] = [
  whole(
    String.raw`Mot (?:${COURT} beslut(?: i ärendet)?|(?:kommun|region)fullmäktige) anmäler (?<who>${NAME}) (?:grupp)?reservation${ALL_OF}`,
  ),
  whole(
    String.raw`Mot (?:${COURT} beslut(?: i ärendet)?|(?:kommun|region)fullmäktige) har (?<who>${NAMES}) inkommit med en (?:gemensam )?(?:skriftlig )?(?:grupp)?reservation${ALL_OF}`,
  ),
  whole(
    String.raw`Mot ${COURT} beslut anmäler (?<marks>${MARK}(?:(?:, | och )${MARK})*) gruppreservation till förmån för respektive förslag`,
  ),
  whole(
    String.raw`Efter avslutad behandling av budgetärendet anmäls gruppreservation, som samtliga ledamöter i respektive parti ställer sig bakom, mot ${COURT} beslut i hela ärendet enligt följande:(?<list>(?: - av ${NAME} för \p{Lu}{1,3} till förmån för eget budgetförslag \(bilaga \d+\) - (?:muntlig|skriftlig(?: \([^)]*\))?))+)(?: Mot ${COURT} beslut har (?<who>${NAMES}) inkommit med en gruppreservation${ALL_OF})?`,
  ),
  whole(
    String.raw`Samtliga ledamöter för (?<all>${PARTIES}) reserverar sig mot beslutet (?:till förmån för (?:det egna förslaget|eget förslag till beslut)|och hänvisar till \p{Lu}\p{Ll}+s förslag till budget)`,
  ),
  whole(
    String.raw`Ledamöter från (?<all>${PARTIES}) reserverar sig (?:till förmån för ${NAME}s? yrkande|till förmån för yrkandet från ${NAME} med flera enligt bilaga|enligt bilaga)`,
  ),
  whole(String.raw`Mot beslutet reserverar sig (?<who>${NAMES})`),
  whole(String.raw`Till förmån för \p{Lu}\p{Ll}+s förslag reserverar sig (?<who>${NAMES})`),
];

/** A reservation followed by its own text, which may be any sentences. */
export const RESERVATION_WITH_TEXT = whole(
  String.raw`(?:Samtliga ledamöter för|${ALL_SERVING}) (?<all>${PARTIES}) reserverar sig (?:mot beslutet enligt följande|till förmån sitt eget yrkande och lämnar följande som underlag för sin reservation: ”.*)`,
);

/** Other statements printed under a reservation heading. */
export const NOT_A_RESERVATION: readonly RegExp[] = [
  whole(
    String.raw`(?:Den skriftliga r|R)eservationen intas som bilaga \d+,? § \d+,? till \p{Ll}+ protokoll`,
  ),
  whole(
    String.raw`Till ${COURT} beslut(?: i ärendet)? (?:anmäler|har) ${NAMES}(?: inkommit med)? ett (?:gemensamt )?särskilt yttrande(?: som samtliga ledamöter inom ${PARTIES} ställer sig bakom)?`,
  ),
  whole(
    String.raw`Det särskilda yttrandet intas som bilaga \d+,? § \d+(?:,? till \p{Ll}+ protokoll)?`,
  ),
  whole(String.raw`${NAME} anmäler (?:ett )?särskilt yttrande`),
  whole(String.raw`Ledamöter från ${PARTIES} lämnar protokollsanteckning enligt bilaga`),
];

// ---- Uppsala: a decision is "Kommunfullmäktige beslutar" and "att …" points

/** What may not follow a referral's motivation: it could hide a second decision. */
const NOTHING_MORE = String.raw`(?:(?! (?:inte|samtidigt|samt|och|${ALSO_DECIDES}) ).)+`;

/**
 * A no to "motion om … från X". It says nothing unless `object` is the whole subject of the item's
 * title: other words may name a part of the motion, or another motion.
 */
export const REJECTED_MOTION_OF = whole(
  String.raw`att avslå motion om (?<object>.+?) från (?<mover>${NAME})`,
);

export const ATT_OUTCOMES: readonly [LocalOutcome, RegExp][] = [
  ['rejected', whole('att avslå motionen')],
  // Two points that say different things of one motion: the outcome is `other`.
  [
    'other',
    whole(
      'att besvara de (?:två|tre|fyra) första att-satserna i förslaget med föredragningen i ärendet',
    ),
  ],
  ['other', whole('att bifalla den sista att-satsen genom att (?:(?! (?:samt att|avslå)).)+')],
  ['approved', whole('att bifalla motionen')],
  ['answered', whole('att besvara motionen med föredragning(?:en)? i ärendet')],
  ['referred', whole(String.raw`att återremittera ärendet med motiveringen:? ${NOTHING_MORE}`)],
  ['referred', whole('att inlämnade? motion(?:er)? överlämnas till kommunstyrelsen för beredning')],
  ['approved', whole(String.raw`att för år \d{4} betala ut partistöd till (?:[^:;]+)`)],
];

export const ATT_APPROVALS: readonly RegExp[] = [
  whole(String.raw`att (?:anta|godkänna|fastställa|revidera|arvodera) (?<object>${THING})`),
  whole(String.raw`att inträdesordningen ersätter (?<object>${THING})`),
  whole(
    String.raw`att inträdesordningen (?<object>gäller från och med ${DATE} till och med ${DATE})(?: eller till dess att Uppsala kommunfullmäktige fattar beslut om en ny inträdesordning)?`,
  ),
  whole(String.raw`att kommunfullmäktige år \d{4} sammanträder följande datum: (?<object>.+?)`),
  whole(String.raw`att lägga (?<object>sammanträdesplaneringen ${THING}) till handlingarna`),
];

export const ATT_FOR_THE_PROPOSAL: readonly RegExp[] = [
  whole(
    'Ordföranden finner att kommunfullmäktige bifaller (?:kommunstyrelsens|föreliggande) förslag(?: att besvara motionen)?',
  ),
  whole('Ordföranden finner att kommunfullmäktige beslutar att bifalla kommunstyrelsens förslag'),
];

export const ATT_HANDLING: readonly RegExp[] = [
  whole(
    String.raw`Ordföranden finner att det finns två förslag till beslut och ställer bifall till kommunstyrelsens förslag mot ${NAME} yrkande`,
  ),
];

const AGAINST = String.raw`Närvarande ledamöter (?<marks>${MARK}(?:(?:, | och )${MARK})*) reserverar sig mot beslutet(?: om Mål och budget)?`;
const IN_FAVOUR = String.raw` till förmån för (?:eget yrkande|bifall till motionen|att bifalla motionen|att lägga till (?:(?! med följande ).)+)`;

/** A reservation without a text of its own, and one that the party's grounds follow. */
export const MEMBERS_RESERVE = whole(`${AGAINST}${IN_FAVOUR}`);
export const MEMBERS_RESERVE_WITH_TEXT = whole(
  `${AGAINST}(?:${IN_FAVOUR})? med följande motivering:.*`,
);

// ---- Örebro: "Kommunfullmäktige beslutar:" and dashed points; the chair by name

const ORDINAL = '(?:första|andra|tredje|fjärde|femte|sjätte)';

/**
 * Words that may stand for a second decision, passives and infinitives included: a sentence with one
 * in its free text is not read.
 */
const SECOND = String.raw`\p{L}*(?:avsl(?:å|ag|og)|bifall|biföll|återremi|bordl[aä])\p{L}*|(?<!\p{L})(?:inte|men|dock|medan|däremot|samtidigt|motion\p{L}*)(?!\p{L})`;
/** For free text that names what is asked for: also words that point at another part of the matter. */
const ANOTHER_PART = String.raw`${SECOND}|(?<!\p{L})(?:i övrigt|övriga|anses|besvar\p{L}*|remitte\p{L}*|yrkande\p{L}*|förslag\p{L}*|ärende\p{L}*|(?:och|samt),? att|(?:${ALSO_DECIDES}))(?!\p{L})`;
/** Any free text of `words` that has none of them. */
const without = (words: string) => String.raw`(?:(?!${words}).)+`;

export const OREBRO_OUTCOMES: readonly [LocalOutcome, RegExp][] = [
  ['tabled', whole('(?:Bordlägga ärendet|Ärendet bordläggs)')],
  ['referred', whole('Motionerna remitteras till Kommunstyrelsen')],
  [
    'referred',
    whole(
      // "och" alone may join a second point; "samt" also joins two things to look into.
      String.raw`Motionen återremitteras för att utreda ${without(String.raw`${ANOTHER_PART}|(?<!\p{L})och(?!\p{L})`)}`,
    ),
  ],
  // A question taken off the agenda after it was asked and answered in the debate.
  ['other', whole('Frångå ärendet,? som därmed är färdigbehandlat')],
];

/** One point of a decision on a motion, numbered in words. Only for a motion answer. */
export const OREBRO_MOTION_POINTS: readonly [LocalOutcome, RegExp][] = [
  ['rejected', whole(`Motionens ${ORDINAL} förslag avslås`)],
  [
    'answered',
    whole(`Motionens ${ORDINAL} förslag (?:anses besvarat|är besvarad|är tillgodosett)`),
  ],
  ['approved', whole(`Motionens ${ORDINAL} förslag bifalls`)],
  ['answered', whole('Motionen är tillgodosedd')],
  ['answered', whole(String.raw`Yrkandet om att ${without(ANOTHER_PART)} anses besvarat`)],
  ['rejected', whole(String.raw`Yrkandet om att ${without(ANOTHER_PART)} avslås`)],
];

export const OREBRO_APPROVALS: readonly RegExp[] = [
  whole(String.raw`Anta (?<object>${THING})`),
  whole(String.raw`Till Länsstyrelsen inlämna (?<object>ansökan om ${THING})`),
  whole(String.raw`(?<object>${THING}) fastställs till \d+,\d+ per skattekrona`),
  whole(String.raw`(?<object>${THING}) beviljas ansvarsfrihet för verksamhet år \d{4}`),
  whole(String.raw`(?<object>${THING}) får i uppdrag att ${without(SECOND)}`),
  whole(
    String.raw`Det godkänns att (?<object>${THING}) avvecklas genom likvidation eller försäljning`,
  ),
  whole(
    String.raw`(?<object>${THING}) beslutas i enlighet med förslaget(?: vilket innebär att ${without(SECOND)})?`,
  ),
  whole(String.raw`Kommunalt partistöd för år \d{4} utbetalas till (?<object>.+?)`),
  whole(
    String.raw`Redovisning av kommunalt partistöd för år \d{4} ska ske i enlighet med (?<object>.+?)`,
  ),
  whole(String.raw`(?<object>Redovisning av ${THING}) läggs till handlingarna`),
  whole(
    String.raw`(?<object>Ordinarie sammanträden med Kommunfullmäktige) ska under år \d{4} hållas klockan .+`,
  ),
];

const CHAIR = `(?:Ordföranden?|Ålderspresident(?:en)?)(?: ${NAME})?`;

export const OREBRO_FOR_THE_PROPOSAL: readonly RegExp[] = [
  whole(
    String.raw`Först ställer ordföranden (?:(?! finner ).)+ och finner att Kommunfullmäktige beslutar enligt Kommunstyrelsens förslag`,
  ),
  whole(
    `${CHAIR} (?:ställer(?: därefter)? (?:förslagen|dessa) mot varandra och )?finner att Kommunfullmäktige beslutar enligt Kommunstyrelsens förslag`,
  ),
  whole(
    `${CHAIR} finner att det (?:endast )?finns ett förslag till beslut, det vill säga(?: bifall till)? Kommunstyrelsens förslag(?: från ${NAME}(?: med flera| m\\.fl\\.)?)?,? och att Kommunfullmäktige beslutar enligt detta`,
  ),
];

export const OREBRO_HANDLING: readonly RegExp[] = [
  // The list of what was proposed; no finding may be joined to it.
  whole(
    `${CHAIR} finner att det finns (?:två|tre|fyra|fem|sex|sju) förslag till beslut, det vill säga (?:(?! (?:finner|beslutar) ).)+`,
  ),
  whole(
    String.raw`Ordföranden? föreslår en propositionsordning där (?:de (?:två|tre) )?förslagen ställs mot varandra`,
  ),
  whole(
    '(?:Propositionsordningen godkänns av Kommunfullmäktige|Kommunfullmäktige godkänner propositionsordningen)',
  ),
  whole(
    String.raw`Ordföranden? föreslår en propositionsordning där först (?:(?! (?:finner|beslutar) ).)+`,
  ),
  // A side question, not the matter: a special statement, or an addition that fell.
  whole(
    String.raw`(?:Slutligen|Därefter) ställer ordföranden? (?:proposition på )?(?:(?! finner ).)+ särskilt yttrande (?:(?! finner ).)+ och finner att Kommunfullmäktige (?:godkänner detta|beslutar enligt detta)`,
  ),
  whole(
    String.raw`(?:Slutligen|Därefter) ställer ordföranden? (?:proposition på )?(?:(?! finner ).)+ och finner att Kommunfullmäktige avslår tilläggsyrkandet`,
  ),
];

/** A member with a party mark, "(ÖrP)" included. */
const MEMBER = String.raw`\p{Lu}[\p{L}'’\-]*(?: (?:(?:af|von|van|de) )*\p{Lu}[\p{L}'’\-]*){1,4}(?: \((?:\p{Lu}{1,3}|Ör[Pp]|[-–])\))?`;

/** What the reservation is in favour of says no more about who reserved. */
export const OREBRO_RESERVATIONS: readonly RegExp[] = [
  whole(
    String.raw`(?<who>${MEMBER}(?:(?:, | och )${MEMBER})*) reserverar sig(?: skriftligt)? mot (?:beslutet(?: avseende motionens ${ORDINAL}(?: och ${ORDINAL})? att-sats)?|kommunfullmäktiges beslut om att avslå ${MEMBER}s? yrkande om (?:(?!reserver).)+)(?: till förmån för (?:(?!reserver|avstå|deltar|instäm|anslut|biträd|likaså|(?<!\p{L})(?:inte|även|också)(?!\p{L})).)+)?`,
  ),
];

const MEMBER_LIST = `${MEMBER}(?:(?:, | och )${MEMBER})*`;

/** Sentences of a decision that say nothing about its outcome. */
export const OREBRO_NEUTRAL: readonly RegExp[] = [
  whole(String.raw`Programmet gäller från den ${DATE}`),
  whole('Ordningen gäller för respektive organs mandatperiod'),
  whole(
    String.raw`${MEMBER_LIST} (?:deltar inte i (?:beslutet|beslutspunkt \d+)(?: i sin helhet)?|avstår från att delta i beslutet)`,
  ),
  whole(String.raw`${MEMBER} får lämna ett särskilt yttrande till protokollet`),
  whole(String.raw`Utredningen ska särskilt beakta ${without(SECOND)}`),
  whole(String.raw`Tid för eventuella extra sammanträden reserveras till .+`),
];

/** The chair's account of a withdrawn motion, under "Kommunfullmäktiges behandling". */
export const OREBRO_WITHDRAWN: readonly RegExp[] = [
  whole('Motionen har dragits tillbaka'),
  whole(String.raw`${CHAIR} meddelar att (?:${PARTY})s har dragit tillbaka motionen`),
];

/** Shapes of one place's minutes: they are tried only where its profile names them. */
export interface PlaceShapes {
  outcomes: readonly [LocalOutcome, RegExp][];
  motionPoints: readonly [LocalOutcome, RegExp][];
  approvals: readonly RegExp[];
  /** Approvals read like `APPROVALS`: also where one is the only known sentence of a decision. */
  soleApprovals?: readonly RegExp[];
  forTheProposal: readonly RegExp[];
  handling: readonly RegExp[];
  reservations: readonly RegExp[];
  /** Reservations followed by their own text, which may be any sentences. */
  reservationsWithText?: readonly RegExp[];
  neutral: readonly RegExp[];
  withdrawn: readonly RegExp[];
  /**
   * A yes that says so by itself, without a finding for the board's proposal. Never read for a
   * motion or a proposal from the public.
   */
  standalone?: readonly RegExp[];
  /** The sentence that leads into the board's proposal, which the decision does not repeat. */
  proposalLead?: RegExp;
  /** Titles of this place that name another kind than an ordinary decision. */
  titleKinds?: readonly [LocalItemKind, RegExp][];
  /** Figures of a vote in this place's own words: yes, no and abstentions. */
  figures?: readonly RegExp[];
  /**
   * Figures given as two sentences in a row, one for yes and one for no, each saying what it stands
   * for: groups `n` and `yes`, then `n` and `no`.
   */
  figurePair?: readonly [RegExp, RegExp];
  /** The abstentions after a figure pair, in a sentence of their own: group `n`, "En" for one. */
  pairAbstained?: RegExp;
  /** What a yes and what a no stand for, each a sentence of its own, right before the figures. */
  wordingYes?: readonly RegExp[];
  wordingNo?: readonly RegExp[];
  /**
   * A wording that does not name the proposal. The nearest sentence before the figures that matches
   * `put` names it where it also matches `heading` (a heading runs into the sentence under it); the
   * vote is completed with that `subject`, and has no wording otherwise.
   */
  unnamedProposal?: { yes: string; no: string; put: RegExp; heading: RegExp };
  /** What a yes and a no stand for, both in one sentence: groups `yes` and `no`. */
  wordingBoth?: readonly RegExp[];
  /** Says something about a vote that is neither figures nor wording. */
  besideVote?: readonly RegExp[];
  /** Where a sentence ends although `sentences` does not split there. */
  resplit?: RegExp;
  /**
   * What follows the figures in sentences of their own, in any number: the abstentions and the
   * absent (group `n`), and the number of the appendix with this vote's list (group `list`).
   */
  figureTail?: { abstained: RegExp; absent: RegExp; list: RegExp };
}

export const NO_PLACE_SHAPES: PlaceShapes = {
  outcomes: [],
  motionPoints: [],
  approvals: [],
  forTheProposal: [],
  handling: [],
  reservations: [],
  neutral: [],
  withdrawn: [],
};

export const OREBRO_SHAPES: PlaceShapes = {
  outcomes: OREBRO_OUTCOMES,
  motionPoints: OREBRO_MOTION_POINTS,
  approvals: OREBRO_APPROVALS,
  forTheProposal: OREBRO_FOR_THE_PROPOSAL,
  handling: OREBRO_HANDLING,
  reservations: OREBRO_RESERVATIONS,
  neutral: OREBRO_NEUTRAL,
  withdrawn: OREBRO_WITHDRAWN,
};

// ---- Region Stockholm: "Regionfullmäktige beslutar följande." and numbered points

const RS_CASE = String.raw`(?: \((?:RS|LS) \d{4}[-–]\d{4}\))?`;
/** Words that limit a yes, or a verb that decides something else beside it. */
const RS_LIMITS = String.raw`utom|förutom|delvis|utgår|upphävs|avskaffas|avskrivs|avvecklas|entledigas|upphör|bordläggs|avslutas`;
/** Free text of a yes: no word of a second decision, and no "att" clause. */
const RS_TEXT = without(String.raw`${SECOND}|(?<!\p{L})(?:att|${RS_LIMITS})(?!\p{L})`);
/** What is asked of someone who is given an assignment: an "att" clause is its own. */
const RS_TASK = without(String.raw`${SECOND}|(?<!\p{L})(?:${RS_LIMITS})(?!\p{L})`);

export const STOCKHOLM_STANDALONE: readonly RegExp[] = [
  whole(String.raw`${RS_TEXT} fastställs till \d+,\d+ öre per skattekrona`),
  whole(String.raw`${RS_TEXT},? (?:godkänns|antas|fastställs)(?:,? bilaga \d+)?`),
  whole(String.raw`${RS_TEXT} fastställs i enlighet med bilaga till ${RS_TEXT}`),
  whole(
    String.raw`${RS_TEXT} godkänns i enlighet med bilaga \d+ och de eventuella smärre justeringar som Bolagsverket kan komma att påkalla`,
  ),
  whole(
    String.raw`${RS_TEXT}, bilaga \d+, fastställs att gälla från och med den ${DATE} och nu gällande ${RS_TEXT} upphör därmed att gälla`,
  ),
  whole(
    String.raw`${RS_TEXT} antas gälla från och med den ${DATE} och ersätter därmed ${RS_TEXT}${RS_CASE}${RS_CASE}`,
  ),
  whole(String.raw`${RS_TEXT}, fastställs och skickas till ${RS_TEXT} senast den ${DATE}`),
  whole(
    String.raw`Styrelsen(?:s ledamöter)? (?:för|i) ${RS_TEXT} beviljas ansvarsfrihet(?: för (?:verksamhetsåret|år))? \d{4}${RS_CASE}`,
  ),
  whole(String.raw`${RS_TEXT} tillförs ett utökat eget kapital om ${RS_TEXT}`),
  whole(
    String.raw`Beslut i Budget \d{4} om ${RS_TEXT} genomförs i form av ${RS_TEXT} för månadsavlönade medarbetare`,
  ),
  whole(
    String.raw`(?:Regionstyrelsen|Stämmoombud) uppdras att (?:stödja|införa|vidta|ta fram|på bolagsstämma) ${RS_TASK}`,
  ),
  whole(String.raw`\p{Lu}[\p{Ll}]+ AB ges i uppdrag att(?:,)? ${RS_TASK}`),
  whole(String.raw`Trygghetskommissionen avskaffas`),
  whole(
    String.raw`Trafiknämnden medges rätt att(?:, under förutsättning av ${RS_TEXT},)? fortsätta genomförandefasen avseende ${RS_TEXT}`,
  ),
  whole(
    String.raw`Föredragningsskyldigheten som idag åvilar ${RS_TEXT} delas upp i två delar under perioden från och med den ${DATE} till och med den ${DATE}`,
  ),
];

const RS_NEUTRAL: readonly RegExp[] = [
  whole('Paragrafen justeras omedelbart'),
  whole('Regionstyrelsen är pensionsmyndighet inom Region Stockholm'),
  whole(String.raw`Kvarstår hos ${NAME} gör ${RS_TEXT}`),
  whole(
    String.raw`Föredragandeansvaret för ${RS_TEXT} tillfaller vikarierande regionrådet ${NAME}`,
  ),
  // Notes with the case number after it.
  whole(String.raw`${RS_TEXT} läggs till handlingarna \((?:RS|LS) \d{4}-\d{4}\)`),
  // The motions that are still being prepared.
  whole(
    'De motioner som inte avskrivs och som vid utgången av \\d{4} haft en beredningstid på mer än ett år och ännu inte beretts slutligt ska fortsätta beredas och redovisas i regionfullmäktige senast december \\d{4}',
  ),
];

const RS_CASES = String.raw`(?:RS|LS) \d{4}-\d{4}`;
const RS_OUTCOMES: readonly [LocalOutcome, RegExp][] = [
  // The report on the motions still open; "inte" names which they are.
  [
    'other',
    whole(
      'Redovisning över beredningen av motioner som väckts i regionfullmäktige och som inte slutligt handlagts av regionfullmäktige läggs till handlingarna',
    ),
  ],
  // Several motions written off at once, by their case numbers.
  [
    'lapsed',
    whole(
      String.raw`Motionerna, ${RS_CASES}(?:(?:, | och )${RS_CASES})* avskrivs från vidare handläggning`,
    ),
  ],
];

const RS_FOUND = String.raw`(?:finner|konstaterar|fann|konstaterade) att (?:regionfullmäktige|fullmäktige)`;
const RS_CHAIR = '(?:Ordföranden?|Interimsordföranden)';

export const STOCKHOLM_FOR_THE_PROPOSAL: readonly RegExp[] = [
  whole(
    String.raw`Ordföranden frågar på (?:regionstyrelsens )?förslag till beslut och konstaterar att regionfullmäktige (?:beslutar|beslutade) att bifalla detta`,
  ),
  whole(
    String.raw`Ordföranden frågade på beslut enligt utsänt förslag och konstaterade att regionfullmäktige beslutade att bifalla detta`,
  ),
  whole(
    String.raw`Ordföranden ställer (?:inledningsvis )?de (?:två|tre|fyra) förslagen till beslut mot varandra och finner att regionfullmäktige beslutar i enlighet med regionstyrelsens förslag till beslut`,
  ),
  whole(
    String.raw`${RS_CHAIR} konstaterade att det fanns ett förslag ${without(String.raw`${RS_FOUND}|(?<!\p{L})(?:avsl|bifall)`)}, ställde därefter proposition på förslaget och fann att regionfullmäktige biföll det`,
  ),
];

export const STOCKHOLM_HANDLING: readonly RegExp[] = [
  whole(
    'Ordföranden frågar därefter om beslutet kan justeras omedelbart och konstaterar att regionfullmäktige beslutar om omedelbar justering',
  ),
  whole(
    'Interimsordföranden frågade om paragrafen kan justeras omedelbart och fann att regionfullmäktige biföll det',
  ),
  whole(
    'Ordföranden frågade om paragrafen kan justeras omedelbart och fann att regionfullmäktige biföll det',
  ),
  // A side motion that fell.
  whole(
    String.raw`Ordföranden ställer sedan avslag mot bifall på \p{Lu}\p{Ll}+s förslag till tilläggsbeslut och konstaterar att fullmäktige avslår detta`,
  ),
];

export const STOCKHOLM_RESERVATIONS: readonly RegExp[] = [
  whole(
    String.raw`(?<all>${PARTY})s ledamöter reserverar sig till förmån för eget förslag till (?:tilläggs)?beslut(?: avseende säryrkanden samt beslut om budget i övrigt)?`,
  ),
];

// Present tense in the term's minutes, past tense in the earlier ones.
const STOCKHOLM_FIGURES: readonly RegExp[] = [
  whole(
    String.raw`Efter omröstning(?:en)? konstatera(?:r|de) (?:(?:förste |andre )?vice )?ordföranden att sammanräkningstablån visa(?:r|de) (\d+) ja-röster och (\d+) nej-röster, samt (?:att )?(\d+) (?:som )?avst(?:år|od)`,
  ),
];
const STOCKHOLM_WORDING_YES: readonly RegExp[] = [
  whole(String.raw`Den som önska(?:r|de) (?<yes>(?:(?! röst(?:ar|ade) ).)+) röst(?:ar|ade) ja`),
];
const STOCKHOLM_WORDING_NO: readonly RegExp[] = [
  whole(String.raw`Den som önska(?:r|de) (?<no>(?:(?! röst(?:ar|ade) ).)+) röst(?:ar|ade) nej`),
];

const STOCKHOLM_BESIDE_VOTE: readonly RegExp[] = [
  whole(String.raw`Hur ledamöterna röst(?:ar|ade) framgår av (?:voterings|under)bilaga(?: \w+)?`),
];

export const STOCKHOLM_SHAPES: PlaceShapes = {
  ...NO_PLACE_SHAPES,
  outcomes: RS_OUTCOMES,
  forTheProposal: STOCKHOLM_FOR_THE_PROPOSAL,
  handling: STOCKHOLM_HANDLING,
  reservations: STOCKHOLM_RESERVATIONS,
  neutral: RS_NEUTRAL,
  standalone: STOCKHOLM_STANDALONE,
  figures: STOCKHOLM_FIGURES,
  wordingYes: STOCKHOLM_WORDING_YES,
  wordingNo: STOCKHOLM_WORDING_NO,
  besideVote: STOCKHOLM_BESIDE_VOTE,
};

// ---- Region Jönköpings län: "Beslut / Regionfullmäktige / • Godkänner …"

const RJL_PARTY = `(?:${PARTY}|Vårddemokraterna)`;
const RJL_PARTIES = `${RJL_PARTY}(?:(?:, | och )${RJL_PARTY})*`;
/** Free text of a yes or of a finding: no word of a second decision or finding. */
const RJL_TEXT = without(
  String.raw`${SECOND}|(?<!\p{L})(?:att|utom|förutom|delvis|utgår|finner)(?!\p{L})`,
);
const ATT_SATS = String.raw`${ORDINAL}(?:(?:, | och )${ORDINAL})* att-sats(?:er)?`;
const RJL_CHAIR_ASKS = 'På ordförandens fråga';

const RJL_STANDALONE: readonly RegExp[] = [
  whole(String.raw`(?:Godkänner|Fastställer|Antar) ${RJL_TEXT}`),
];

const RJL_NEUTRAL: readonly RegExp[] = [
  whole(`Paragrafen förklaras omedelbart justerat`),
  whole(`Paragrafen förklaras omedelbart justerad`),
  whole(`Det nya reglementet gäller från(?: och med)? ${DATE}`),
  whole(`Informationen anmäls och läggs till handlingarna`),
];

const RJL_OUTCOMES: readonly [LocalOutcome, RegExp][] = [
  // "motioner" in the title would keep the approval from being read as one.
  ['approved', whole(`Godkänner redovisning över icke slutbehandlade motioner`)],
  [
    'other',
    whole(
      `Noterar redovisade anmälningsärenden och granskningar som anmäls och läggs till handlingarna`,
    ),
  ],
  [
    'other',
    whole(
      `Noterar att inga frågor eller interpellationer finns att behandla vid dagens sammanträde`,
    ),
  ],
];

const RJL_MOTION_POINTS: readonly [LocalOutcome, RegExp][] = [
  ['rejected', whole(`Avslår (?:motionen|motionens ${ATT_SATS})`)],
  ['approved', whole(`Bifaller (?:motionen|motionens ${ATT_SATS})`)],
  ['answered', whole(`Anser (?:motionen|motionens ${ATT_SATS}) (?:vara )?besvarade?`)],
];

const RJL_FINDS = 'Ordföranden finner att';

export const RJL_FOR_THE_PROPOSAL: readonly RegExp[] = [
  whole(
    String.raw`${RJL_CHAIR_ASKS} (?:godkänner|fastställer|bifaller) regionfullmäktige ${without(String.raw`${SECOND}|(?<!\p{L})(?:finner|utom|förutom|delvis)(?!\p{L})`)}`,
  ),
  whole(String.raw`${RJL_CHAIR_ASKS} beslutar regionfullmäktige godkänna ${RJL_TEXT}`),
  whole(
    String.raw`${RJL_FINDS} regionfullmäktige antar nytt reglemente för \p{Ll}+,? att gälla från ${DATE}`,
  ),
  whole(
    'Ordföranden redogör för redovisning över icke slutbehandlade motioner och finner att regionfullmäktige godkänner redovisningen',
  ),
  whole(
    'Ordföranden ställer förslagen mot varandra, avslag mot bifall till motionen, och finner att regionfullmäktige beslutar i enlighet med regionstyrelsens förslag att motionen avslås',
  ),
  whole(`${RJL_FINDS} motionens ${ATT_SATS} är besvarade`),
  whole(
    String.raw`Därefter ställer ordföranden motionens ${ATT_SATS} under proposition, avslag mot bifall, och finner att motionens ${ATT_SATS} avslås`,
  ),
  whole(
    String.raw`Ordföranden ställer samtliga budgetförslag mot varandra, och finner att regionfullmäktige bifaller ${RJL_TEXT}`,
  ),
];

export const RJL_HANDLING: readonly RegExp[] = [
  whole('Ordföranden sammanfattar och redovisar de budgetförslag som lagts under debatten'),
];

export const RJL_RESERVATIONS: readonly RegExp[] = [
  whole(
    String.raw`(?:Samtliga (?:tjänstgörande ledamöter(?: och ersättare)?|ledamöter och tjänstgörande ersättare) för )?(?<all>${RJL_PARTIES}) reserverar sig (?:mot beslutet )?till förmån för (?:eget yrkande|motionen|egna budgetförslag)`,
  ),
];

/** "En ledamot", "Tre ledamöter", "1 ledamot". */
const RJL_MEMBERS = String.raw`(?:\d+|En|Två|Tre|Fyra|Fem|Sex|Sju|Åtta|Nio|Tio) ledam(?:ot|öter)`;
const RJL_ABSTAINED = String.raw`(?<abstained>\d+|En) ledam(?:ot|öter) avstår från att rösta`;

export const JONKOPING_SHAPES: PlaceShapes = {
  ...NO_PLACE_SHAPES,
  outcomes: RJL_OUTCOMES,
  motionPoints: RJL_MOTION_POINTS,
  forTheProposal: RJL_FOR_THE_PROPOSAL,
  handling: RJL_HANDLING,
  reservations: RJL_RESERVATIONS,
  neutral: RJL_NEUTRAL,
  standalone: RJL_STANDALONE,
  figurePair: [
    /^JA - för (?<yes>(?:(?! röstar ).)+) röstar (?<n>\d+) ledamöter\.?$/u,
    // "1 ledamot …" after it is not split off as a sentence of its own.
    new RegExp(
      String.raw`^NEJ - för (?<no>(?:(?! röstar ).)+) röstar (?<n>\d+) ledamöter(?:\. ${RJL_ABSTAINED})?(?:\. 1 ledamot är frånvarande)?\.?$`,
      'u',
    ),
  ],
  pairAbstained: whole(RJL_ABSTAINED),
  // The absent are counted in no list, so their number is not stored.
  besideVote: [whole(`${RJL_MEMBERS} (?:avstår från att rösta|är frånvarande)`)],
};

// ---- Region Kalmar län: "Beslut / Regionfullmäktige godkänner …"

const RK_PARTY = String.raw`(?:${PARTY})`;
const RK_PARTIES = `${RK_PARTY}(?:(?:, | och | samt )${RK_PARTY})*`;
/** Free text with no word that would make it a second decision. */
const RK_TEXT = String.raw`(?:(?! (?:men|samt uppdrar|och uppdrar|samtidigt) ).)+`;
// "jam" for "ja," is a typing error in the minutes of 2026-11-25.
const RK_FIGURES_END = String.raw`(?<!\p{L})med resultatet (\d+) ja(?: och |, |m )(\d+) nej(?: och (\d+) som avstår)?`;

const RK_OUTCOMES: readonly [LocalOutcome, RegExp][] = [
  ['rejected', whole(`Regionfullmäktige avslår medborgarförslaget om ${RK_TEXT}`)],
  [
    'referred',
    whole(
      `Regionfullmäktige överlämnar medborgarförslaget om ${RK_TEXT} till regionstyrelsen för beslut`,
    ),
  ],
  [
    'referred',
    whole(
      String.raw`Regionfullmäktige återremitterar ärendet genom minoritetsåterremiss med motiveringen att [^.]+`,
    ),
  ],
  ['other', whole('Regionfullmäktige noterar informationen(?: till protokollet)?')],
  // "motioner" and "medborgarförslag" would keep the approval of an account from being read as one.
  [
    'approved',
    whole(
      'Regionfullmäktige godkänner redovisningen (?:gällande ej färdigbehandlade motioner och medborgarförslag|av medborgarförslag som överlämnats till nämnd för beslut)',
    ),
  ],
];

const RK_NEUTRAL: readonly RegExp[] = [
  whole('Beslutet är enhälligt'),
  whole(
    String.raw`Uppdrag(?:et|en) gäller (?:för perioden |för |från och med )(?:den )?(?:\d{1,2} \p{Ll}+(?: \d{4})?|bolagsstämman \d{4}) till och med (?:(?:den )?\d{1,2} \p{Ll}+ \d{4}|(?:års|bolags)stämman \d{4}|bolagsstämman \d{4})`,
  ),
  whole('Ekonomiska konsekvenser hanteras inom budgetram'),
  whole('De ekonomiska konsekvenserna hanteras inom ordinarie budget- och planeringsprocess'),
];

const RK_APPROVALS: readonly RegExp[] = [
  whole(String.raw`Regionfullmäktige nominerar (?<object>${RK_TEXT})`),
  // After the quoted wording of the addition is taken off.
  whole(
    String.raw`Regionfullmäktige antar följande tillägg i (?<object>[^:]+): Tillägg under stycket [^:]+: Ekonomiska konsekvenser hanteras inom budgetram`,
  ),
  whole(
    String.raw`Regionfullmäktige beslutar att följande ekonomiskt partistöd, utbildningsstöd samt stöd till ungdomspolitisk verksamhet betalas ut till (?<object>[^:]+):(?: [\p{L} ]+ – [\d ]+ kronor)+ [^.:]+ tilldelas [\d ]+ kronor i utbildningsstöd för perioden [^.:]+`,
  ),
  whole(String.raw`Regionfullmäktige förlänger uppdragstiden för (?<object>${RK_TEXT})`),
  whole(
    String.raw`Regionfullmäktige ger regiondirektören i uppdrag att fortsätta processen med (?<object>${RK_TEXT})`,
  ),
];

const RK_CHAIR = '(?:Ordföranden?|Ålderspresidenten|Han|Hon)';
const RK_PUT = String.raw`enligt (?:det redovisade förslaget|redovisat förslag|de redovisade förslagen|regionstyrelsens förslag|valberedningens förslag|arbetsutskottets förslag)`;

const RK_FOR_THE_PROPOSAL: readonly RegExp[] = [
  whole(
    String.raw`Efter avslutad överläggning beslutar regionfullmäktige enligt (?:regionstyrelsens|valberedningens) förslag`,
  ),
  whole(
    String.raw`(?:Efter avslutad överläggning )?(?:frågar ${RK_CHAIR}|${RK_CHAIR} frågar)(?: i tur och ordning)? om regionfullmäktige beslutar ${RK_PUT},? och(?: ${RK_CHAIR.toLowerCase()})? finner att så är fallet`,
  ),
  whole(`${RK_CHAIR} finner att så är fallet`),
];

const RK_HANDLING: readonly RegExp[] = [
  whole(
    String.raw`${RK_CHAIR} frågar(?: i tur och ordning)? om regionfullmäktige beslutar ${RK_PUT}`,
  ),
];

const RK_RESERVATIONS: readonly RegExp[] = [
  whole(
    String.raw`(?:Samtliga ledamöter (?:från|för) )?(?<all>${RK_PARTIES}) reserverar sig mot beslutet till förmån för (?:respektive egna förslag|sina respektive egna förslag|sitt eget förslag|eget förslag|egna förslag)`,
  ),
];

/** A lead-in that ends in a colon may stand before the wording, in the same sentence. */
const RK_LEAD = String.raw`(?:(?:(?!röstar|Ledamot som).)*: )?`;

export const KALMAR_SHAPES: PlaceShapes = {
  ...NO_PLACE_SHAPES,
  outcomes: RK_OUTCOMES,
  neutral: RK_NEUTRAL,
  approvals: RK_APPROVALS,
  standalone: [],
  titleKinds: [
    ['election', /^(?:nominering av|förlängning av uppdrag)(?!\p{L})/iu],
    ['procedural', /^information från(?!\p{L})/iu],
  ],
  forTheProposal: RK_FOR_THE_PROPOSAL,
  handling: RK_HANDLING,
  reservations: RK_RESERVATIONS,
  figures: [
    whole(
      String.raw`Omröstningen får resultatet (\d+) ledamöter som röstar ja(?: respektive|,) (\d+) ledamöter som röstar nej(?: och (\d+) (?:ledamöter )?som avstår)?`,
    ),
    whole(
      String.raw`Regionfullmäktige (?:avslår|bifaller|beslutar enligt) (?:(?! med resultatet ).)+ ${RK_FIGURES_END}`,
    ),
  ],
  wordingYes: [whole(String.raw`${RK_LEAD}Ledamot som (?<yes>(?:(?! röstar ).)+) röstar ja`)],
  wordingNo: [whole(String.raw`${RK_LEAD}Ledamot som (?<no>(?:(?! röstar ).)+) röstar nej`)],
  besideVote: [
    whole(String.raw`Hur varje ledamot röstar redovisas i protokollsbilaga \d+`),
    whole('Omröstning begärs och genomförs enligt följande:?'),
  ],
};

// ---- Region Halland: numbered "Regionfullmäktige …" points under "Beslut"

/** Assembly of a region, as its numbered points name it. */
const RF = 'Regionfullmäktige';
const NOT_SECOND = String.raw`(?:(?! (?:inte|samtidigt|men|avslå|${ALSO_DECIDES}) ).)+?`;

const HALLAND_YES: readonly RegExp[] = [
  whole(
    String.raw`${RF} medger Driftnämnd(?:en)? ${NOT_SECOND} en genomsnittlig taxeförändring för ${NOT_SECOND} på [\d,]+ procent`,
  ),
  whole(String.raw`${RF} beslutar att Region Halland ska ingå avtal med (?<object>${NOT_SECOND})`),
];

export const HALLAND_SHAPES: PlaceShapes = {
  ...NO_PLACE_SHAPES,
  outcomes: [
    [
      'other',
      whole(`${RF} lägger redovisningen av uppdrag och bifallna motioner till handlingarna`),
    ],
    ['other', whole(`${RF} antecknar (?:revisionsrapporterna|skrivelserna) till protokollet`)],
  ],
  approvals: HALLAND_YES,
  standalone: HALLAND_YES,
  forTheProposal: [
    whole(`Ordförande ställer proposition och finner att regionfullmäktige beslutar enligt detta`),
  ],
  handling: [
    whole(
      'Då överläggningarna avslutats finner ordförande att endast (?:regionstyrelsens|regionfullmäktiges presidiums) förslag till beslut föreligger',
    ),
  ],
  reservations: [
    // The party of the proposal, and the party of each member who is printed with one.
    whole(
      String.raw`Till förmån för (?<all>${PARTY})s förslag reserverar sig (?<marks>${NAMES_ANY})`,
    ),
  ],
  neutral: [
    whole('Paragrafen är justerad'),
    whole(
      String.raw`${RF} uppmanar driftnämnder(?:na)? (?:med|för) ${NOT_SECOND} att fortsätta arbetet (?:med|för) ${NOT_SECOND}`,
    ),
    whole(
      'Åtgärdsplanen ska vara beslutad av driftnämnden och effekter ska följas upp i samband med nämndens ordinarie uppföljning',
    ),
    whole('Beslutet gäller under förutsättning att respektive kommun i Halland godkänner avtalet'),
    whole(
      `${RF} anger att Överenskommelsen gäller under förutsättning att den godkänns av samtliga parter`,
    ),
    whole(
      String.raw`${RF} fastställer att Överenskommelsen träder i kraft den [\d\- ]+ och gäller till och med [\d\- ]+ och förlängs automatiskt med ett år i taget`,
    ),
    whole(
      String.raw`${RF} antecknar att styrdokument gällande ${NOT_SECOND} behandlas under tidig vår \d{4}`,
    ),
  ],
  titleKinds: [
    [
      'procedural',
      /^(?:Presentation|Information|Gemensam budgetdebatt|Region Hallands utdelningsceremoni)(?!\p{L})/u,
    ],
  ],
  proposalLead:
    /^Regionstyrelsen (?:att )?föreslår [Rr]egionfullmäktige (?:att )?beslutar? följande: /u,
};

// ---- Region Örebro län: "Regionfullmäktige beslutar" and "att …" points

/** An adoption that is the council's own decision; no second verb, no condition. */
const OREBRO_LAN_YES: readonly RegExp[] = [
  whole(String.raw`att (?:anta|godkänna|fastställa|revidera) (?<object>${NOT_SECOND})`),
  whole(
    'att organisationsstrukturen i enlighet med vad som framgår av bilaga till detta ärende fastställs',
  ),
  whole(String.raw`att partistöd för \d{4} ska betalas ut`),
  whole(
    String.raw`att i enlighet med revisorernas tillstyrkan bevilja styrelsen för ${NOT_SECOND} ansvarsfrihet för verksamhetsåret \d{4}`,
  ),
];

const BOARD_FINDING =
  'och finner att regionfullmäktige beslutar (?:i )?enligt(?:het med)? regionstyrelsens förslag';

export const OREBRO_LAN_SHAPES: PlaceShapes = {
  ...NO_PLACE_SHAPES,
  outcomes: [
    ['tabled', whole('att ärendet bordläggs')],
    // A report: read also where its title names the proposals from the public it reports on.
    ['approved', whole('att godkänna redovisningen')],
    [
      'referred',
      whole(
        String.raw`att motionen ska återremitteras till \p{Ll}+ med stöd av reglerna om minoritetsåterremiss \(2017:725\) 5 kap\. ?50 ?§ i kommunallagen`,
      ),
    ],
    [
      'referred',
      whole(
        String.raw`att remittera motionen till [\p{Ll}\- ]+?(?:nämnden|styrelsen) för beredning`,
      ),
    ],
    [
      'referred',
      whole(String.raw`att överlåta till \p{Ll}+(?:nämnden|styrelsen) att besluta i ärendet`),
    ],
  ],
  approvals: OREBRO_LAN_YES,
  standalone: OREBRO_LAN_YES,
  forTheProposal: [
    whole(
      String.raw`(?:Efter att ha fått den ordningen godkänd ställer ordföranden|Ordföranden ställer|Sedan ställer (?:han|hon)) (?:(?! finner ).)+ ${BOARD_FINDING}`,
    ),
  ],
  handling: [
    whole(
      'Efter att ha fått den ordningen godkänd ställer ordföranden först frågan om ärendet ska avgöras idag och finner att regionfullmäktige beslutar att ärendet ska avgöras idag',
    ),
  ],
  reservations: [
    whole(
      String.raw`(?<who>${MEMBER_LIST}) reserverar sig mot regionfullmäktiges beslut till förmån för (?:sina respektive partiers yrkanden|(?:(?! reserver).)+? yrkanden?(?: om att (?:(?! reserver).)+)?)`,
    ),
  ],
  neutral: [
    whole('Paragrafen är justerad'),
    whole('att ta anmälan till protokollet'),
    whole(
      String.raw`att förklara att de politiska partierna i regionfullmäktige inkommit med redovisningar av hur partistödet för \d{4} har använts`,
    ),
    whole('att (?:interpellationen|frågan|interpellationen och frågan) får ställas'),
  ],
  titleKinds: [
    ['procedural', /^(?:Aktuell regioninformation|Utdelning av kulturpris)(?!\p{L})/u],
    ['election', /^Skrivelser till regionfullmäktige$/u],
  ],
};

// ---- Region Östergötland: decisions written as "att …" points under its own headings

export const OSTERGOTLAND_SHAPES: PlaceShapes = {
  ...NO_PLACE_SHAPES,
  outcomes: [
    ['answered', whole('att interpellationen anses ställd och besvarad')],
    [
      'referred',
      whole(
        '[Aa]tt överlämna (?:revisionsrapporten|medborgarförslaget) till regionstyrelsen för beredande(?: av)? svar',
      ),
    ],
  ],
  soleApprovals: [
    // A decision written as points under the council's heading, "att godkänna …".
    whole(String.raw`[Aa]tt (?:godkänna|fastställa|anta|välja|utse) ${OBJECT}`),
    whole(
      String.raw`att med omedelbar justering tillstyrka regionfullmäktige besluta godkänna ${OBJECT}`,
    ),
    whole(String.raw`att i enlighet med fullmäktiges presidiums förslag fastställa ${OBJECT}`),
    // The ending is part of the object, so that "… men avslå förslaget i övrigt" is not a yes.
    whole(String.raw`att uppdra till (?<object>.+? att revidera beslutade .+)`),
    whole(
      String.raw`att ge (?<object>.+? i uppdrag att under \d{4} besluta om mindre förändringar .+)`,
    ),
    whole(
      String.raw`att (?<object>presidiet i avgående regionstyrelsen behåller sina nuvarande arvoden .+)`,
    ),
  ],
  approvals: [
    whole(String.raw`att delegera till (?<object>.+?) att besluta om .+`),
    whole(String.raw`att dessa behandlingstaxor även ska gälla (?<object>.+?)`),
    whole(String.raw`att (?<object>${THING}) ska ersättas enligt Folktandvårdens behandlingstaxor`),
    whole(String.raw`att partistödet år \d{4} är (?<object>[\d ]+ kronor per mandat)`),
    whole(
      String.raw`Att i beredningen för (?<object>${THING}) ska arvodet höjas till \d+ procent för ordföranden och \d+ procent för vice ordföranden`,
    ),
  ],
  reservations: [
    whole(
      String.raw`${ALL_SERVING} (?<all>${PARTIES}) reserverar sig till förmån(?: för)? (?:sitt eget|${NAME}) yrkande`,
    ),
  ],
  neutral: [
    whole('På ordförandes förslag beslutar [Rr]egionfullmäktige:?'),
    whole(
      String.raw`att (?:i )?(?:enlighet med Regionledningskontorets kommentarer )?beakta revisionsrapporten (?:och Regionledningskontorets kommentarer )?i det fortsatta arbetet`,
    ),
  ],
};

// ---- Region Gävleborg

const RG_PARTY = `(?:${PARTY}|Sjukvårdspartiet Gävleborg)`;
const RG_PARTIES = `${RG_PARTY}(?:(?:, | och )${RG_PARTY})*`;

/** What a yes and a no stand for, as two points; the full stops are not always printed. */
const RG_WORDING = String.raw`Regionfullmäktige godkänner följande propositionsordning: • Ja-röst för (?<yes>[^•]+?)\.? • Nej-röst för (?<no>(?:(?!•| Omröstningen ).)+?)`;
const RG_FIGURES = String.raw`Omröstningen utfaller(?: sig)? så att (?<for>\d+) ledamöter röstar ja och (?<against>\d+) ledamöter röstar nej`;

const RG_SUM = String.raw`[\d ]+(?:,\d+)? (?:kronor|kr|tkr|mnkr|miljoner kronor)`;

/** Adoptions that are read also where the decision is not the board's proposal word for word. */
const RG_YES: readonly RegExp[] = [
  whole(String.raw`Skattesatsen för år \d{4} fastställs till ${RG_SUM}`),
  whole(
    String.raw`Godkänna underskott \d{4} på maximalt ${RG_SUM} för ${NOT_SECOND}(?:, vilket täcks av överskott inom Regionstyrelsen)?`,
  ),
  whole(String.raw`Lokalinvestering på ${RG_SUM} för ${NOT_SECOND} beslutas`),
  whole(String.raw`Regionstyrelsen ges rätt att under \d{4} nyupplåna med maximalt ${RG_SUM}`),
  whole(String.raw`Regionstyrelsen ges rätt att omsätta lån, det vill säga ${NOT_SECOND}`),
];

export const GAVLEBORG_SHAPES: PlaceShapes = {
  ...NO_PLACE_SHAPES,
  // Written off at the movers' own request.
  motionPoints: [['withdrawn', whole('Motionen avskrivs på motionär(?:ens|ernas) begäran')]],
  outcomes: [
    ['tabled', whole('Ärendet bordläggs')],
    [
      'referred',
      whole(
        String.raw`Medborgarförslag(?:et)? överlämnas till (?:regionstyrelsen|\p{L}+nämnden) för beslut`,
      ),
    ],
    ['approved', whole('Redovisningen av (?:motioner|medborgarförslag) under beredning godkänns')],
    // One point rejects the board's proposal and the next extends the old plan: `other`.
    [
      'rejected',
      whole(String.raw`Regionfullmäktige avslår regionstyrelsens förslag till ${NOT_SECOND}`),
    ],
    [
      'approved',
      whole(String.raw`Regionfullmäktige beslutar att prolongera ${NOT_SECOND} som gällande plan`),
    ],
  ],
  approvals: RG_YES,
  standalone: RG_YES,
  // Where the money comes from, beside the decision to invest.
  neutral: [whole(String.raw`Investeringen finansieras inom ramen för ${NOT_SECOND}`)],
  titleKinds: [['procedural', /^Välkommen(?!\p{L})/u]],
  reservations: [
    whole(
      String.raw`(?:Ledamöter tillhörande )?(?<all>${RG_PARTIES}) reserverar sig(?: mot beslutet)? till förmån för (?:egna yrkanden|eget (?:yrkande|förslag(?: till beslut)?)|regionstyrelsens förslag till beslut)`,
    ),
  ],
  proposalLead:
    /^Regionstyrelsen föreslår regionfullmäktige (?:att )?(?:besluta|beslutar) följande:? /u,
  figures: [whole(`(?:${RG_WORDING} )?${RG_FIGURES}`)],
  wordingBoth: [whole(RG_WORDING)],
};

const GBG_ABSTAINED = String.raw`(?<n>\d+) ledam(?:ot|öter) avstår från att rösta`;
const GBG_ABSENT = String.raw`(?<n>\d+) ledam(?:ot|öter) är frånvarande`;

const GBG_MOTION = String.raw`Den av (?:(?! motionen ).)+? väckta motionen`;
const GBG_REASON = String.raw`(?: med hänvisning till .+)?`;
/** What the board, or the motion answered, gives a committee or a company to do. */
const GBG_ASSIGNMENT = String.raw`.+? (?:får (?:gemensamt |fortsatt )?i uppdrag att|bemyndigas att|har rätt att),? .+`;

export const GOTEBORG_SHAPES: PlaceShapes = {
  ...NO_PLACE_SHAPES,
  titleKinds: [
    [
      'procedural',
      /^(?:Parentation|Anförande|Förteckning över anmälningsärenden|Ordningsfråga|Anteckning om)(?!\p{L})/u,
    ],
    // "… samt justering av reglementet" is no adjustment of minutes.
    ['decision', /^Hemställan(?!\p{L})/u],
  ],
  outcomes: [
    [
      'tabled',
      whole(String.raw`Ärendet bordläggs(?: till sammanträdet den \d{1,2} \p{Ll}+ \d{4})?`),
    ],
    [
      'tabled',
      whole(String.raw`(?:Ärendena|Motionerna) under paragraferna \d+\s?[-–]\s?\d+ bordläggs`),
    ],
    ['tabled', whole(String.raw`På förslag av [^:]+: Ärendet bordläggs till sammanträdet .+`)],
    ['other', whole('Antecknas')],
    ['other', whole('Det antecknas till protokollet att .+')],
    ['other', whole('.+ (?:antecknas till protokollet|förklaras fullgjor[dt])')],
    // The minutes' own adjustment: who checks them and when.
    ['other', whole('.+ justerar (?:tillsammans med .+? )?dagens protokoll .+')],
    ['tabled', whole('Interpellationen bordläggs till sammanträdet .+')],
    // Two decisions the council words the same each time, with words `QUALIFIER` would stop. A number
    // that ends a sentence is cut off as the next point's.
    [
      'approved',
      whole(
        String.raw`Antalet (?:ledamöter|ersättare) i kommunstyrelsen ska vara (?:\d+|\p{Ll}+)|Antalet kommunalråd ska vara(?: \d+)?|Samtliga ledamöter och ersättare i kommunstyrelsen ska vara kommunalråd`,
      ),
    ],
    [
      'approved',
      whole(
        String.raw`Partistöd för år \d{4} utbetalas till de i kommunfullmäktige representerade partierna i enlighet med tabellen i yrkandet från [\p{Lu}, ]+ och \p{Lu}{1,3}`,
      ),
    ],
    [
      'other',
      whole(String.raw`Ärende(?:na|t)? under paragraf(?:erna)? \d+(?:\s?[-–]\s?\d+)? antecknas`),
    ],
    ['other', whole(String.raw`.+? antecknas(?: och förklaras fullgjor[dt])?`)],
    ['referred', whole('Ärendet återremitteras till .+')],
    ['rejected', whole('(?:(?! att ).)+? avslås')],
    ['referred', whole('(?:(?! att ).)+? hänskjuts till .+')],
    ['answered', whole('Hemställan (?:(?! att ).)+? besvaras i enlighet med .+')],
  ],
  motionPoints: [
    ['rejected', whole(`${GBG_MOTION} avslås${GBG_REASON}`)],
    ['approved', whole(`${GBG_MOTION} (?:bifalles|bifalls)${GBG_REASON}`)],
    ['answered', whole(`${GBG_MOTION} anses besvarad${GBG_REASON}`)],
    ['approved', whole(GBG_ASSIGNMENT)],
  ],
  soleApprovals: [
    whole(
      String.raw`(?<object>(?:(?! att ).)+?),? (?:godkänns|antas|fastställs|revideras|beviljas|tillstyrks|ändras)(?:,? (?:i enlighet med|enligt) .+?)?(?:,? (?:att gälla )?från och med .+|,? och (?:träder i kraft|gäller|överlämnas) .+)?`,
    ),
  ],
  standalone: [
    whole(GBG_ASSIGNMENT),
    whole(
      String.raw`(?:(?:På förslag av [^:]+|Enligt upprättat förslag): )?(?:Till .+? utses .+|.+? utses till .+)`,
    ),
    whole('De av valberedningen .+? framlagda förslagen till val(?: .+?)? bifalles'),
    whole('(?:(?! att ).)+? (?:utökas|minskas) med .+'),
    whole('(?:(?! att ).)+? tilldelas .+? i (?:utökat )?kommunbidrag .+'),
    whole('(?:(?! att ).)+? kompletteras (?:med|i enlighet med) .+'),
    whole('(?:(?! att ).)+? fastställs i sin helhet .+'),
    whole(
      String.raw`(?:(?! att ).)+? fastställs till [\d ]+ kronor(?: per månad(?: och .+? till [\d ]+ kronor per månad)?)?`,
    ),
    whole('Göteborgs Stad hemställer (?:till .+? )?om att .+'),
    whole('Göteborgs Stad ingår .+?avtal.*'),
    whole('Kommunfullmäktige riktar anmärkning mot .+'),
    whole(String.raw`(?:(?! att ).)+? (?:upphör att gälla|upphävs)(?: den \d{1,2} \p{Ll}+ \d{4})?`),
    whole('(?:(?! att ).)+? fördelas enligt .+? förslag'),
    whole('(?:(?! att ).)+? beviljas ansvarsfrihet'),
    whole('Göteborgs Stad har inget att erinra mot .+'),
  ],
  neutral: [
    /^Efter kommunfullmäktiges sammanträde .+ inkommit .*$/u,
    /^Beslutet anmäls omedelbart till .+$/u,
    // What an assignment or a plan is to cover: the outcome stands in another sentence.
    /^(?:I uppdraget|Uppdraget|Analysen|Utvärderingen|Den nya planen|Ett särskilt fokus|Fokus) ska .+$/u,
    /^Arbetet (?:kan|ska) ske i samverkan .+$/u,
    /^De ledamöter .+ undantas från kritiken.*$/u,
    /^Övriga (?:inkomna )?motioner föranleder inte någon åtgärd .*$/u,
    /^När .+ träder i kraft upphör tidigare .+$/u,
    /^Interpellationen under paragraf \d+ behandlas .+$/u,
    // The list of what has come in, under "Antecknas".
    /^(?:Motion(?:er)?|Skrivelser?) 20\d\d-\d\d-\d\d .+$/u,
    /^Föreskrifterna ska kungöras .+$/u,
    /^.+ tjänstgör som ordförande intill .+$/u,
  ],
  figures: [/^Omröstningen utfaller med (\d+) Ja mot (\d+) Nej\.$/u],
  wordingYes: [/^(?:Huvudvotering )?Godkänd voteringsproposition: [”"]Ja för (?<yes>.+)\.$/u],
  wordingNo: [/^Nej för (?<no>.+?)[.”"]*$/u],
  wordingBoth: [
    /^(?:Huvudvotering )?Godkänd voteringsproposition: [”"]Ja för (?<yes>(?:(?! Nej för ).)+?)(?: och|\.) Nej för (?<no>.+?)[.”"]*$/u,
  ],
  // A quoted "m.fl." ends no sentence, and neither does a full stop before "1 ledamot".
  resplit: /(?<=[.”"]) (?=Omröstningen utfaller |1 ledamot )/u,
  besideVote: [/^Det krävs därför att .+ röstar för en återremiss.*$/u],
  figureTail: {
    abstained: whole(GBG_ABSTAINED),
    absent: whole(GBG_ABSENT),
    list: /^Hur var och en röstar framgår av [Bb]ilaga (?<list>\d+)\.$/u,
  },
  reservations: [
    whole(
      String.raw`Ledamöterna från (?<codes>\p{Lu}{1,3}(?:(?:, | och )\p{Lu}{1,3})*) reserverar sig mot beslutet(?: till förmån för (?:det egna yrkandet|eget yrkande))?`,
    ),
  ],
};

// ---- Jönköpings kommun: "Kommunfullmäktiges beslut" and points; a vote as "Ja-röst för …"

const JKPG_PARTIES = PARTIES;
const JKPG_NAME = String.raw`(?:(?:[Kk]ommunalråd(?:et)?|[Oo]ppositionsråd(?:et)?) )?${NAME}`;
const JKPG_NAMES = `${JKPG_NAME}(?:(?:, | och )${JKPG_NAME})*`;
const JKPG_AGAINST = String.raw`reserverar sig mot beslutet(?: (?:till förmån för|att) (?:(?! reserverar | men ).)+)?`;
const JKPG_FOUND = String.raw`finner att kommunfullmäktige (?:bifallit (?:förslaget|detsamma)|beslutat enligt (?:detsamma|kommunstyrelsens förslag|presidiets förslag))`;

/** Free text of a yes: no word of a second decision, and no "att" clause. */
const JKPG_TEXT = without(
  String.raw`${SECOND}|(?<!\p{L})(?:att|utom|förutom|delvis|utgår|upphävs|avslutas)(?!\p{L})`,
);

export const JONKOPING_KOMMUN_SHAPES: PlaceShapes = {
  ...NO_PLACE_SHAPES,
  outcomes: [
    ['answered', whole('(?:Motionen|Interpellationen) (?:anses|förklaras)(?: vara)? besvarad')],
    ['approved', whole('Motionen anses(?: vara)? bifallen')],
    ['rejected', whole(String.raw`Avsiktsförklaring ${JKPG_TEXT} avslås`)],
    // The account of the motions not yet answered, which its title calls motions.
    ['approved', whole(String.raw`Motionsredovisningen godkänns enligt \d+ § i ${JKPG_TEXT}`)],
    // A repeal of an earlier decision, beside what is decided instead.
    ['other', whole(String.raw`Kommunfullmäktiges beslut \d{4}-\d\d-\d\d § \d+ upphävs`)],
    [
      'referred',
      whole(
        String.raw`(?:Jönköpingsförslaget|Ärendet) överlämnas till [\p{Ll}\- ]+?(?:nämnden|styrelsen) för beslut`,
      ),
    ],
    [
      'referred',
      whole(
        String.raw`Ärendet (?:avseende ${JKPG_TEXT} )?återremitteras till [\p{Ll}\- ]+?(?:nämnden|styrelsen)(?: för (?:(?! (?:inte|samtidigt|samt att|och att) ).)+)?`,
      ),
    ],
  ],
  motionPoints: [
    ['answered', whole('Motionen förklaras i övrigt(?: vara)? besvarad')],
    // Looked into rather than granted: with the "i övrigt" above, two things are decided.
    ['other', whole(String.raw`[\p{Lu}\p{Ll}]+nämnden får i uppdrag att utreda om ${JKPG_TEXT}`)],
    // An assignment given when a motion is granted; one to look into something is no yes.
    [
      'approved',
      whole(
        String.raw`[\p{Lu}\p{Ll}\- ]+?(?:nämnden|nämnderna) (?:ges|får) i uppdrag att (?!utreda|undersöka|pröva|se över)${JKPG_TEXT}`,
      ),
    ],
  ],
  standalone: [
    whole(String.raw`Yttrande över ${JKPG_TEXT} överlämnas till Länsstyrelsen ${JKPG_TEXT}`),
    whole(String.raw`${JKPG_TEXT} antas med följande ändring(?:ar)?: ${JKPG_TEXT}`),
    whole(
      String.raw`${JKPG_TEXT} (?:godkänns|antas|fastställs|utökas|läggs med godkännande till handlingarna)(?: i enlighet med ${JKPG_TEXT}| enligt ${JKPG_TEXT}| som redovisning av ${JKPG_TEXT})?`,
    ),
  ],
  approvals: [
    whole(
      String.raw`(?<object>(?:\p{Lu}[\p{Ll}\-]*(?:nämnden|styrelsen)|Samtliga nämnder)) (?:ges|får) i uppdrag att ${JKPG_TEXT}`,
    ),
    whole(
      String.raw`(?<object>Investeringsanslag ${JKPG_TEXT}) ställs till [\p{Ll} \-]+?(?:nämndens|styrelsens) förfogande för genomförande av projektet`,
    ),
  ],
  titleKinds: [
    ['procedural', /^(?:Godkännande av dagordning|Inledning)(?!\p{L})/u],
    ['election', /^Nominering till uppdrag/u],
    // A ceremony, with nothing decided.
    ['procedural', /^Utdelning av kommunala stipendier/u],
  ],
  reservations: [
    whole(String.raw`(?<who>${JKPG_NAMES}) ${JKPG_AGAINST}`),
    whole(String.raw`Alla tjänstgörande inom (?<all>${JKPG_PARTIES}) ${JKPG_AGAINST}`),
  ],
  forTheProposal: [
    whole(
      String.raw`Ordföranden ställer (?:härefter )?proposition på (?:kommunstyrelsens|presidiets|det samstämmiga) förslag och ${JKPG_FOUND}`,
    ),
    whole(
      String.raw`Ordföranden ställer proposition på kommunstyrelsens förslag respektive (?:(?! och finner ).)+ förslag och finner att kommunfullmäktige beslutat enligt kommunstyrelsens förslag`,
    ),
  ],
  neutral: [
    whole('Denna paragraf förklaras omedelbart justerad'),
    whole(String.raw`Taxan gäller från och med \d{4}-\d\d-\d\d`),
  ],
  figures: [
    whole(
      // "nej-rösterpå" is a typing error in the minutes of 2026-12-16. The absent are not captured:
      // the list states them.
      String.raw`Upprop förrättas och därvid avges (\d+) ja-röster (?:mot|och) (\d+) nej-röster(?:, (\d+) ledam(?:öter|ot) avstår från att rösta)?(?:, \d+ ledam(?:öter|ot) är frånvarande)?,? ?på sätt som framgår av omröstningslista nr\.? (?<list>\d+)`,
    ),
  ],
  wordingYes: [
    /^(?:(?:(?:Omröstning begärs och följande|Följande) propositionsordning godkänns(?: gällande (?:motförslag|omröstningen|huvudomröstningen))?|Härefter godkänner kommunfullmäktige följande propositionsordning för huvudomröstningen): )?Ja-röst för (?<yes>.+?)\.?$/u,
  ],
  wordingNo: [/^Nej-röst för (?<no>.+?)\.?$/u],
  // The budget's fees are voted one by one, each under a heading that names it.
  unnamedProposal: {
    yes: 'bifall till förslaget',
    no: 'avslag på förslaget',
    put: /Ordföranden ställer proposition(?!\p{L})/u,
    heading: /^(?<subject>Taxa för .+?) Ordföranden ställer proposition(?!\p{L})/u,
  },
  besideVote: [
    whole('Kommunfullmäktige har därmed beslutat enligt kommunstyrelsens förslag'),
    whole('Omröstning begärs och följande propositionsordning godkänns:?'),
  ],
};

// ---- Region Gotland

const GOTLAND_MEMBERS = `${MEMBER}(?:(?:, | och )${MEMBER})*`;
const GOTLAND_BOARD = String.raw`regionstyrelse(?:ns|n|förvaltningens?) förslag`;
const GOTLAND_MOTIONS = String.raw`(?:(?! finner ).)+? yrkande(?: om avslag)?`;

export const GOTLAND_SHAPES: PlaceShapes = {
  ...NO_PLACE_SHAPES,
  outcomes: [
    ['rejected', whole('Begäran om tilläggsanslag (?:(?! att ).)+ avslås')],
    ['other', whole('(?:Informationen|Redovisningen|Socialnämndens rapportering) tas emot')],
    [
      'answered',
      whole('Hemställan anses besvarad och kommer att hanteras i (?:(?! (?:inte|men) ).)+'),
    ],
    ['tabled', whole(String.raw`Motionen flyttas till regionfullmäktige i \p{Ll}+ \d{4}`)],
  ],
  approvals: [
    // Party support: the amounts follow in one sentence, party by party.
    whole(
      String.raw`(?<object>I början av \p{Ll}+ \d{4} ska partistöd(?: inklusive utbildningsbidrag)? betalas ut till partierna) med mandat i regionfullmäktige enligt följande: (?:(?! att ).)+`,
    ),
    // A policy that a new one replaces.
    whole(String.raw`(?<object>Riktlinjer (?:(?! att ).)+?),? upphör att gälla \d{4}-\d\d-\d\d`),
    // Duties and money moved from one committee to another.
    whole(
      String.raw`(?<object>Ansvaret för (?:(?! att ).)+?) övergår från (?:(?! att ).)+? från och med den ${DATE}`,
    ),
    whole(
      String.raw`(?<object>(?:Driftbudget|Budgetmedel) (?:(?! att ).)+?) överförs (?:från (?:(?! att ).)+? )?till (?:(?! att ).)+`,
    ),
    whole(
      String.raw`(?<object>(?:(?! att ).)+?) förs organisatoriskt över till \p{Ll}+nämnden den ${DATE}`,
    ),
    whole(
      String.raw`(?<object>All handläggning av (?:(?! att ).)+?) hanteras av (?:(?! att ).)+? från och med den ${DATE}(?: i enlighet med den nya lagstiftningen från ${DATE})?`,
    ),
    whole(
      String.raw`(?<object>Giltighetstiden för (?:(?! att ).)+?) ändras till att gälla tills vidare`,
    ),
  ],
  soleApprovals: [
    whole(
      String.raw`(?<object>Exploateringsbudgeten) beslutas enligt reviderad tabell (?:(?! att ).)+`,
    ),
    whole(String.raw`(?<object>(?:(?! att ).)+?),? bifalle?s`),
    whole(
      String.raw`(?<object>(?:(?! att ).)+?),? (?:antas|fastställs) att gälla från(?: och med| den)? ?(?:\d{4}-\d\d-\d\d|\d{1,2} ?\p{Ll}+ \d{4})(?: och ersätter tidigare (?:(?! att ).)+? beslutad av regionfullmäktige \([^)]*\))?`,
    ),
  ],
  // What follows from the point before it, and decides nothing of its own.
  neutral: [
    whole(String.raw`Utgifterna för partistöd enligt ovan ska belasta konto \d+`),
    whole(String.raw`(?:(?! att ).)+? ska aktualitetsprövas minst en gång per mandatperiod`),
    whole(
      String.raw`Reglementet ska gälla från och med den ${DATE}(?: och ersätter då (?:(?! (?:inte|men) ).)+)?`,
    ),
    whole(String.raw`Ändringarna gäller från den ${DATE}`),
    whole('Finansiering sker genom ianspråktagande av eget kapital'),
    whole(
      String.raw`Återrapportering av uppdraget att redovisa (?:(?! (?:men|avslås) ).)+ tas emot`,
    ),
    whole(String.raw`Förvaltningarna ska redovisa utveckling av (?:(?! (?:inte|men) ).)+`),
    whole(
      String.raw`(?:Utvecklingen|Redovisningen) ska (?:redovisas|göras) (?:(?! (?:inte|men) ).)+`,
    ),
    whole(
      'Regionstyrelsens ordförande och regiondirektören utses att tillsammans teckna (?:(?! (?:inte|men) ).)+',
    ),
  ],
  forTheProposal: [
    whole(
      `Ordförande(?:n)? ställer proposition på ${GOTLAND_BOARD} och finner att (?:det bifalls|regionfullmäktige beslutar i enlighet med (?:det|${GOTLAND_BOARD}))`,
    ),
    whole(
      `Ordförande(?:n)? ställer proposition på ${GOTLAND_BOARD} och ${GOTLAND_MOTIONS} och finner att (?:${GOTLAND_BOARD} vinner bifall|regionfullmäktige beslutar i enlighet med ${GOTLAND_BOARD})`,
    ),
    whole(`Ordförande(?:n)? finner att regionfullmäktige beslutar i enlighet med ${GOTLAND_BOARD}`),
  ],
  handling: [
    whole(String.raw`Anföranden? hålls av ${NAMES}`),
    whole(`${NAME} (?:tillstyrker|yrkar bifall till) ${GOTLAND_BOARD}`),
    // One comma is sometimes left out between two of them.
    whole(`I detta instämmer ${NAME}(?:(?:, | och | )${NAME})*`),
    whole(`${NAME} yrkar att ärende(?:t|n) (?:ska )?avslås`),
  ],
  reservations: [
    whole(
      String.raw`(?<who>${GOTLAND_MEMBERS}) reserverar sig (?:mot regionfullmäktiges beslut|till förmån för (?:eget|sitt eget) yrkande)`,
    ),
    whole(
      String.raw`Följande ledamöter reserverar sig (?:mot regionfullmäktiges beslut(?: (?:att|om) [^:]+)?|till förmån för eget yrkande(?: om [^:]+)?): (?<who>${GOTLAND_MEMBERS})`,
    ),
  ],
  reservationsWithText: [
    // A correction, followed by the members' names and the times they registered.
    whole(
      String.raw`Följande ledamöter från (?<all>${PARTIES}) reserverade sig mot beslutet i § \d+`,
    ),
    whole(
      String.raw`\p{L}+ gruppen, genom (?<who>${MEMBER}), reserverar sig mot beslutet till förmån för eget yrkande, med följande reservationstext: .+`,
    ),
    whole(String.raw`(?<who>${MEMBER}) anmäler reservation med följande motivering: .+`),
  ],
  titleKinds: [
    // Nothing is decided on information, or on a list of proposals another body has decided.
    [
      'procedural',
      /^(?:(?:Övrig i|Revisorernas i|I)nformation(?!\p{L})|(?:Medborgar|Gotlands)förslag; beslutade)/u,
    ],
  ],
  figures: [
    whole(String.raw`Omröstning(?:en)? ger (\d+)(?:-ja)? (?:ja-)?röster och (\d+) nej- ?röster`),
  ],
  wordingBoth: [
    whole(
      String.raw`Som propositionsordning i omröstningen gäller ja-röst för (?<yes>(?:(?! nej-röst).)+?),? och nej-röst (?:för|till) (?<no>.+?)`,
    ),
  ],
  besideVote: [whole('Av bilaga framgår hur var och en har röstat')],
  figureTail: {
    abstained: whole(String.raw`(?<n>\d+) ledamöter avstår (?:från )?att rösta`),
    absent: /(?!)/u,
    list: /(?!)/u,
  },
};
