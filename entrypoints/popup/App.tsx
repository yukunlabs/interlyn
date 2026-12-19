import { useEffect, useRef, useState, type ReactNode } from 'react';
import { browser } from 'wxt/browser';

import {
  sendToBackground,
  type EngineSummary,
  type SiteRule,
  type WorkerStatus,
} from '../../src/shared/messages';
import { isNewer } from '../../src/core/version';
import { database } from '../../src/storage/db';
import { ENGINE_LABELS } from '../../src/ui/engines';
import { Logo } from '../../src/ui/Logo';
import { openVocabulary } from '../../src/ui/open-vocabulary';
import { useShortcuts } from '../../src/ui/shortcuts';

type Check<T> =
  { state: 'pending' } | { state: 'ok'; value: T } | { state: 'error'; message: string };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function activeTab(): Promise<{ id?: number; url?: string } | undefined> {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  return tab;
}

/** `https://site/*` for the page, or null for pages a split view can't use. */
function originPattern(url: string | undefined): string | null {
  if (!url || !/^https?:\/\//.test(url)) return null;
  return `${new URL(url).origin}/*`;
}

const compactTokens = new Intl.NumberFormat('en', {
  notation: 'compact',
  maximumFractionDigits: 1,
});

/** Today's usage in everyday words; the exact token counts are in the tooltip. */
function usageText(usage: { page: number; today: number; limit: number }): string {
  if (usage.limit > 0)
    return `${Math.min(100, Math.round((usage.today / usage.limit) * 100))}% of daily limit`;
  const count =
    usage.today < 10_000 ? usage.today.toLocaleString('en') : compactTokens.format(usage.today);
  return `${count} ${usage.today === 1 ? 'token' : 'tokens'} today`;
}

function GearIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path
        fill="currentColor"
        d="M6.9 1.3a.7.7 0 0 1 .7-.6h.8a.7.7 0 0 1 .7.6l.2 1.3c.4.1.8.3 1.1.5l1.1-.8a.7.7 0 0 1 .9.1l.6.6a.7.7 0 0 1 .1.9l-.8 1.1c.2.3.4.7.5 1.1l1.3.2a.7.7 0 0 1 .6.7v.8a.7.7 0 0 1-.6.7l-1.3.2c-.1.4-.3.8-.5 1.1l.8 1.1a.7.7 0 0 1-.1.9l-.6.6a.7.7 0 0 1-.9.1l-1.1-.8c-.3.2-.7.4-1.1.5l-.2 1.3a.7.7 0 0 1-.7.6h-.8a.7.7 0 0 1-.7-.6l-.2-1.3a4.6 4.6 0 0 1-1.1-.5l-1.1.8a.7.7 0 0 1-.9-.1l-.6-.6a.7.7 0 0 1-.1-.9l.8-1.1a4.6 4.6 0 0 1-.5-1.1l-1.3-.2a.7.7 0 0 1-.6-.7v-.8a.7.7 0 0 1 .6-.7l1.3-.2c.1-.4.3-.8.5-1.1l-.8-1.1a.7.7 0 0 1 .1-.9l.6-.6a.7.7 0 0 1 .9-.1l1.1.8c.3-.2.7-.4 1.1-.5ZM8 10.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4Z"
      />
    </svg>
  );
}

function InlineIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" fill="currentColor">
      <rect x="2" y="2.5" width="14" height="2" rx="1" />
      <rect x="2" y="5.5" width="9" height="2" rx="1" opacity="0.5" />
      <rect x="2" y="10.5" width="14" height="2" rx="1" />
      <rect x="2" y="13.5" width="9" height="2" rx="1" opacity="0.5" />
    </svg>
  );
}

function SplitIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" fill="currentColor">
      <rect x="1.5" y="3" width="6" height="2" rx="1" />
      <rect x="1.5" y="7" width="6" height="2" rx="1" />
      <rect x="1.5" y="11" width="4" height="2" rx="1" />
      <rect x="8.4" y="1.5" width="1.2" height="15" rx="0.6" opacity="0.35" />
      <rect x="10.5" y="3" width="6" height="2" rx="1" opacity="0.5" />
      <rect x="10.5" y="7" width="6" height="2" rx="1" opacity="0.5" />
      <rect x="10.5" y="11" width="4" height="2" rx="1" opacity="0.5" />
    </svg>
  );
}

/** A mode, Control Center style: its icon turns accent-blue while it is on. */
function ModeTile(props: {
  testId: string;
  icon: ReactNode;
  title: string;
  caption: string;
  on: boolean;
  /** What a click does now (the accessible name). */
  action: string;
  shortcut?: string | undefined;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="tile"
      data-testid={props.testId}
      aria-pressed={props.on}
      aria-label={props.action}
      title={props.shortcut ? `${props.action} (${props.shortcut})` : props.action}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      <span className="tile-icon">{props.icon}</span>
      <span className="tile-title">{props.title}</span>
      <span className="tile-caption">{props.caption}</span>
      {props.shortcut && <kbd>{props.shortcut}</kbd>}
    </button>
  );
}

