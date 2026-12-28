/**
 * Client side of submitting from the site (docs/design/submission-flow.md, section 4.1; the
 * Worker's API is `worker/README.md`). Pure helpers and the visitor copy; the React islands in
 * `src/components/submission/` do the rendering. Nothing here imports `tools/`, so the islands do
 * not pull the pipeline into the bundle; `web-submission.test.ts` checks the duplicated rules
 * against the pipeline's own.
 */

/** Same limits as the pipeline's parser and renderer (`tools/lib/submission/issue.ts`). */
export const MAX_DOCUMENTS = 5;
export const MAX_NOTES_LENGTH = 500;
export const MIN_QUOTE_LENGTH = 40;
export const MAX_QUOTE_LENGTH = 2000;

// ---------------------------------------------------------------------------
// Document lines
// ---------------------------------------------------------------------------

const BARE_DOK_ID_RE = /^[A-Za-zÅÄÖåäö0-9]{4,12}$/;

function looksLikeDokId(s: string): boolean {
  return BARE_DOK_ID_RE.test(s) && /\d/.test(s) && /[A-Za-zÅÄÖåäö]/.test(s);
}

/**
 * The dokument-id a line points at, or null when it is neither a riksdagen.se/data.riksdagen.se
 * document link nor a bare dokument-id. Mirrors `classifySourceLine` in
 * `tools/lib/submission/issue.ts` (the Worker and the pipeline decide; this only spares the
 * visitor a round trip).
 */
