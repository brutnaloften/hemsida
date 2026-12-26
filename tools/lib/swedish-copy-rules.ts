/**
 * The hard rules of `.claude/skills/swedish-copy/SKILL.md`, in the form the data pipelines' prompts
 * carry them (hemsida-ol3f). Owner decision 2026-12-26: the pipelines follow the skill's hard rules
 * only, the checkable conventions a careful Swedish editor never breaks, and not its softer style
 * advice (rhythm, addressing the reader, "read it aloud"). The verdict-honesty rules stay where they
 * are, in each prompt's own text; nothing here may loosen them.
 *
 * Used by the reasoning writer (`write-reasoning.ts`, which also serves the data-review retry and the
 * user-submission evidence path) and the user-submission promise drafter
 * (`submission/promise-prompt.ts`). Written in Swedish so it reads the same inside a Swedish or an
 * English prompt. Keep it in step with the skill when the skill's conventions change.
 */
export const SWEDISH_COPY_RULES = `Språkregler för den svenska texten:
- Skriv hela meningar med verb. Låt inte en andra sats låna verbet eller substantivet från den första ("ett förslag lades fram i mars, ett beslut i juni"); ge den en egen mening med eget verb.
- Börja aldrig en mening med en siffra. Skriv till exempel "Av dem gäller 3 ..." eller "Regeringen avsatte 2 miljarder kronor ...".
- Skriv i aktiv form och namnge den som handlar när dokumenten visar det ("Riksdagen beslutade", "Regeringen lade fram"), inte "beslutades" eller "lades fram" utan aktör.
- Skriv riksdagen, regeringen och utskottet med liten bokstav mitt i en mening.
- Skriv "miljoner kronor", "miljarder kronor" och "procent" i löptext, aldrig "mnkr", "mdkr", "mn kr" eller "%". Använd decimalkomma och mellanslag som tusentalsavgränsare. Ändra, avrunda eller räkna aldrig om ett tal för stilens skull.
- Använd kort tankstreck med mellanslag ( – ), aldrig långt tankstreck (—).
- Inga försvenskade engelska uttryck: skriv "följa" och inte "spåra", "ta upp" och inte "adressera", "motsvara" eller "stämma med" och inte "matcha", "äga rum" och inte "ta plats".
- Inga värderande ord som "sviker", "lyckas", "lever upp till" eller "tyvärr", och ingen avslutande mening som bara upprepar det du redan har skrivit.`;