export function App() {
  const [worker, setWorker] = useState<Check<WorkerStatus>>({ state: 'pending' });
  const [tabId, setTabId] = useState<number | undefined>();
  const [tabUrl, setTabUrl] = useState<string | undefined>();
  const [translating, setTranslating] = useState<boolean | undefined>();
  const [split, setSplit] = useState(false);
  const [host, setHost] = useState('');
  const [siteRule, setSiteRule] = useState<SiteRule>('none');
  const [usage, setUsage] = useState<{ page: number; today: number; limit: number } | null>(null);
  const [learning, setLearning] = useState(false);
  const learningEdit = useRef(0);
  const [update, setUpdate] = useState<{ latest: string; url: string } | null>(null);
  const [engine, setEngine] = useState<EngineSummary | undefined>();
  const [jobError, setJobError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const shortcuts = useShortcuts();
  const [busy, setBusy] = useState(false);
  const [wordCount, setWordCount] = useState<number | null>(null);
  const [error, setError] = useState<string | undefined>();

  useEffect(() => {
    let active = true;
    sendToBackground<'worker/status'>({ type: 'worker/status' }).then(
      (value) => active && setWorker({ state: 'ok', value }),
      (e: unknown) => active && setWorker({ state: 'error', message: errorText(e) }),
    );
    void database()
      .vocabulary.count()
      .then(
        (n) => active && setWordCount(n),
        () => {},
      );
    void sendToBackground<'settings/learning-mode'>({ type: 'settings/learning-mode' }).then(
      (on) => active && !learningEdit.current && typeof on === 'boolean' && setLearning(on),
      () => {},
    );
    void browser.storage.local.get('update').then((stored) => {
      if (!active) return;
      const found = stored.update as { latest?: unknown; url?: unknown } | undefined;
      const current = browser.runtime.getManifest().version;
      if (typeof found?.latest !== 'string' || typeof found.url !== 'string') return;
      // It may have been installed since the last check.
      if (isNewer(found.latest, current)) setUpdate({ latest: found.latest, url: found.url });
    });
    void activeTab().then(async (tab) => {
      const id = tab?.id;
      if (!active || id === undefined) return;
      setTabId(id);
      setTabUrl(tab?.url);
      const state = await sendToBackground<'tab/state'>({ type: 'tab/state', tabId: id }).catch(
        (e: unknown) => {
          if (active) setError(`Couldn’t read the page status. ${errorText(e)}`);
          return null;
        },
      );
      if (!active || !state) return;
      setTranslating(state.translating);
      setSplit(state.split);
      setHost(state.host);
      setSiteRule(state.siteRule);
      void sendToBackground<'usage/summary'>({ type: 'usage/summary', tabId: id }).then(
        (summary) => active && setUsage(summary),
        () => {},
      );
      setEngine(state.engine);
      setJobError(state.error);
      setNote(state.note);
    });
    return () => {
      active = false;
    };
  }, []);

  const toggle = async () => {
    if (tabId === undefined) return;
    setBusy(true);
    setError(undefined);
    setJobError(null);
    setNote(null);
    try {
      const result = await sendToBackground<'tab/toggle'>({ type: 'tab/toggle', tabId });
      if (result.ok) setTranslating(result.translating);
      else if (result.reason === 'not_configured') setError(result.message);
      else setError(`Couldn’t translate this page. ${result.message}`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  /** Split view: the copy is a new tab, so the site's host permission is needed (asked here). */
  const toggleSplit = async () => {
    if (tabId === undefined) return;
    setError(undefined);
    setJobError(null);
    setNote(null);
    if (!split) {
      const origin = originPattern(tabUrl);
      if (!origin) {
        setError('Open an HTTP or HTTPS page to use side-by-side view.');
        return;
      }
      // First await of the click: the permission prompt needs the user gesture.
      const granted = await browser.permissions.request({ origins: [origin] }).catch(() => false);
      if (!granted) {
        setError('Allow access to this site to open its translation in a second tab.');
        return;
      }
    }
    setBusy(true);
    try {
      const result = await sendToBackground<'split/toggle'>({ type: 'split/toggle', tabId });
      if (result.ok) {
        setSplit(result.split);
        if (result.split) setTranslating(false);
        window.close();
      } else {
        setError(result.message);
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  // Ask for site access from the click that enables automatic translation.
  const changeSiteRule = async (rule: SiteRule) => {
    if (tabId === undefined) return;
    setError(undefined);
    if (rule === 'always') {
      const origin = originPattern(tabUrl);
      const granted =
        !!origin && (await browser.permissions.request({ origins: [origin] }).catch(() => false));
      if (!granted) {
        setError('Allow access to this site to translate it automatically.');
        return;
      }
    }
    const result = await sendToBackground<'site/set-rule'>({
      type: 'site/set-rule',
      tabId,
      rule,
    }).catch((e: unknown) => ({ ok: false as const, message: errorText(e) }));
    setJobError(null);
    setNote(null);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setSiteRule(rule);
    setTranslating(result.translating);
    if (rule === 'never') setSplit(false);
    if (result.message) setError(`Couldn’t translate this page. ${result.message}`);
  };

  const toggleLearning = async (on: boolean) => {
    const edit = ++learningEdit.current;
    setError(undefined);
    setLearning(on);
    try {
      const saved = await sendToBackground<'settings/learning-mode'>({
        type: 'settings/learning-mode',
        enabled: on,
      });
      if (saved !== on) throw new Error('Couldn’t save learning mode.');
    } catch {
      if (edit === learningEdit.current) {
        setLearning(!on);
        setError('Couldn’t save learning mode. Try again.');
      }
    }
  };

  const openSettings = () => void browser.runtime.openOptionsPage().then(() => window.close());
  const unconfigured = engine !== undefined && !engine.configured;

  return (
    <main className="popup" data-worker={worker.state}>
      <header className="popup-header">
        <Logo size={28} />
        <span className="popup-heading">
          <span className="popup-title">Interlyn</span>
          {host && <span className="popup-host">{host}</span>}
        </span>
        <button
          type="button"
          className="icon-btn"
          title="Settings"
          aria-label="Settings"
          data-testid="open-settings"
          onClick={openSettings}
        >
          <GearIcon />
        </button>
      </header>

      <div className="tiles">
        <ModeTile
          testId="toggle"
          icon={<InlineIcon />}
          title="Inline"
          caption={
            split ? 'Side by side is on' : translating ? 'Show original' : 'Below paragraphs'
          }
          on={!!translating && !split}
          action={translating ? 'Show original' : 'Translate this page'}
          shortcut={shortcuts.toggle}
          disabled={
            busy ||
            split ||
            tabId === undefined ||
            translating === undefined ||
            (unconfigured && !translating)
          }
          onClick={() => void toggle()}
        />
        <ModeTile
          testId="split-toggle"
          icon={<SplitIcon />}
          title="Side by side"
          caption={split ? 'Click to close' : 'Original on the left'}
          on={split}
          action={split ? 'Close side-by-side view' : 'Open side-by-side view'}
          shortcut={shortcuts.split}
          disabled={busy || tabId === undefined || (unconfigured && !split)}
          onClick={() => void toggleSplit()}
        />
      </div>

      {unconfigured && (
        <p className="callout" data-testid="engine-problem">
          <span>{engine.problem}</span>
          <button type="button" className="btn-link" onClick={openSettings}>
            Open settings
          </button>
        </p>
      )}
      {jobError && (
        <p className="callout" data-state="error" data-testid="job-error">
          {jobError}
        </p>
      )}
      {note && !jobError && (
        <p className="callout" data-testid="note">
          {note}
        </p>
      )}
      {error && (
        <p className="callout" data-state="error" data-testid="toggle-error">
          {error}
        </p>
      )}
      {worker.state === 'error' && (
        <p className="callout" data-state="error" data-testid="worker-status">
          Interlyn isn’t responding. Reload it on Chrome’s Extensions page.
        </p>
      )}

      <div className="group">
        <label className="row">
          <span className="row-text">
            <span className="row-title">
              Learning mode{shortcuts.learn && <kbd className="inline-kbd">{shortcuts.learn}</kbd>}
            </span>
            <span className="row-subtitle">Hover to reveal translations</span>
          </span>
          <input
            type="checkbox"
            className="switch"
            data-testid="learning"
            checked={learning}
            onChange={(e) => void toggleLearning(e.target.checked)}
          />
        </label>
        {host && (
          <label className="row">
            <span className="row-text">
              <span className="row-title">This site</span>
            </span>
            <select
              className="compact"
              value={siteRule}
              data-testid="site-rule"
              onChange={(e) => void changeSiteRule(e.target.value as SiteRule)}
            >
              <option value="none">Translate manually</option>
              <option value="always">Always translate</option>
              <option value="never">Never translate</option>
            </select>
          </label>
        )}
        <button
          type="button"
          className="row row-link"
          data-testid="open-vocabulary"
          onClick={() => void openVocabulary().then(() => window.close())}
        >
          <span className="row-text">
            <span className="row-title">Vocabulary</span>
          </span>
          {wordCount !== null && wordCount > 0 && <span className="row-value">{wordCount}</span>}
          <span className="row-chevron" aria-hidden="true" />
        </button>
      </div>

      {update && (
        <p className="callout" data-state="info" data-testid="update">
          <span>Version {update.latest} is available</span>
          <a href={update.url} target="_blank" rel="noreferrer">
            Download
          </a>
        </p>
      )}

      {engine?.configured && (
        <footer className="popup-footer">
          <button
            type="button"
            className="engine"
            data-testid="engine"
            title={`${engine.model} (open settings)`}
            onClick={openSettings}
          >
            <span className="dot" aria-hidden="true" />
            {ENGINE_LABELS[engine.engine].name}
          </button>
          {usage && (
            <span
              className="usage"
              data-testid="usage"
              title={`${usage.today.toLocaleString('en')} ${usage.today === 1 ? 'token' : 'tokens'} today${
                usage.limit > 0 ? ` (limit ${usage.limit.toLocaleString('en')})` : ''
              } · ${usage.page.toLocaleString('en')} on this page`}
            >
              {usageText(usage)}
            </span>
          )}
        </footer>
      )}
    </main>
  );
}
