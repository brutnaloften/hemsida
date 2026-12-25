import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createSubmissionApi,
  documentProblem,
  errorText,
  parseInskickLocation,
  issueLink,
  savedStore,
  stateLabel,
  statusSentences,
  withoutSaved,
  type LinkTarget,
  type PublicStatus,
  type SavedSubmission,
  type SubmissionView,
} from '@/lib/web-submission';
import { REPO_URL } from '@/lib/repo';
import Turnstile from './Turnstile';
import {
  DocumentList,
  inputClass,
  linkClass,
  NotesField,
  primaryButton,
  Problems,
  secondaryButton,
} from './fields';

interface Props {
  apiUrl: string;
  turnstileSiteKey: string;
}

const dateTime = new Intl.DateTimeFormat('sv-SE', {
  dateStyle: 'long',
  timeStyle: 'short',
  timeZone: 'Europe/Stockholm',
});

function StatusBlock({ status }: { status: PublicStatus }) {
  const label = stateLabel(status.state);
  return (
    <div className="space-y-2">
      <p className="text-sm">
        <span className="font-mono text-xs text-muted-foreground">Inskick {status.number}</span>
        <br />
        <span className="text-lg font-semibold">{label}</span>
      </p>
      {statusSentences(status.state, status.reason).map((s, i) => (
        <p key={i} className="text-sm">
          {s}
        </p>
      ))}
      {status.state === 'superseded' && status.supersededBy && (
        <p className="text-sm">
          <a href={`inskick/?nr=${status.supersededBy}`} className={linkClass}>
            Se inskick {status.supersededBy}
          </a>
        </p>
      )}
      <p className="text-sm">
        <a
          href={issueLink(status, REPO_URL)}
          target="_blank"
          rel="noopener noreferrer"
          className={linkClass}
        >
          Se hela ärendet på GitHub
        </a>
        . Du behöver inget konto för att läsa det.
      </p>
    </div>
  );
}

