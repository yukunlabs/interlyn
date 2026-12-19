/** Registers selection translation and update checks according to settings and granted permissions. */

import { browser } from 'wxt/browser';

import type { Logger } from '../shared/log';
import { loadSettings } from '../storage/settings-store';
import { checkForUpdate, UPDATE_KEY } from './update-check';

const ALL_SITES = ['https://*/*', 'http://*/*'];
const GITHUB_API = ['https://api.github.com/*'];
const SELECTION_SCRIPT_ID = 'interlyn-selection';
const SELECTION_SCRIPT = '/content-scripts/selection.js';
const UPDATE_ALARM = 'interlyn-update-check';

export function createOptionalFeatures(deps: { log: Logger }) {
  const { log } = deps;

  /** On by default; the reader can turn it off, or restrict site access in Chrome. */
  const selectionWanted = async () =>
    (await loadSettings()).selectionOnAllPages &&
    (await browser.permissions.contains({ origins: ALL_SITES }));

  const syncSelectionScript = async () => {
    const wanted = await selectionWanted();
    const registered =
      (await browser.scripting.getRegisteredContentScripts({ ids: [SELECTION_SCRIPT_ID] })).length >
      0;
    if (wanted && !registered) {
      await browser.scripting.registerContentScripts([
        {
          id: SELECTION_SCRIPT_ID,
          js: [SELECTION_SCRIPT],
          matches: ALL_SITES,
          runAt: 'document_idle',
          persistAcrossSessions: true,
        },
      ]);
      log.info('selection script registered for all sites');
    }
    if (!wanted && registered) {
      await browser.scripting.unregisterContentScripts({ ids: [SELECTION_SCRIPT_ID] });
      log.info('selection script unregistered');
    }
  };

  const syncUpdateCheck = async () => {
    const wanted =
      (await loadSettings()).checkUpdates &&
      (await browser.permissions.contains({ origins: GITHUB_API }));
    const alarm = await browser.alarms.get(UPDATE_ALARM);
    if (wanted && !alarm) {
      await browser.alarms.create(UPDATE_ALARM, { delayInMinutes: 1, periodInMinutes: 24 * 60 });
    }
    if (!wanted) {
      if (alarm) await browser.alarms.clear(UPDATE_ALARM);
      await browser.storage.local.remove(UPDATE_KEY);
    }
  };

  /** One at a time: two runs could both find the script missing and register it twice. */
  let syncing = Promise.resolve();

  return {
    resync() {
      syncing = syncing
        .then(async () => {
          await Promise.all([syncSelectionScript(), syncUpdateCheck()]);
        })
        .catch((error: unknown) =>
          log.warn('syncing optional features failed', { error: String(error) }),
        );
    },

    /**
     * Registered scripts only reach pages loaded from now on: after an install or update, bring
     * selection translation to the tabs that are already open (without reloading them).
     */
    async injectIntoOpenTabs() {
      if (!(await selectionWanted())) return;
      for (const tab of await browser.tabs.query({ url: ALL_SITES })) {
        if (tab.id === undefined || tab.discarded) continue;
        // Errors: pages Chrome protects (e.g. the Web Store), error pages — skipped.
        void browser.scripting
          .executeScript({ target: { tabId: tab.id }, files: [SELECTION_SCRIPT] })
          .catch(() => undefined);
      }
    },

    onAlarm(alarm: { name: string }) {
      if (alarm.name !== UPDATE_ALARM) return;
      void checkForUpdate(browser.runtime.getManifest().version)
        .then((update) =>
          update
            ? browser.storage.local.set({ [UPDATE_KEY]: update })
            : browser.storage.local.remove(UPDATE_KEY),
        )
        .catch((error: unknown) => log.warn('update check failed', { error: String(error) }));
    },
  };
}
