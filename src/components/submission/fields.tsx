import { useId, type ReactNode } from 'react';
import { documentProblem, MAX_DOCUMENTS, MAX_NOTES_LENGTH } from '@/lib/web-submission';

export const inputClass =
  'w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';
export const primaryButton =
  'inline-flex min-h-11 items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';
export const secondaryButton =
  'inline-flex min-h-11 items-center justify-center rounded-md border-2 border-foreground px-4 text-sm font-medium hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';
export const linkClass = 'underline underline-offset-2 hover:text-foreground';

export function Field({
  label,
  help,
  htmlFor,
  children,
}: {
  label: string;
  help?: ReactNode;
  htmlFor?: string;
  children: ReactNode;
}) {
  const helpId = htmlFor ? `${htmlFor}-help` : undefined;
  return (
    <div className="space-y-1">
      <label htmlFor={htmlFor} className="block text-sm font-medium">
        {label}
      </label>
      {help && (
        <p id={helpId} className="text-xs text-muted-foreground">
          {help}
        </p>
      )}
      {children}
    </div>
  );
}

/** One input per document, 1 to 5 of them (docs/design/submission-flow.md, "Form fields"). */
export function DocumentList({
  values,
  onChange,
  showProblems,
}: {
  values: string[];
  onChange: (next: string[]) => void;
  showProblems: boolean;
}) {
  const id = useId();
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">Dokument från riksdagen</legend>
      <p id={`${id}-help`} className="text-xs text-muted-foreground">
        Klistra in en länk från riksdagen.se eller ett dokument-id, till exempel HB03167. Som belägg
        kan du skicka in kommittédirektiv, utredningar (SOU och Ds), propositioner och betänkanden.
        Motioner, skrivelser och lagar går inte att skicka in.
      </p>
      {values.map((value, i) => {
        const problem = showProblems || value.length > 8 ? documentProblem(value) : null;
        const inputId = `${id}-${i}`;
        return (
          <div key={i} className="space-y-1">
            <div className="flex gap-2">
              <label htmlFor={inputId} className="sr-only">
                Dokument {i + 1}
              </label>
              <input
                id={inputId}
                type="text"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                value={value}
                maxLength={500}
                aria-describedby={`${id}-help${problem ? ` ${inputId}-problem` : ''}`}
                aria-invalid={problem ? true : undefined}
                onChange={(e) => onChange(values.map((v, j) => (j === i ? e.target.value : v)))}
                className={inputClass}
              />
              {values.length > 1 && (
                <button
                  type="button"
                  onClick={() => onChange(values.filter((_, j) => j !== i))}
                  className="shrink-0 px-2 text-sm text-muted-foreground underline underline-offset-2 hover:text-foreground"
                >
                  Ta bort<span className="sr-only"> dokument {i + 1}</span>
                </button>
              )}
            </div>
            {problem && (
              <p id={`${inputId}-problem`} className="border-l-2 border-destructive pl-2 text-xs">
                {problem}
              </p>
            )}
          </div>
        );
      })}
      {values.length < MAX_DOCUMENTS && (
        <button
          type="button"
          onClick={() => onChange([...values, ''])}
          className="text-sm underline underline-offset-2 hover:text-foreground"
        >
          Lägg till ett dokument
        </button>
      )}
    </fieldset>
  );
}

export function NotesField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const id = useId();
  return (
    <Field
      label="Övrigt (valfritt)"
      htmlFor={id}
      help="Texten visas offentligt men läses bara av människor, inte av AI:n. Skriv inga personuppgifter här."
    >
      <textarea
        id={id}
        value={value}
        maxLength={MAX_NOTES_LENGTH}
        rows={3}
        aria-describedby={`${id}-help`}
        onChange={(e) => onChange(e.target.value)}
        className={inputClass}
      />
      <p className="text-right text-xs text-muted-foreground">
        {value.length} av {MAX_NOTES_LENGTH} tecken
      </p>
    </Field>
  );
}

export function Problems({ title, items }: { title: string; items: string[] }) {
  return (
    <div role="alert" className="border-l-4 border-destructive bg-muted/40 p-3 text-sm">
      <p>{title}</p>
      {items.length > 0 && (
        <ul className="mt-1 list-disc space-y-1 pl-5">
          {items.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Copies `text`; returns false when the browser refuses (the link stays visible to copy by hand). */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