export function documentId(raw: string): string | null {
  const line = raw.trim();
  if (looksLikeDokId(line)) return line;
  let url: URL;
  try {
    url = new URL(line);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  let m: RegExpExecArray | null = null;
  if (host === 'data.riksdagen.se') m = /^\/dokument(?:status)?\/([^./]+)\./.exec(url.pathname);
  else if (host === 'riksdagen.se' || host === 'www.riksdagen.se')
    m = /\/dokument-lagar\/dokument\/[^/]+\/[^/]*_([^/_?#]+)\/?$/.exec(url.pathname);
  return m && looksLikeDokId(m[1]!) ? m[1]! : null;
}

/** Shown under a document line the browser already knows the pipeline would refuse. */
export function documentProblem(raw: string): string | null {
  const line = raw.trim();
  if (line === '' || documentId(line)) return null;
  try {
    const host = new URL(line).hostname.toLowerCase();
    if (host.endsWith('riksdagen.se')) {
      return 'Länken går inte till ett dokument. Öppna dokumentet på riksdagen.se och kopiera länken därifrån.';
    }
    return 'Den här länken går inte till riksdagen.se. Vi kan bara använda riksdagens dokument som belägg.';
  } catch {
    return 'Det här är varken en länk eller ett dokument-id. Ett dokument-id ser ut som HB03167.';
  }
}

/** Length the pipeline measures a quote by: runs of whitespace count as one character. */
export function quoteLength(quote: string): number {
  return quote.trim().replace(/\s+/g, ' ').length;
}

// ---------------------------------------------------------------------------
// The Worker's answers in Swedish
// ---------------------------------------------------------------------------

export const ERROR_CODES = [
  'bad_request',
  'origin',
  'turnstile',
  'turnstile_reused',
  'not_found',
  'method_not_allowed',
  'unknown_token',
  'duplicate',
  'not_allowed',
  'busy',
  'limit',
  'too_large',
  'content_type',
  'invalid',
  'rate_limited',
  'ip_daily_limit',
  'daily_limit',
  'internal',
  'github',
  'closed',
  'not_configured',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** Used for a network failure and for any code this version of the site does not know. */
export const GENERIC_ERROR = 'Något gick fel, och inget har skickats in. Försök igen om en stund.';

const ERROR_TEXT: Record<ErrorCode, string> = {
  bad_request: GENERIC_ERROR,
  origin: GENERIC_ERROR,
  turnstile: 'Något gick fel med säkerhetskontrollen. Ladda om sidan och försök igen.',
  turnstile_reused: 'Säkerhetskontrollen har gått ut. Gör om den och skicka igen.',
  not_found: 'Vi hittar inget inskick med det numret.',
  method_not_allowed: GENERIC_ERROR,
  unknown_token:
    'Länken fungerar inte längre. Antingen är den felskriven eller äldre än ett år. Du kan fortfarande se läget för inskicket via dess nummer.',
  duplicate: 'Du har redan skickat in exakt det här för en stund sedan. Vi granskar det första.',
  not_allowed: 'Det går inte längre att göra det med inskicket. Ladda om sidan och se läget.',
  busy: 'Ett annat svar på inskicket håller redan på att skickas. Vänta en stund och ladda om sidan.',
  limit: 'Du har redan använt alla svar som går att skicka på det här inskicket.',
  too_large: 'Inskicket är för stort. Korta texten och försök igen.',
  content_type: GENERIC_ERROR,
  invalid: 'Inskicket går inte att skicka in som det är:',
  rate_limited: 'Du har skickat in många förslag på kort tid. Vänta en stund och försök igen.',
  ip_daily_limit: 'Du har skickat in många förslag i dag. Försök igen i morgon.',
  daily_limit: 'Vi tar inte emot fler inskick i dag. Försök igen i morgon.',
  internal: GENERIC_ERROR,
  github: 'GitHub svarade inte som det skulle, så inget har skickats in. Försök igen om en stund.',
  closed: 'Det går inte att skicka in via sajten just nu.',
  not_configured: 'Det går inte att skicka in via sajten just nu.',
};

export function errorText(code: string): string {
  return Object.hasOwn(ERROR_TEXT, code) ? ERROR_TEXT[code as ErrorCode] : GENERIC_ERROR;
}

/** Codes after which the form should offer the GitHub route instead. */
export function isClosedError(code: string): boolean {
  return code === 'closed' || code === 'not_configured';
}

export const PUBLIC_STATES = [
  'received',
  'proposal',
  'published',
  'rejected',
  'needs_human',
  'deferred',
  'withdrawn',
  'superseded',
  'closed',
] as const;
export type PublicState = (typeof PUBLIC_STATES)[number];

export const STATE_LABELS: Record<PublicState, string> = {
  received: 'Mottaget',
  proposal: 'Förslag finns',
  published: 'Publicerat',
  rejected: 'Avvisat',
  needs_human: 'Väntar på en människa',
  deferred: 'Dagens gräns nådd',
  withdrawn: 'Tillbakadraget',
  superseded: 'Ersatt',
  closed: 'Avslutat',
};

export const STATE_TEXT: Record<PublicState, string> = {
  received: 'Vi har tagit emot inskicket. Granskningen har inte börjat än.',
  proposal:
    'Inskicket godkändes i granskningen och har blivit ett ändringsförslag. Det syns på sajten när förslaget har publicerats.',
  published: 'Ändringen finns nu på sajten.',
  rejected: 'Vi kunde inte använda inskicket.',
  needs_human:
    'Granskningen kunde inte avgöra inskicket på egen hand, så en människa behöver titta på det.',
  deferred:
    'Vi hade nått dagens gräns för granskningar, så inskicket har inte granskats än. Vi försöker granska det igen automatiskt några gånger under de närmaste dagarna.',
  withdrawn:
    'Inskicket är tillbakadraget. Texten i ärendet på GitHub är ersatt med ett meddelande, och ärendet är stängt.',
  superseded: 'Ett nytt inskick har ersatt det här.',
  closed: 'Ärendet är avslutat utan någon ändring på sajten.',
};

/**
 * One sentence per outcome reason (`OUTCOME_REASONS` in `tools/lib/submission/outcome-marker.ts`;
 * `web-submission.test.ts` checks that the lists match). Shown only for the states where a reason
 * says something the state does not; never the pipeline's own comment text.
 */
export const REASON_TEXT: Record<string, string> = {
  pr_opened: 'Granskningen godkände inskicket.',
  invalid_submission: 'Uppgifterna i inskicket gick inte att läsa.',
  promise_not_found: 'Löftet finns inte på sajten.',
  already_known: 'Det vi fick in finns redan på sajten.',
  document_not_found: 'Riksdagen har inget dokument med det dokument-id:t.',
  document_fetch_failed: 'Vi kunde inte hämta dokumentet från riksdagen.',
  document_type_motion: 'Motioner kan inte användas som belägg.',
  document_type_skrivelse: 'Skrivelser kan inte användas som belägg.',
  document_type_law: 'Lagar kan inte skickas in som belägg, eftersom vi hämtar dem själva.',
  document_type_other:
    'Dokumentet är av en typ som vi inte tar emot som belägg. Vi tar bara emot kommittédirektiv, utredningar (SOU och Ds), propositioner och betänkanden.',
  document_no_text: 'Vi kunde inte hämta någon text ur dokumentet att granska.',
  not_riksdag_document: 'Bara dokument från riksdagen kan användas som belägg.',
  source_unknown: 'Länken går inte till någon av de källor som finns på sajten.',
  source_wrong_kind: 'Ett nytt löfte måste komma ur ett valmanifest eller en överenskommelse.',
  source_old_term: 'Källan hör inte till den pågående mandatperioden.',
  source_fetch_failed: 'Vi kunde inte hämta eller läsa källans dokument.',
  source_is_riksdag_document: 'Ett riksdagsdokument kan inte vara källa till ett nytt löfte.',
  source_not_accepted:
    'Det du angav som belägg eller källa gick inte att använda. Ärendet på GitHub visar varför för varje rad.',
  evidence_not_supported:
    'Granskningen fann inte att dokumentet visar något om löftet, eller kunde inte bekräfta det.',
  promise_not_drafted: 'Granskningen kunde inte göra ett löfte av citatet.',
  review_not_confirmed: 'Den oberoende granskningen bekräftade inte förslaget.',
  cost_cap: 'Granskningen blev för omfattande och avbröts.',
  technical_error: 'Ett tekniskt fel stoppade granskningen.',
  unspecified: 'Granskningen angav inget närmare skäl.',
  revised: 'Förslaget har ändrats efter en ny granskning.',
  no_change: 'Den nya granskningen ändrade inget i förslaget.',
  daily_budget: 'Dagens budget för granskningar är slut.',
  resubmission_blocked: 'Samma inskick har avvisats tidigare under de senaste 90 dagarna.',
  pr_open: 'Det finns redan ett ändringsförslag för inskicket.',
  pipeline_failure: 'Ett tekniskt fel stoppade granskningen.',
  review_escalated: 'Den oberoende granskningen ville att en människa skulle titta på förslaget.',
  review_cap: 'Den oberoende granskningen blev för omfattande och avbröts.',
  awaiting_merge: 'Förslaget väntar på att publiceras.',
  merging: 'Förslaget håller på att publiceras.',
};

/** States whose reason is worth a second sentence. */
const STATES_WITH_REASON: ReadonlySet<PublicState> = new Set(['rejected', 'needs_human']);

/** The short label of a state, or the code itself for a state this site does not know. */
export function stateLabel(state: string): string {
  return Object.hasOwn(STATE_LABELS, state) ? STATE_LABELS[state as PublicState] : state;
}

export function statusSentences(state: string, reason: string | null): string[] {
  const s = (PUBLIC_STATES as readonly string[]).includes(state) ? (state as PublicState) : null;
  if (!s) return ['Vi kan inte visa läget för inskicket just nu.'];
  const out = [STATE_TEXT[s]];
  const why = reason && Object.hasOwn(REASON_TEXT, reason) ? REASON_TEXT[reason] : undefined;
  if (why && STATES_WITH_REASON.has(s)) out.push(`Skäl: ${why}`);
  return out;
}

// ---------------------------------------------------------------------------
// The reply link
// ---------------------------------------------------------------------------

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/**
 * The reply link of a submission. The token goes only in the fragment, which browsers do not send
 * in requests or Referer headers (worker/README.md, "The token is the reply link's secret"). The
 * /inskick/ page loads no analytics, and it drops the fragment from the address bar as soon as it
 * has read it.
 */
export function replyLink(origin: string, number: number, token: string): string {
  return `${origin.replace(/\/+$/, '')}/inskick/#${number}.${token}`;
}

/** The public status link: no secret, so a query string is fine. */
export function statusLink(origin: string, number: number): string {
  return `${origin.replace(/\/+$/, '')}/inskick/?nr=${number}`;
}

/** The issue link to show: the Worker's `issueUrl` only when it points into this repository's
 * issues, otherwise one built from the number. */
export function issueLink(status: { number: number; issueUrl: string }, repoUrl: string): string {
  const prefix = `${repoUrl}/issues/`;
  return status.issueUrl.startsWith(prefix) && /^\d+$/.test(status.issueUrl.slice(prefix.length))
    ? status.issueUrl
    : `${prefix}${status.number}`;
}

export type LinkTarget =
  | { kind: 'reply'; number: number; token: string }
  | { kind: 'status'; number: number }
  | { kind: 'list' };

function issueNumber(s: string | null | undefined): number | null {
  if (!s || !/^\d{1,9}$/.test(s)) return null;
  const n = Number(s);
  return n > 0 ? n : null;
}

/** What the /inskick/ page was opened for, from `location.hash` and `location.search`. */
export function parseInskickLocation(hash: string, search: string): LinkTarget {
  const frag = hash.replace(/^#/, '');
  const m = /^(\d{1,9})\.(.+)$/.exec(frag);
  if (m) {
    const number = issueNumber(m[1]);
    if (number && TOKEN_RE.test(m[2]!)) return { kind: 'reply', number, token: m[2]! };
  }
  const number = issueNumber(new URLSearchParams(search).get('nr'));
  if (number) return { kind: 'status', number };
  return { kind: 'list' };
}

// ---------------------------------------------------------------------------
// "Dina inskick" on this device
// ---------------------------------------------------------------------------

export const STORAGE_KEY = 'brutnaloften:inskick:v1';
const MAX_SAVED = 50;

export interface SavedSubmission {
  number: number;
  /** The reply token, when the Worker returned one. Kept only on this device. */
  token: string | null;
  /** ISO date the visitor sent it. */
  sent: string;
}

export function parseSaved(raw: string | null): SavedSubmission[] {
  if (!raw) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const out: SavedSubmission[] = [];
  for (const item of data) {
    if (typeof item !== 'object' || item === null) continue;
    const { number, token, sent } = item as Record<string, unknown>;
    if (typeof number !== 'number' || !Number.isInteger(number) || number <= 0) continue;
    out.push({
      number,
      token: typeof token === 'string' && TOKEN_RE.test(token) ? token : null,
      sent: typeof sent === 'string' ? sent.slice(0, 10) : '',
    });
  }
  return out;
}

/** The list with `entry` first; an entry for the same number is replaced, keeping a known token. */
export function withSaved(list: SavedSubmission[], entry: SavedSubmission): SavedSubmission[] {
  const old = list.find((s) => s.number === entry.number);
  const merged = { ...entry, token: entry.token ?? old?.token ?? null };
  return [merged, ...list.filter((s) => s.number !== entry.number)].slice(0, MAX_SAVED);
}

export function withoutSaved(list: SavedSubmission[], number: number): SavedSubmission[] {
  return list.filter((s) => s.number !== number);
}

/** Reads and writes the list; every failure (storage off, quota) is silently ignored. */
export const savedStore = {
  read(): SavedSubmission[] {
    try {
      return parseSaved(localStorage.getItem(STORAGE_KEY));
    } catch {
      return [];
    }
  },
  write(list: SavedSubmission[]): void {
    try {
      if (list.length === 0) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    } catch {
      // storage may be off; the visitor still has the link on the receipt
    }
  },
};

// ---------------------------------------------------------------------------
// API client
// ---------------------------------------------------------------------------

export interface PublicStatus {
  number: number;
  state: string;
  reason: string | null;
  issueUrl: string;
  supersededBy?: number;
}

export interface SubmissionView {
  kind: 'evidence' | 'promise';
  issues: number[];
  withdrawn: boolean;
  status: PublicStatus;
  actions: { reply: boolean; retry: boolean; withdraw: boolean };
  repliesLeft: number;
  retriesLeft: number;
  retryAt: string | null;
}

export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: string; problems: string[] };

export type SubmitBody =
  | { type: 'evidence'; promiseId: string; documents: string[]; notes?: string }
  | { type: 'promise'; party: string; sourceId: string; quote: string; notes?: string };

export interface SubmissionApi {
  health(): Promise<boolean>;
  submit(
    body: SubmitBody,
    turnstileToken: string,
  ): Promise<ApiResult<{ number: number; issueUrl: string; token: string | null }>>;
  status(number: number): Promise<ApiResult<PublicStatus>>;
  submission(token: string): Promise<ApiResult<SubmissionView>>;
  reply(
    token: string,
    documents: string[],
    notes: string | undefined,
    turnstileToken: string,
  ): Promise<ApiResult<{ number: number; issueUrl: string }>>;
  retry(
    token: string,
    turnstileToken: string,
  ): Promise<ApiResult<{ number: number; issueUrl: string }>>;
  withdraw(token: string): Promise<ApiResult<{ withdrawn: boolean; issues: number[] }>>;
}

export function createSubmissionApi(
  baseUrl: string,
  fetchFn: typeof fetch = (...args) => fetch(...args),
): SubmissionApi {
  const base = baseUrl.replace(/\/+$/, '');
  async function call<T>(path: string, body?: unknown): Promise<ApiResult<T>> {
    let res: Response;
    try {
      res = await fetchFn(`${base}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        // The Worker needs no cookie and no Referer; the token never travels in a URL anyway.
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
      });
    } catch {
      return { ok: false, error: 'network', problems: [] };
    }
    let data: unknown = null;
    try {
      data = await res.json();
    } catch {
      // fall through with null
    }
    if (res.ok && data !== null) return { ok: true, data: data as T };
    const err = (data ?? {}) as { error?: unknown; problems?: unknown };
    return {
      ok: false,
      error: typeof err.error === 'string' ? err.error : 'internal',
      problems: Array.isArray(err.problems)
        ? err.problems.filter((p): p is string => typeof p === 'string')
        : [],
    };
  }
  return {
    async health() {
      const r = await call<{ open?: unknown }>('/health');
      return r.ok && r.data.open === true;
    },
    submit: (body, turnstileToken) => call('/submit', { ...body, turnstileToken }),
    status: (number) => call(`/status/${number}`),
    submission: (token) => call('/submission', { token }),
    reply: (token, documents, notes, turnstileToken) =>
      call('/submission/reply', {
        token,
        documents,
        ...(notes ? { notes } : {}),
        turnstileToken,
      }),
    retry: (token, turnstileToken) => call('/submission/retry', { token, turnstileToken }),
    withdraw: (token) => call('/submission/withdraw', { token }),
  };
}
