/**
 * A host's slugs and file names are written by people and can hold a person's name ("avsagelse
 * <name>.pdf"). As in titles (`protocol/names.ts`), nothing is cleared by pattern or ending: a URL
 * may be stored or logged only when every word of its path is listed here or is the place's own.
 */
const WORDS = [
  // The fixed parts of MeetingPlus paths.
  'agenda committees namnder protocol styrelsen styrelser sv welcome',
  // The bodies and their meetings, as slugs write them ("fulllmaktiges" is Stockholm's own).
  'fullmaktige fullmaktiges kf kommunfullmaktige kommunfullmaktiges kommunfulllmaktiges',
  'regionfullmaktige regionfullmaktiges rf',
  'budget budgetmote extra extrainsatt mote motet sammantrade sammantradet sammantradesprotokoll',
  // Minutes.
  'anslag bilaga bilagor debatt del den direktjusterad direktjustering for fran justerad justerat',
  'justering komplett med och offentlig offentligt omedelbar omedelbart par paragraf paragrafer',
  'protokoll protokollet protokollsutdrag reservationer s signerad signerat ss utan',
  'januari februari mars april maj juni juli augusti september oktober november december',
]
  .join(' ')
  .split(' ');

const plain = (word: string) =>
  word.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/pdf$/, '');

/** Numbers of dates, paragraphs and the host's ids; not long enough for an identity number. */
const NUMBER = /^(\d{0,6}|20\d{6})$/;

/**
 * The two URL shapes of Netpublicator that are stored: a document and a meeting in the reader. Apart
 * from the account they hold only hexadecimal ids, which name nobody.
 */
const NETPUBLICATOR = (() => {
  const account = String.raw`(?:r\d+|kronoberg)`;
  const id = '[0-9a-f]{10,}';
  const path = `${id}(?:-${id})*`;
  const uuid = '[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  return [
    `https://docs\\.netpublicator\\.com/api/public/${account}/document/[0-9a-f]{20}-${uuid}\\?hash=${path}`,
    `https://www\\.netpublicator\\.com/reader/${account}#--chn-${path}`,
  ].map((source) => new RegExp(`^${source}$`));
})();

export function isClearUrl(url: string, placeWords: readonly string[] = []): boolean {
  if (NETPUBLICATOR.some((shape) => shape.test(url))) return true;
  if (!URL.canParse(url)) return false;
  const { pathname, search, hash, username, password } = new URL(url);
  if (username || password || hash) return false;
  if (search && !/^\?downloadMode=(open|download)$/.test(search)) return false;
  let path: string;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  // An identity number written with a hyphen.
  if (/\d{6}[-_ ]\d{4}(?!\d)/.test(path)) return false;
  const known = new Set([...WORDS, ...placeWords.map(plain)]);
  return path
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .map(plain)
    .every((word) => NUMBER.test(word) || known.has(word) || /^ss?\d{1,4}$/.test(word));
}