/** The "Dina inskick" list: the submissions sent from this browser. */
function SavedList({
  onLookup,
  onOpen,
}: {
  onLookup: (n: number) => void;
  onOpen: (s: SavedSubmission) => void;
}) {
  const [list, setList] = useState<SavedSubmission[]>([]);
  const [nr, setNr] = useState('');
  useEffect(() => setList(savedStore.read()), []);
  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h2 className="text-lg font-semibold">Dina inskick</h2>
        {list.length === 0 ? (
          <p className="text-sm">Du har inte skickat in något från den här webbläsaren.</p>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              Listan finns bara i den här webbläsaren. Vi sparar den inte.
            </p>
            <ul className="divide-y border-y text-sm">
              {list.map((s) => (
                <li
                  key={s.number}
                  className="flex flex-wrap items-center justify-between gap-2 py-2"
                >
                  {/* A button, not a link: a link would put the token in the address bar and history. */}
                  <button type="button" onClick={() => onOpen(s)} className={linkClass}>
                    Inskick {s.number}
                  </button>
                  <span className="text-xs text-muted-foreground">{s.sent}</span>
                  <button
                    type="button"
                    className="text-xs underline underline-offset-2 hover:text-foreground"
                    onClick={() => {
                      const next = withoutSaved(list, s.number);
                      savedStore.write(next);
                      setList(next);
                    }}
                  >
                    Ta bort ur listan<span className="sr-only"> inskick {s.number}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          const n = Number(nr.trim());
          if (Number.isInteger(n) && n > 0) onLookup(n);
        }}
      >
        <label htmlFor="inskick-nr" className="block text-sm font-medium">
          Se läget för ett inskick
        </label>
        <div className="flex gap-2">
          <input
            id="inskick-nr"
            inputMode="numeric"
            pattern="[0-9]*"
            placeholder="Nummer"
            value={nr}
            onChange={(e) => setNr(e.target.value)}
            className={inputClass}
          />
          <button type="submit" className={secondaryButton}>
            Visa
          </button>
        </div>
      </form>
    </div>
  );
}

type Action = 'reply' | 'retry' | 'withdraw' | null;

function ReplyView({
  token,
  number,
  apiUrl,
  turnstileSiteKey,
}: {
  token: string;
  number: number;
  apiUrl: string;
  turnstileSiteKey: string;
}) {
  const api = useMemo(() => createSubmissionApi(apiUrl), [apiUrl]);
  const [view, setView] = useState<SubmissionView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [action, setAction] = useState<Action>(null);
  const [documents, setDocuments] = useState<string[]>(['']);
  const [notes, setNotes] = useState('');
  const [showProblems, setShowProblems] = useState(false);
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [captchaKey, setCaptchaKey] = useState(0);
  const [captchaFailed, setCaptchaFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; problems: string[] } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const actionHeading = useRef<HTMLHeadingElement>(null);
  const doneNote = useRef<HTMLParagraphElement>(null);
  const actionButtons = useRef<HTMLDivElement>(null);
  const opened = useRef(false);

  // Move focus with the view: the button that was pressed has just been unmounted.
  useEffect(() => {
    if (action !== null) actionHeading.current?.focus();
    else if (opened.current) (doneNote.current ?? actionButtons.current)?.focus();
    opened.current = action !== null;
  }, [action, done]);

  const load = useCallback(async () => {
    const r = await api.submission(token);
    if (r.ok) {
      setView(r.data);
      setLoadError(null);
    } else setLoadError(errorText(r.error));
  }, [api, token]);

  useEffect(() => {
    load();
  }, [load]);

  function resetCaptcha() {
    setCaptcha(null);
    setCaptchaKey((k) => k + 1);
  }

  async function run() {
    if (busy) return;
    setError(null);
    if (action === 'reply') {
      setShowProblems(true);
      const docs = documents.map((d) => d.trim()).filter((d) => d !== '');
      if (docs.length === 0 || docs.some((d) => documentProblem(d))) return;
      if (!captcha) return;
      setBusy(true);
      const r = await api.reply(token, docs, notes.trim() === '' ? undefined : notes, captcha);
      setBusy(false);
      if (r.ok) {
        setDone(`Tack! Vi har tagit emot dokumenten som inskick nummer ${r.data.number}.`);
        finish();
      } else {
        if (r.error !== 'invalid') resetCaptcha();
        setError({ text: errorText(r.error), problems: r.error === 'invalid' ? r.problems : [] });
      }
    } else if (action === 'retry') {
      if (!captcha) return;
      setBusy(true);
      const r = await api.retry(token, captcha);
      setBusy(false);
      if (r.ok) {
        setDone(`Vi har skickat in inskicket på nytt. Det har nu nummer ${r.data.number}.`);
        finish();
      } else {
        resetCaptcha();
        setError({ text: errorText(r.error), problems: [] });
      }
    } else if (action === 'withdraw') {
      setBusy(true);
      const r = await api.withdraw(token);
      setBusy(false);
      if (r.ok) {
        setDone('Inskicket är tillbakadraget.');
        finish();
      } else setError({ text: errorText(r.error), problems: [] });
    }
  }

  function finish() {
    setAction(null);
    setDocuments(['']);
    setNotes('');
    setShowProblems(false);
    load();
  }

  if (loadError) {
    return (
      <div className="space-y-3">
        <Problems title={loadError} items={[]} />
        <p className="text-sm">
          <a href={`inskick/?nr=${number}`} className={linkClass}>
            Se läget för inskick {number}
          </a>
        </p>
      </div>
    );
  }
  if (!view) return <p className="text-sm text-muted-foreground">Hämtar inskicket …</p>;

  const needsCaptcha = action === 'reply' || action === 'retry';
  const retryAt = view.retryAt ? new Date(view.retryAt) : null;

  return (
    <div className="space-y-6">
      {done && (
        <p
          ref={doneNote}
          tabIndex={-1}
          role="status"
          className="border-l-4 border-foreground/40 bg-muted/40 p-3 text-sm"
        >
          {done}
        </p>
      )}
      <StatusBlock status={view.status} />
      {view.issues.length > 1 && (
        <p className="text-sm text-muted-foreground">
          Inskicket består av ärendena {view.issues.join(', ')}. Läget gäller det senaste.
        </p>
      )}

      {action === null && (
        <div ref={actionButtons} tabIndex={-1} className="flex flex-wrap gap-2">
          {view.actions.reply && (
            <button type="button" className={primaryButton} onClick={() => setAction('reply')}>
              Skicka andra dokument
            </button>
          )}
          {view.actions.retry && (
            <button type="button" className={primaryButton} onClick={() => setAction('retry')}>
              Skicka in igen
            </button>
          )}
          {view.actions.withdraw && (
            <button type="button" className={secondaryButton} onClick={() => setAction('withdraw')}>
              Dra tillbaka inskicket
            </button>
          )}
        </div>
      )}
      {action === null &&
        !view.actions.retry &&
        view.status.state === 'deferred' &&
        view.retriesLeft > 0 &&
        retryAt &&
        retryAt.getTime() > Date.now() && (
          <p className="text-sm">
            Från och med {dateTime.format(retryAt)} kan du skicka in det igen här.
          </p>
        )}
      {action === null && view.actions.reply && (
        <p className="text-sm text-muted-foreground">
          {view.repliesLeft === 1
            ? 'Du kan skicka andra dokument en gång till.'
            : `Du kan skicka andra dokument ${view.repliesLeft} gånger till.`}
        </p>
      )}

      {action === null && (
        <p className="text-sm text-muted-foreground">
          Vill du öppna inskicket igen behöver du svarslänken som du fick när du skickade in. Den
          syns inte i adressfältet här. I den webbläsare som du skickade in från finns inskicket
          också under Dina inskick.
        </p>
      )}
      {action === 'reply' && (
        <section className="space-y-4">
          <h2 ref={actionHeading} tabIndex={-1} className="text-lg font-semibold">
            Skicka andra dokument
          </h2>
          <p className="text-sm">
            Dokumenten blir ett nytt inskick för samma löfte, och det granskas från början. Minst
            ett dokument måste vara nytt jämfört med förra gången. Det nya inskicket blir offentligt
            på samma sätt som det första.
          </p>
          <DocumentList values={documents} onChange={setDocuments} showProblems={showProblems} />
          <NotesField value={notes} onChange={setNotes} />
        </section>
      )}
      {action === 'retry' && (
        <section className="space-y-2">
          <h2 ref={actionHeading} tabIndex={-1} className="text-lg font-semibold">
            Skicka in igen
          </h2>
          <p className="text-sm">
            Vi skickar in samma inskick en gång till och stänger det gamla ärendet.
          </p>
        </section>
      )}
      {action === 'withdraw' && (
        <section className="space-y-2">
          <h2 ref={actionHeading} tabIndex={-1} className="text-lg font-semibold">
            Dra tillbaka inskicket
          </h2>
          <p className="text-sm">
            Vi ersätter texten i ärendet på GitHub med ett meddelande om att inskicket är
            tillbakadraget och stänger ärendet. Det går inte att ångra.
            {view.status.state === 'received' &&
              ' Har granskningen redan börjat kan den ändå leda till ett ändringsförslag.'}
          </p>
          <p className="text-sm">
            Texten försvinner inte överallt. GitHub sparar tidigare versioner av ärendet, och kopior
            som redan har gjorts kan vi inte ta tillbaka. Läs mer på sidan om{' '}
            <a href="integritet/" className={linkClass}>
              integritet
            </a>
            .
          </p>
        </section>
      )}
      {action !== null && (
        <div className="space-y-3">
          {needsCaptcha &&
            (captchaFailed ? (
              <Problems
                title="Säkerhetskontrollen gick inte att ladda. Ladda om sidan och försök igen."
                items={[]}
              />
            ) : (
              <Turnstile
                key={captchaKey}
                siteKey={turnstileSiteKey}
                onToken={setCaptcha}
                onLoadError={() => setCaptchaFailed(true)}
              />
            ))}
          {error && <Problems title={error.text} items={error.problems} />}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={primaryButton}
              disabled={busy || (needsCaptcha && !captcha)}
              onClick={run}
            >
              {busy
                ? 'Skickar …'
                : action === 'withdraw'
                  ? 'Ja, dra tillbaka'
                  : action === 'retry'
                    ? 'Skicka in igen'
                    : 'Skicka in'}
            </button>
            <button
              type="button"
              className={secondaryButton}
              disabled={busy}
              onClick={() => {
                setAction(null);
                setError(null);
              }}
            >
              Avbryt
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function StatusOnly({ number, apiUrl }: { number: number; apiUrl: string }) {
  const api = useMemo(() => createSubmissionApi(apiUrl), [apiUrl]);
  const [status, setStatus] = useState<PublicStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api.status(number).then((r) => {
      if (!live) return;
      if (r.ok) setStatus(r.data);
      else setError(errorText(r.error));
    });
    return () => {
      live = false;
    };
  }, [api, number]);
  if (error) {
    return (
      <div className="space-y-3">
        <Problems title={error} items={[]} />
        <p className="text-sm">
          Sajten visar bara inskick som har skickats via sajten under det senaste året.{' '}
          <a
            href={`${REPO_URL}/issues/${number}`}
            target="_blank"
            rel="noopener noreferrer"
            className={linkClass}
          >
            Se ärende {number} på GitHub
          </a>
          .
        </p>
      </div>
    );
  }
  if (!status) return <p className="text-sm text-muted-foreground">Hämtar läget …</p>;
  return (
    <div className="space-y-4">
      <StatusBlock status={status} />
      <p className="text-sm text-muted-foreground">
        Har du svarslänken från kvittot kan du öppna den i stället. Med den kan du också dra
        tillbaka inskicket. Har du föreslagit ett dokument som avvisades kan du skicka andra
        dokument.
      </p>
    </div>
  );
}

export default function SubmissionStatus({ apiUrl, turnstileSiteKey }: Props) {
  const [target, setTarget] = useState<LinkTarget | null>(null);
  useEffect(() => {
    const read = () => {
      const t = parseInskickLocation(location.hash, location.search);
      // Keep the token in memory only: out of the address bar and this history entry before any
      // other script (Turnstile) loads. On the submitting device the list in localStorage has it.
      if (location.hash) history.replaceState(null, '', location.pathname + location.search);
      setTarget(t);
    };
    read();
    window.addEventListener('hashchange', read);
    window.addEventListener('popstate', read);
    return () => {
      window.removeEventListener('hashchange', read);
      window.removeEventListener('popstate', read);
    };
  }, []);

  if (!target) return <p className="text-sm text-muted-foreground">Laddar …</p>;
  return (
    <div className="space-y-6">
      {target.kind === 'reply' && (
        <ReplyView
          key={`${target.number}.${target.token}`}
          token={target.token}
          number={target.number}
          apiUrl={apiUrl}
          turnstileSiteKey={turnstileSiteKey}
        />
      )}
      {target.kind === 'status' && (
        <StatusOnly key={target.number} number={target.number} apiUrl={apiUrl} />
      )}
      {target.kind === 'list' && (
        <SavedList
          onOpen={(s) =>
            setTarget(
              s.token
                ? { kind: 'reply', number: s.number, token: s.token }
                : { kind: 'status', number: s.number },
            )
          }
          onLookup={(n) => {
            // Absolute: a relative URL would resolve against <base href> to the start page.
            history.pushState(null, '', `${location.pathname}?nr=${n}`);
            setTarget({ kind: 'status', number: n });
          }}
        />
      )}
      {target.kind !== 'list' && (
        <p className="text-sm">
          <button
            type="button"
            className={linkClass}
            onClick={() => {
              history.replaceState(null, '', location.pathname);
              setTarget({ kind: 'list' });
            }}
          >
            Alla dina inskick
          </button>
        </p>
      )}
    </div>
  );
}
