import { useCallback, useEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';

import { chatGptHostPermissions } from '../../src/shared/chatgpt-endpoints';
import { sendToBackground, type ChatGptStatus } from '../../src/shared/messages';

const POLL_MS = 1_000;

export function defaultChatGptModel(models: string[]): string {
  return models.find((m) => /mini/i.test(m)) ?? models[0] ?? '';
}

interface Props {
  /** Persists the current settings (engine = ChatGPT) before signing in. */
  persist: () => Promise<void>;
  /** Called once signed in with plan usage: load models, pick a default. */
  onReady: () => void;
  /** Extra rows (model choices), shown once signed in. */
  children: React.ReactNode;
}

export function ChatGptPanel({ persist, onReady, children }: Props) {
  const [status, setStatus] = useState<ChatGptStatus | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const wasReady = useRef(false);

  const refresh = useCallback(
    () => sendToBackground<'chatgpt/status'>({ type: 'chatgpt/status' }).then(setStatus, () => {}),
    [],
  );

  // Initial state, and again whenever the user comes back to this tab.
  useEffect(() => {
    const load = () => void refresh();
    const timer = setTimeout(load, 0);
    const onVisible = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  // While the authorization tab is open, follow the background's progress.
  useEffect(() => {
    if (status?.state !== 'pending') return;
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [status?.state, refresh]);

  const ready = status?.state === 'signed-in' && status.planUsage;
  useEffect(() => {
    if (ready && !wasReady.current) onReady();
    wasReady.current = ready;
  }, [ready, onReady]);

  const signIn = async (consent = false) => {
    setMessage(null);
    setBusy(true);
    try {
      // Must be the first await of the click (permission prompts need the user gesture).
      const granted = await browser.permissions
        .request({ origins: chatGptHostPermissions() })
        .catch(() => false);
      if (!granted) {
        setMessage('Allow access to OpenAI and the local callback address (127.0.0.1) to sign in.');
        return;
      }
      await persist();
      const result = await sendToBackground<'chatgpt/sign-in'>({
        type: 'chatgpt/sign-in',
        ...(consent ? { consent } : {}),
      });
      if (!result.ok) setMessage(result.message);
      await refresh();
    } catch {
      setMessage('Could not start signing in. Reload this page and try again.');
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    setMessage(null);
    setBusy(true);
    try {
      await sendToBackground<'chatgpt/sign-out'>({ type: 'chatgpt/sign-out' });
      await refresh();
    } catch {
      setMessage('Could not sign out. Reload this page and try again.');
    } finally {
      setBusy(false);
    }
  };

  const signedIn = status?.state === 'signed-in';
  const email = signedIn ? status.email : undefined;

  let subtitle = 'Sign in to use your ChatGPT Plus or Pro allowance.';
  let subtitleState: 'error' | undefined;
  if (status?.state === 'pending') subtitle = 'Finish signing in on the tab that just opened.';
  if (status?.state === 'signed-out' && status.problem) {
    subtitle = status.problem;
    subtitleState = 'error';
  }
  if (signedIn) {
    subtitle = status.planUsage
      ? 'Signed in'
      : 'Authorize Interlyn to use your subscription allowance.';
    if (!status.planUsage) subtitleState = 'error';
  }
  if (message) {
    subtitle = message;
    subtitleState = 'error';
  }

  return (
    <>
      <div className="group" data-testid="chatgpt-panel">
        <div className="row account">
          <span className="avatar" {...(email ? {} : { 'data-empty': '' })}>
            {email ? email[0] : ''}
          </span>
          <span className="row-text">
            <span className="row-title" data-testid={signedIn ? 'chatgpt-signed-in' : undefined}>
              {email ?? (signedIn ? 'ChatGPT' : 'Signed out')}
            </span>
            <span className="row-subtitle" data-state={subtitleState}>
              {subtitle}
            </span>
          </span>
          {status?.state === 'signed-out' && (
            <button
              type="button"
              className="btn btn-primary"
              data-testid="chatgpt-sign-in"
              data-oai-siwc-button=""
              disabled={busy}
              onClick={() => void signIn()}
            >
              Continue with ChatGPT
            </button>
          )}
          {status?.state === 'pending' && (
            <button
              type="button"
              className="btn"
              data-testid="chatgpt-pending"
              disabled={busy}
              onClick={() => void signIn()}
            >
              Reopen sign-in tab
            </button>
          )}
          {signedIn && !status.planUsage && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => void signIn(true)}
            >
              Authorize again
            </button>
          )}
          {signedIn && (
            <button
              type="button"
              className="btn"
              data-testid="chatgpt-sign-out"
              disabled={busy}
              onClick={() => void signOut()}
            >
              Sign out
            </button>
          )}
        </div>
        {ready && children}
      </div>
      <p className="footnote">
        Eligible requests use your ChatGPT plan allowance. You can manage Interlyn's access and
        usage limit in ChatGPT settings.{' '}
        <a
          href="https://help.openai.com/en/articles/20001410-sign-in-with-chatgpt"
          target="_blank"
          rel="noreferrer"
        >
          Learn more
        </a>
      </p>
    </>
  );
}
