import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { PromiseFormData } from '@/lib/submission-form-data';
import {
  createSubmissionApi,
  documentProblem,
  errorText,
  isClosedError,
  MAX_QUOTE_LENGTH,
  MIN_QUOTE_LENGTH,
  quoteLength,
  replyLink,
  savedStore,
  statusLink,
  withSaved,
  type SubmitBody,
} from '@/lib/web-submission';
import Turnstile from './Turnstile';
import {
  copyText,
  DocumentList,
  Field,
  inputClass,
  linkClass,
  NotesField,
  primaryButton,
  Problems,
  secondaryButton,
} from './fields';

type Mode =
  | { kind: 'evidence'; promiseId: string; promiseTitle: string }
  | { kind: 'promise'; data: PromiseFormData };

interface Props {
  mode: Mode;
  apiUrl: string;
  turnstileSiteKey: string;
  /** The GitHub Issue Form, prefilled the same way, for when the Worker is closed. */
  githubUrl: string;
  methodUrl: string;
}

type Step = 'fill' | 'check' | 'sent';

interface Receipt {
  number: number;
  issueUrl: string;
  token: string | null;
}

function GithubFallback({ githubUrl }: { githubUrl: string }) {
  return (
    <p className="text-sm">
      Det går inte att skicka in via sajten just nu. Har du ett GitHub-konto kan du{' '}
      <a href={githubUrl} target="_blank" rel="noopener noreferrer" className={linkClass}>
        skicka in på GitHub
      </a>{' '}
      i stället.
    </p>
  );
}

