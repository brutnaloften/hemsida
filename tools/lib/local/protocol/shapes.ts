/**
 * Every sentence the parser understands, as the minutes of the places write them. Each is matched
 * against a whole sentence; anything else is not understood, and the item then says less
 * (`other`, `not_stated`, totals only, no reservations) with a warning. Add a shape only for a
 * sentence seen in real minutes, and never one that matches a part of a sentence.
 */
import type { LocalOutcome } from './types.ts';

/** The whole sentence; its full stop may be missing at the end of a section. */
const whole = (source: string, flags = 'u') => new RegExp(`^(?:${source})\\.?$`, flags);

const COUNCIL = String.raw`(?:Kommunful+mäktige|Regionfullmäktige|Fullmäktige)`;

/** A first and a last name, possibly with a party mark. */
const NAME = String.raw`\p{Lu}[\p{L}'’\-]*(?: (?:(?:af|von|van|de) )*\p{Lu}[\p{L}'’\-]*){1,4}(?: \((?:\p{Lu}{1,3}|[-–])\)s?)?`;
const NAMES = `${NAME}(?:(?:, | och )${NAME})*`;

const PARTY = String.raw`(?:Malmölistan|Socialdemokraterna|Moderaterna|Sverigedemokraterna|Vänsterpartiet|Centerpartiet|Kristdemokraterna|Liberalerna|Miljöpartiet de gröna|Miljöpartiet De Gröna|Miljöpartiet)`;
const PARTIES = `${PARTY}(?:(?:, | och )${PARTY})*`;

/** Words that turn a decision around, limit it or point at something other than the item. */
export const QUALIFIER =
  /(?<!\p{L})(inte|ej|icke|ingen|inga|inget|varken|aldrig|delvis|utom|förutom|dock|men|utgår)(?!\p{L})|skjut(?:s|as) upp|avslå|avslag|bifall|yrkande|återremi|remitt|bordl|avskri|upphäv|besvar|att-sats|motion|vilande|(?:utred|bered)\p{L}*(?: [^.]*?)??(?<! tills) vidare(?!\p{L})|vidare (?:utred|bered)/iu;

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
  ['answered', whole('att interpellationen anses ställd och besvarad')],
  [
    'referred',
    whole(
      '[Aa]tt överlämna (?:revisionsrapporten|medborgarförslaget) till regionstyrelsen för beredande(?: av)? svar',
    ),
  ],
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
  whole('På ordförandes förslag beslutar [Rr]egionfullmäktige:?'),
  whole(
    String.raw`att (?:i )?(?:enlighet med Regionledningskontorets kommentarer )?beakta revisionsrapporten (?:och Regionledningskontorets kommentarer )?i det fortsatta arbetet`,
  ),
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
  whole(String.raw`att delegera till (?<object>.+?) att besluta om .+`),
  whole(String.raw`att dessa behandlingstaxor även ska gälla (?<object>.+?)`),
  whole(String.raw`att (?<object>${THING}) ska ersättas enligt Folktandvårdens behandlingstaxor`),
  whole(String.raw`att partistödet år \d{4} är (?<object>[\d ]+ kronor per mandat)`),
  whole(
    String.raw`Att i beredningen för (?<object>${THING}) ska arvodet höjas till \d+ procent för ordföranden och \d+ procent för vice ordföranden`,
  ),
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
  whole(
    String.raw`${ALL_SERVING} (?<all>${PARTIES}) reserverar sig till förmån(?: för)? (?:sitt eget|${NAME}) yrkande`,
  ),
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
