import { useEffect, useMemo, useState } from 'react';
import { browser } from 'wxt/browser';

import { exportBackup, importBackup } from '../../src/storage/backup';
import { database } from '../../src/storage/db';
import { sendToBackground } from '../../src/shared/messages';
import { engineIdentity, engineOrigin, type Settings } from '../../src/storage/settings';
import { createTranslationCache, tokensToday } from '../../src/storage/stores';
import { FilePickButton, saveTextFile } from '../../src/ui/files';
import { saveChange } from './settings';

interface Props {
  settings: Settings;
  apply: (next: Settings) => void;
  restore: (next: Settings) => Promise<void>;
}

/** What a restored backup changes about where text goes, which the reader should not have to find. */
function settingsNotes(before: Settings, after: Settings): string[] {
  const notes: string[] = [];
  const service = engineOrigin(after);
  if (service && service !== engineOrigin(before))
    notes.push(`Translations now go to ${new URL(service).host}.`);
  const added = after.sites.always.filter((host) => !before.sites.always.includes(host)).length;
  if (added > 0)
    notes.push(`${added} more ${added === 1 ? 'site is' : 'sites are'} translated automatically.`);
  return notes;
}

export function UsagePanel({ settings, apply, restore }: Props) {
  const db = useMemo(() => database(), []);
  const cache = useMemo(() => createTranslationCache(db), [db]);
  const [today, setToday] = useState<number | null>(null);
  const [cached, setCached] = useState<number | null>(null);
  const engine = engineIdentity(settings).engine;

  useEffect(() => {
    let active = true;
    void tokensToday(db, Date.now(), engine).then(
      (n) => active && setToday(n),
      () => {},
    );
    void cache.count().then(
      (n) => active && setCached(n),
      () => {},
    );
    return () => {
      active = false;
    };
  }, [db, cache, engine]);

  const [cacheNote, setCacheNote] = useState<string | null>(null);
  const clearCache = async () => {
    try {
      await cache.clear();
      setCached(0);
      setCacheNote(null);
    } catch {
      setCacheNote('Couldn’t clear the cache. Try again.');
    }
  };

  const [backupNote, setBackupNote] = useState<{ state: 'ok' | 'error'; text: string } | null>(
    null,
  );

  const downloadBackup = async () => {
    saveTextFile(
      `interlyn-backup-${new Date().toISOString().slice(0, 10)}.json`,
      await exportBackup(db, settings),
      'application/json',
    );
    setBackupNote({
      state: 'ok',
      text: 'Backup exported. API keys and sign-in details were excluded.',
    });
  };

  const restoreBackup = async (file: File) => {
    try {
      const result = await importBackup(db, await file.text(), settings);
      await restore(result.settings);
      void sendToBackground<'glossary/changed'>({ type: 'glossary/changed' }).catch(() => {});
      setBackupNote({
        state: 'ok',
        text: [
          `Imported ${result.terms} glossary ${result.terms === 1 ? 'term' : 'terms'} and ${result.words} vocabulary ${result.words === 1 ? 'word' : 'words'}.`,
          ...settingsNotes(settings, result.settings),
        ].join(' '),
      });
    } catch {
      setBackupNote({ state: 'error', text: 'Choose a valid Interlyn backup file and try again.' });
    }
  };

  const toggleUpdates = async (on: boolean) => {
    if (on) {
      const granted = await browser.permissions
        .request({ origins: ['https://api.github.com/*'] })
        .catch(() => false);
      if (!granted) {
        setBackupNote({ state: 'error', text: 'Allow access to GitHub to enable update checks.' });
        return;
      }
    }
    apply({ ...settings, checkUpdates: on });
  };

  return (
    <>
      <div className="group">
        <label className="row field">
          <span className="row-text">
            <span className="row-title">Daily token limit</span>
            <span className="row-subtitle">
              {today === null ? '…' : today.toLocaleString('en')} {today === 1 ? 'token' : 'tokens'}{' '}
              used today. Enter 0 for no limit.
            </span>
          </span>
          <span className="control narrow">
            <input
              type="text"
              inputMode="numeric"
              data-testid="daily-limit"
              value={settings.dailyTokenLimit === 0 ? '' : String(settings.dailyTokenLimit)}
              placeholder="Unlimited"
              onChange={(e) => {
                const n = Number(e.target.value.replace(/[^\d]/g, '') || '0');
                apply({ ...settings, dailyTokenLimit: Math.min(n, 1_000_000_000) });
              }}
            />
          </span>
        </label>
        <div className="row">
          <span className="row-text">
            <span className="row-title">Translation cache</span>
            <span className="row-subtitle" data-state={cacheNote ? 'error' : undefined}>
              {cacheNote ??
                `${cached === null ? '…' : cached.toLocaleString('en')} ${cached === 1 ? 'segment' : 'segments'} cached. Reopening a page reuses its translations without using more tokens.`}
            </span>
          </span>
          <button
            type="button"
            className="btn"
            disabled={cached === null}
            onClick={() => void clearCache()}
          >
            Clear
          </button>
        </div>
      </div>

      <h2 className="section-title">Backup and updates</h2>
      <div className="group">
        <div className="row">
          <span className="row-text">
            <span className="row-title">Backup</span>
            <span className="row-subtitle">
              Includes settings, glossary terms, and vocabulary. API keys and sign-in details are
              excluded.
            </span>
          </span>
          <button type="button" className="btn" onClick={() => void downloadBackup()}>
            Export
          </button>
          <FilePickButton
            accept="application/json,.json"
            onFile={(file) => void restoreBackup(file)}
          >
            Import
          </FilePickButton>
        </div>
        <label className="row">
          <span className="row-text">
            <span className="row-title">Check for updates</span>
            <span className="row-subtitle">
              Check GitHub daily and show new releases in the toolbar popup. Installed version{' '}
              {browser.runtime.getManifest().version}.
            </span>
          </span>
          <input
            type="checkbox"
            className="switch"
            checked={settings.checkUpdates}
            onChange={(e) => void toggleUpdates(e.target.checked)}
          />
        </label>
      </div>
      {backupNote && (
        <p className="footnote" data-state={backupNote.state === 'error' ? 'error' : undefined}>
          {backupNote.text}
        </p>
      )}

      {(settings.sites.always.length > 0 || settings.sites.never.length > 0) && (
        <>
          <h2 className="section-title">Sites</h2>
          <div className="group">
            {(['always', 'never'] as const).flatMap((list) =>
              settings.sites[list].map((host) => (
                <div className="row" key={`${list}:${host}`}>
                  <span className="row-text">
                    <span className="row-title">{host}</span>
                    <span className="row-subtitle">
                      {list === 'always' ? 'Always translate' : 'Never translate'}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void saveChange({ kind: 'remove-site', list, host })}
                  >
                    Remove
                  </button>
                </div>
              )),
            )}
          </div>
        </>
      )}
    </>
  );
}
