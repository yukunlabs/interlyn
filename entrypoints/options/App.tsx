import { useCallback, useEffect, useRef, useState } from 'react';

import { normalizeSettings, type Settings } from '../../src/storage/settings';
import { applySettingsPatch, changedFields, pickFields } from '../../src/storage/settings-patch';
import { loadSettings, onSettingsChanged } from '../../src/storage/settings-store';
import { Logo } from '../../src/ui/Logo';
import { EngineSection } from './EngineSection';
import { GlossaryPanel } from './GlossaryPanel';
import {
  AppearanceSection,
  SelectionSection,
  SubtitlesSection,
  TranslationSection,
} from './PreferenceSections';
import { saveChange, waitForSettings } from './settings';
import { UsagePanel } from './UsagePanel';

export function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const pending = useRef(new Map<string, symbol>());
  const revision = useRef(0);
  const takeIn = useCallback((stored: Settings) => {
    revision.current++;
    const editing = new Set(pending.current.keys());
    setSettings((current) => {
      if (!current) return stored;
      // Leave newer keystrokes and text that normalizes to the stored value in the input.
      const fresh = changedFields(normalizeSettings(current), stored).filter(
        (f) => !editing.has(f),
      );
      return fresh.length ? applySettingsPatch(current, pickFields(stored, fresh)) : current;
    });
  }, []);
  const refresh = useCallback(async () => {
    const started = revision.current;
    const stored = await loadSettings();
    if (revision.current === started) takeIn(stored);
  }, [takeIn]);

  useEffect(() => {
    void refresh();
    return onSettingsChanged(takeIn);
  }, [refresh, takeIn]);

  if (!settings) return <main className="page" />;

  /** Applies a change immediately: state now, storage right after (normalized). */
  const apply = (next: Settings) => {
    const fields = changedFields(settings, next);
    if (fields.length === 0) return;
    const edit = Symbol();
    for (const field of fields) pending.current.set(field, edit);
    const patch = pickFields(next, fields);
    setSettings((current) => applySettingsPatch(current ?? settings, patch));
    const settled = () => {
      for (const field of fields) {
        if (pending.current.get(field) === edit) pending.current.delete(field);
      }
      // Catch up on changes to a field that arrived while its input was waiting to save.
      if (!pending.current.size) void refresh();
    };
    void saveChange({ kind: 'edit', patch: pickFields(normalizeSettings(next), fields) }).then(
      settled,
      settled,
    );
  };
  const restore = (next: Settings) => {
    const fields = changedFields(normalizeSettings(settings), next).filter(
      (field) => !field.endsWith('.apiKey'),
    );
    // The worker decides which local keys still belong to the restored endpoints at commit time.
    return saveChange({ kind: 'restore', patch: pickFields(next, fields) });
  };

  return (
    <main className="page">
      <header className="hero">
        <Logo size={44} />
        <div>
          <h1>Interlyn</h1>
          <p>Bilingual page translation with full-page context</p>
        </div>
      </header>

      <EngineSection settings={settings} apply={apply} persist={waitForSettings} />
      <TranslationSection settings={settings} apply={apply} />
      <SelectionSection settings={settings} apply={apply} />
      <SubtitlesSection settings={settings} apply={apply} />
      <AppearanceSection settings={settings} apply={apply} />

      <h2 className="section-title">Glossary</h2>
      <GlossaryPanel />

      <h2 className="section-title">Usage and cache</h2>
      <UsagePanel settings={settings} apply={apply} restore={restore} />

      <p className="footnote">
        API keys and sign-in tokens are stored in this browser and excluded from sync and backups.
      </p>
    </main>
  );
}
