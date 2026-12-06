import { browser } from 'wxt/browser';

import type { SettingsChange } from '../shared/messages';
import { normalizeSettings, SETTINGS_KEY, type Settings } from '../storage/settings';
import { applySettingsPatch, withLocalKeys } from '../storage/settings-patch';
import { loadSettings } from '../storage/settings-store';

/** One queue in the service worker for settings changes from every extension context. */
let writes = Promise.resolve();

export function updateSettings(change: (current: Settings) => Settings): Promise<void> {
  const write = writes.then(async () => {
    const current = await loadSettings();
    const next = change(current);
    if (next !== current)
      await browser.storage.local.set({ [SETTINGS_KEY]: normalizeSettings(next) });
  });
  writes = write.catch(() => {});
  return write;
}

export function updateFromOptions(change: SettingsChange): Promise<void> {
  return updateSettings((current) => {
    switch (change.kind) {
      case 'edit':
        return applySettingsPatch(current, change.patch);
      case 'restore':
        return withLocalKeys(applySettingsPatch(current, change.patch), current);
      case 'remove-site':
        return {
          ...current,
          sites: {
            ...current.sites,
            [change.list]: current.sites[change.list].filter((h) => h !== change.host),
          },
        };
      case 'default-chatgpt-model':
        return current.engine === 'chatgpt-subscription' && !current.chatgpt.model
          ? { ...current, chatgpt: { ...current.chatgpt, model: change.model } }
          : current;
    }
  });
}
