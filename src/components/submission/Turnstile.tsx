import { useEffect, useRef } from 'react';

/** Cloudflare's Turnstile script, loaded once and only when a widget is shown. */
const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

interface TurnstileApi {
  render(el: HTMLElement, opts: Record<string, unknown>): string;
  remove(id: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<TurnstileApi> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT_URL;
    script.async = true;
    script.referrerPolicy = 'no-referrer';
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error()));
    script.onerror = () => {
      loading = null;
      reject(new Error('turnstile'));
    };
    document.head.appendChild(script);
  });
  return loading;
}

interface Props {
  siteKey: string;
  /** Called with a fresh token, or null when it expired or the check failed. */
  onToken: (token: string | null) => void;
  onLoadError: () => void;
}

/**
 * The security check (docs/design/submission-flow.md, section 4.3). Give it a new `key` to get a
 * new token: every answer from the Worker except `invalid` has used the old one up.
 */
export default function Turnstile({ siteKey, onToken, onLoadError }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const callbacks = useRef({ onToken, onLoadError });
  callbacks.current = { onToken, onLoadError };

  useEffect(() => {
    let id: string | null = null;
    let cancelled = false;
    loadTurnstile().then(
      (api) => {
        if (cancelled || !box.current) return;
        id = api.render(box.current, {
          sitekey: siteKey,
          action: 'submit',
          language: 'sv',
          // The normal widget is 300 px wide, too wide for a 320 px phone with page margins.
          size: box.current.clientWidth < 300 ? 'compact' : 'normal',
          callback: (token: string) => callbacks.current.onToken(token),
          'expired-callback': () => callbacks.current.onToken(null),
          'error-callback': () => callbacks.current.onToken(null),
        });
      },
      () => !cancelled && callbacks.current.onLoadError(),
    );
    return () => {
      cancelled = true;
      if (id && window.turnstile) window.turnstile.remove(id);
      callbacks.current.onToken(null);
    };
  }, [siteKey]);

  return <div ref={box} className="overflow-hidden" />;
}
