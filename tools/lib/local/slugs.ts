/**
 * A host's slugs and file names are written by people and can hold a person's name ("avsagelse
 * <name>.pdf"). As in titles (`protocol/names.ts`), nothing is cleared by pattern or ending: a URL
 * may be stored or logged only when every word of its path is listed here or is the place's own.
 */
const WORDS = [
  // The fixed parts of MeetingPlus paths.
  'agenda committees namnder protocol styrelsen styrelser sv welcome',
  // The fixed parts of Uppsala's paths.
  'contentassets kommun politik organisation ledning moten',
  // The fixed parts of Region Jönköpings län's paths.
  'demokrati globalassets rjl',
  // The fixed parts of Region Kalmar län's paths, and its signed files.
  'dokument insyn justerade paverkan m signed',
  // The bodies and their meetings, as slugs write them ("fulllmaktiges" is Stockholm's own).
  'fullmaktige fullmaktiges kf kommunfullmaktige kommunfullmaktiges kommunfulllmaktiges',
  'regionfullmaktige regionfullmaktiges rf',
  'budget budgetmote extra extrainsatt mote motet sammantrade sammantradet sammantradesprotokoll',
  // Minutes.
  'av rattelse',
  'anslag bilaga bilagor debatt del den direktjusterad direktjustering for fran justerad justerat',
  'justering komplett med och offentlig offentligt omedelbar omedelbart par paragraf paragrafer sign',
  'ojp protokoll protokollet protokollsutdrag reservationer reviderad s signerad signerat ss utan',
  'januari februari mars april maj juni juli augusti september oktober november december',
  // Göteborg's file names, one of which is misspelt.
  'potokoll pub',
]
  .join(' ')
  .split(' ');

const plain = (word: string) =>
  word.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/pdf$/, '');

/** Numbers of dates, paragraphs and the host's ids; not long enough for an identity number. */
const NUMBER = /^(\d{0,6}|20\d{6})$/;

/**
 * The start of a Sitevision download path: the CMS's node id and a time in milliseconds, which
 * name nobody. Only at the very start, so that no other long number passes.
 */
const SITEVISION_ID = /^\/download\/18\.[0-9a-f]{10,30}\/1\d{12}\//;

/** A host's id of a file: 32 hexadecimal digits, which name nobody. */
const HOST_ID = /^[0-9a-f]{32}$/;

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

/** A meeting's folder in Region Stockholm's archive: the fixed page and hexadecimal ids. */
const STOCKHOLM_FOLDER =
  /^https:\/\/www\.regionstockholm\.se\/demokrati-politik\/protokoll-och-handlingar\/hitta-politiska-sammantradeshandlingar\/arkiv---leta-bland-aldre-handlingar\/regionfullmaktiges-arkiv-for-moteshandlingar\/\?path=[0-9a-f]{10,}(?:-[0-9a-f]{10,})*$/;

/**
 * Göteborg's Domino database: a document page (two hexadecimal ids, which name nobody) and a file
 * on it, whose name must hold known words only.
 */
const GOTEBORG = String.raw`https://www4\.goteborg\.se/prod/Intraservice/Namndhandlingar/SamrumPortal\.nsf/`;
const GOTEBORG_PAGE = new RegExp(`^${GOTEBORG}[0-9a-f]{32}/[0-9a-f]{32}!OpenDocument$`);
const GOTEBORG_FILE = new RegExp(
  String.raw`^${GOTEBORG}[0-9A-F]{32}/\$File/([^/?#]+\.pdf)\?OpenElement$`,
);

export function isClearUrl(url: string, placeWords: readonly string[] = []): boolean {
  if (NETPUBLICATOR.some((shape) => shape.test(url)) || STOCKHOLM_FOLDER.test(url)) return true;
  if (GOTEBORG_PAGE.test(url)) return true;
  const file = GOTEBORG_FILE.exec(url)?.[1];
  if (file !== undefined) return isClearPath(file, placeWords);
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
  return isClearPath(path.replace(SITEVISION_ID, '/'), placeWords);
}

function isClearPath(encoded: string, placeWords: readonly string[]): boolean {
  let path: string;
  try {
    path = decodeURIComponent(encoded);
  } catch {
    return false;
  }
  // An identity number written with a hyphen.
  if (/\d{6}[-_ ]\d{4}(?!\d)/.test(path)) return false;
  const known = new Set([...WORDS, ...placeWords.map(plain)]);
  return path
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .map(plain)
    .every(
      (word) =>
        NUMBER.test(word) || known.has(word) || HOST_ID.test(word) || /^ss?\d{1,4}$/.test(word),
    );
}