export default function SubmissionForm({
  mode,
  apiUrl,
  turnstileSiteKey,
  githubUrl,
  methodUrl,
}: Props) {
  const api = useMemo(() => createSubmissionApi(apiUrl), [apiUrl]);
  const id = useId();
  const [open, setOpen] = useState<boolean | null>(null);
  const [step, setStep] = useState<Step>('fill');
  const [documents, setDocuments] = useState<string[]>(['']);
  const [party, setParty] = useState('');
  const [sourceId, setSourceId] = useState('');
  const [quote, setQuote] = useState('');
  const [notes, setNotes] = useState('');
  const [showProblems, setShowProblems] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [captchaKey, setCaptchaKey] = useState(0);
  const [captchaFailed, setCaptchaFailed] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<{ text: string; problems: string[] } | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [copied, setCopied] = useState(false);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const firstStep = useRef(true);

  // Move focus to the new step: the button that was pressed has just been unmounted.
  useEffect(() => {
    if (firstStep.current) {
      firstStep.current = false;
      return;
    }
    if (step === 'fill')
      formRef.current?.querySelector<HTMLElement>('input, select, textarea')?.focus();
    else stepHeading.current?.focus();
  }, [step]);

  // A party page links here as /skicka-in/?parti=<code>.
  useEffect(() => {
    if (mode.kind !== 'promise') return;
    const wanted = new URLSearchParams(location.search).get('parti')?.toUpperCase();
    if (wanted && mode.data.parties.some((p) => p.value === wanted)) setParty(wanted);
  }, [mode]);

  useEffect(() => {
    let live = true;
    api.health().then((ok) => live && setOpen(ok));
    return () => {
      live = false;
    };
  }, [api]);

  const filledDocs = documents.map((d) => d.trim()).filter((d) => d !== '');
  const qLen = quoteLength(quote);
  const fillProblems: string[] = [];
  if (mode.kind === 'evidence') {
    if (filledDocs.length === 0) fillProblems.push('Ange minst ett dokument.');
    if (filledDocs.some((d) => documentProblem(d))) {
      fillProblems.push('Rätta dokumenten som är markerade ovan.');
    }
  } else {
    if (!party) fillProblems.push('Välj ett parti.');
    if (!sourceId) fillProblems.push('Välj en källa.');
    if (qLen < MIN_QUOTE_LENGTH) {
      fillProblems.push(
        `Citatet behöver vara minst ${MIN_QUOTE_LENGTH.toLocaleString('sv-SE')} tecken.`,
      );
    } else if (qLen > MAX_QUOTE_LENGTH) {
      fillProblems.push(
        `Citatet får vara högst ${MAX_QUOTE_LENGTH.toLocaleString('sv-SE')} tecken.`,
      );
    }
  }

  const sources = useMemo(() => {
    if (mode.kind !== 'promise') return [];
    // The party's own sources first; every source of the term stays selectable.
    const all = mode.data.sources;
    if (!party) return all;
    return [
      ...all.filter((s) => s.parties.includes(party)),
      ...all.filter((s) => !s.parties.includes(party)),
    ];
  }, [mode, party]);

  function body(): SubmitBody {
    const trimmedNotes = notes.trim() === '' ? undefined : notes;
    return mode.kind === 'evidence'
      ? { type: 'evidence', promiseId: mode.promiseId, documents: filledDocs, notes: trimmedNotes }
      : { type: 'promise', party, sourceId, quote, notes: trimmedNotes };
  }

  function toCheck(e: React.FormEvent) {
    e.preventDefault();
    setShowProblems(true);
    if (fillProblems.length > 0) return;
    setError(null);
    setStep('check');
  }

  async function send() {
    if (!captcha || !confirmed || sending) return;
    setSending(true);
    setError(null);
    const r = await api.submit(body(), captcha);
    setSending(false);
    if (r.ok) {
      setReceipt(r.data);
      savedStore.write(
        withSaved(savedStore.read(), {
          number: r.data.number,
          token: r.data.token,
          sent: new Date().toISOString().slice(0, 10),
        }),
      );
      setStep('sent');
      return;
    }
    if (isClosedError(r.error)) {
      setOpen(false);
      return;
    }
    // Every answer but `invalid` has used the token up (worker/README.md, "Errors").
    if (r.error !== 'invalid') {
      setCaptcha(null);
      setCaptchaKey((k) => k + 1);
    }
    setError({ text: errorText(r.error), problems: r.error === 'invalid' ? r.problems : [] });
  }

  if (open === false) return <GithubFallback githubUrl={githubUrl} />;
  if (open === null) {
    return <p className="text-sm text-muted-foreground">Formuläret laddas …</p>;
  }

  if (step === 'sent' && receipt) {
    const origin = window.location.origin;
    const link = receipt.token
      ? replyLink(origin, receipt.number, receipt.token)
      : statusLink(origin, receipt.number);
    return (
      <div className="space-y-3" role="status">
        <h3 ref={stepHeading} tabIndex={-1} className="text-lg font-semibold">
          Tack! Vi har tagit emot inskick nummer {receipt.number}.
        </h3>
        <p className="text-sm">
          Granskningen brukar ta några minuter. Godkänns inskicket blir det ett ändringsförslag.
          Ändringen syns på sajten först när förslaget har publicerats.
        </p>
        {receipt.token ? (
          <p className="text-sm">
            {mode.kind === 'evidence'
              ? 'Spara länken nedan. Med den kan du följa inskicket, skicka andra dokument om det avvisas och dra tillbaka det.'
              : 'Spara länken nedan. Med den kan du följa inskicket och dra tillbaka det.'}{' '}
            Den som har länken kan göra samma sak, så dela den inte. Vi kan inte skicka den till dig
            igen.
          </p>
        ) : (
          <p className="text-sm">
            Spara länken nedan om du vill följa inskicket från en annan enhet.
          </p>
        )}
        <label htmlFor={`${id}-link`} className="sr-only">
          Länk till inskicket
        </label>
        <input
          id={`${id}-link`}
          readOnly
          value={link}
          onFocus={(e) => e.target.select()}
          className={inputClass.replace('text-base', 'font-mono text-xs')}
        />
        <div className="flex flex-wrap gap-2">
          <a href={link} className={primaryButton}>
            Följ inskicket
          </a>
          <button
            type="button"
            className={secondaryButton}
            onClick={async () => setCopied(await copyText(link))}
          >
            Kopiera länken
          </button>
        </div>
        <p aria-live="polite" className="text-xs text-muted-foreground">
          {copied ? 'Länken är kopierad.' : ''}
        </p>
        <p className="text-xs text-muted-foreground">
          Länken finns också sparad i den här webbläsaren, under Dina inskick på{' '}
          <a href="inskick/" className={linkClass}>
            sidan för inskick
          </a>
          .
        </p>
      </div>
    );
  }

  if (step === 'check') {
    const b = body();
    const sourceLabel =
      mode.kind === 'promise' ? mode.data.sources.find((s) => s.value === sourceId)?.label : '';
    const partyLabel =
      mode.kind === 'promise' ? mode.data.parties.find((p) => p.value === party)?.label : '';
    return (
      <div className="space-y-4">
        <h3 ref={stepHeading} tabIndex={-1} className="text-lg font-semibold">
          Kontrollera ditt inskick
        </h3>
        <p className="text-sm">Så här kommer inskicket att visas offentligt.</p>
        <dl className="space-y-2 border-l-4 border-foreground/40 pl-4 text-sm [overflow-wrap:anywhere]">
          {mode.kind === 'evidence' ? (
            <>
              <dt className="font-medium">Löfte</dt>
              <dd>{mode.promiseTitle}</dd>
              <dt className="font-medium">Dokument</dt>
              <dd>
                <ul className="list-disc pl-5">
                  {b.type === 'evidence' && b.documents.map((d, i) => <li key={i}>{d}</li>)}
                </ul>
              </dd>
            </>
          ) : (
            <>
              <dt className="font-medium">Parti</dt>
              <dd>{partyLabel}</dd>
              <dt className="font-medium">Källa</dt>
              <dd>{sourceLabel}</dd>
              <dt className="font-medium">Citat</dt>
              <dd>{quote.trim()}</dd>
            </>
          )}
          {b.notes && (
            <>
              <dt className="font-medium">Övrigt</dt>
              <dd>{b.notes.trim()}</dd>
            </>
          )}
        </dl>
        <label className="flex gap-2 text-sm">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
            className="mt-1 h-4 w-4 shrink-0"
          />
          <span>
            Jag förstår att inskicket blir offentligt, att en AI granskar det automatiskt och att
            det kan leda till en ändring på sajten.
          </span>
        </label>
        {captchaFailed ? (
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
        )}
        {error && <Problems title={error.text} items={error.problems} />}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={primaryButton}
            disabled={!confirmed || !captcha || sending}
            onClick={send}
          >
            {sending ? 'Skickar …' : 'Skicka in'}
          </button>
          <button
            type="button"
            className={secondaryButton}
            disabled={sending}
            onClick={() => setStep('fill')}
          >
            Ändra
          </button>
        </div>
      </div>
    );
  }

  return (
    <form ref={formRef} onSubmit={toCheck} noValidate className="space-y-4">
      {mode.kind === 'evidence' ? (
        <DocumentList values={documents} onChange={setDocuments} showProblems={showProblems} />
      ) : (
        <>
          <Field label="Parti" htmlFor={`${id}-party`}>
            <select
              id={`${id}-party`}
              value={party}
              aria-invalid={showProblems && !party ? true : undefined}
              onChange={(e) => setParty(e.target.value)}
              className={inputClass}
            >
              <option value="">Välj parti</option>
              {mode.data.parties.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Källa"
            htmlFor={`${id}-source`}
            help="Välj den överenskommelse eller det valmanifest där löftet står. Vi tar bara emot löften ur källor som redan finns på sajten."
          >
            <select
              id={`${id}-source`}
              value={sourceId}
              aria-invalid={showProblems && !sourceId ? true : undefined}
              aria-describedby={`${id}-source-help`}
              onChange={(e) => setSourceId(e.target.value)}
              className={inputClass}
            >
              <option value="">Välj källa</option>
              {sources.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Citat"
            htmlFor={`${id}-quote`}
            help="Kopiera citatet ordagrant ur källan. Vi kontrollerar att exakt den texten finns där."
          >
            <textarea
              id={`${id}-quote`}
              value={quote}
              aria-invalid={
                showProblems && (qLen < MIN_QUOTE_LENGTH || qLen > MAX_QUOTE_LENGTH)
                  ? true
                  : undefined
              }
              rows={6}
              aria-describedby={`${id}-quote-help`}
              onChange={(e) => setQuote(e.target.value)}
              className={inputClass}
            />
            <p className="text-right text-xs text-muted-foreground">
              {qLen.toLocaleString('sv-SE')} tecken, minst{' '}
              {MIN_QUOTE_LENGTH.toLocaleString('sv-SE')} och högst{' '}
              {MAX_QUOTE_LENGTH.toLocaleString('sv-SE')}
            </p>
          </Field>
        </>
      )}
      <NotesField value={notes} onChange={setNotes} />
      {showProblems && fillProblems.length > 0 && (
        <Problems title="Det här behöver du rätta:" items={fillProblems} />
      )}
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className={primaryButton}>
          Gå vidare
        </button>
        <a href={methodUrl} className={`text-sm ${linkClass}`}>
          Så går det till
        </a>
      </div>
    </form>
  );
}
