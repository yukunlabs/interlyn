/** Registers selection translation and update checks according to settings and granted permissions. */

import { browser } from 'wxt/browser';

import type { Logger } from '../shared/log';
import { announceVideoSettings } from '../shared/messages';
import { loadSettings } from '../storage/settings-store';
import { checkForUpdate, UPDATE_KEY } from './update-check';

const ALL_SITES = ['https://*/*', 'http://*/*'];
const GITHUB_API = ['https://api.github.com/*'];
const SELECTION_SCRIPT_ID = 'interlyn-selection';
const SELECTION_SCRIPT = '/content-scripts/selection.js';
/** Only a button in YouTube's player, until the reader turns subtitles on. */
const VIDEO_SITES = ['https://www.youtube.com/*'];
const VIDEO_SCRIPT_ID = 'interlyn-video';
const VIDEO_SCRIPT = '/content-scripts/video.js';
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

  const videoWanted = async () =>
    (await loadSettings()).videoButton &&
    (await browser.permissions.contains({ origins: VIDEO_SITES }));

  const syncVideoScript = async () => {
    const wanted = await videoWanted();
    const filter = { ids: [VIDEO_SCRIPT_ID] };
    const registered = (await browser.scripting.getRegisteredContentScripts(filter)).length > 0;
    if (wanted && !registered)
      await browser.scripting.registerContentScripts([
        {
          id: VIDEO_SCRIPT_ID,
          js: [VIDEO_SCRIPT],
          matches: VIDEO_SITES,
          runAt: 'document_idle',
          persistAcrossSessions: true,
        },
      ]);
    if (!wanted && registered) await browser.scripting.unregisterContentScripts(filter);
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
          await Promise.all([syncSelectionScript(), syncVideoScript(), syncUpdateCheck()]);
        })
        .catch((error: unknown) =>
          log.warn('syncing optional features failed', { error: String(error) }),
        );
    },

    /**
     * Registered scripts only reach pages loaded from now on: after an install or update, bring
     * selection translation and video subtitles to the tabs that are already open (without
     * reloading them).
     */
    async injectIntoOpenTabs() {
      const inject = async (url: string[], file: typeof SELECTION_SCRIPT | typeof VIDEO_SCRIPT) => {
        for (const tab of await browser.tabs.query({ url })) {
          if (tab.id === undefined || tab.discarded) continue;
          // Errors: pages Chrome protects (e.g. the Web Store), error pages — skipped.
          void browser.scripting
            .executeScript({ target: { tabId: tab.id }, files: [file] })
            .catch(() => undefined);
        }
      };
      if (await selectionWanted()) await inject(ALL_SITES, SELECTION_SCRIPT);
      if (await videoWanted()) await inject(VIDEO_SITES, VIDEO_SCRIPT);
    },

    /** Open videos follow the settings. One opened while the button was hidden has no script yet. */
    async updateVideoTabs() {
      const wanted = await videoWanted();
      for (const tab of await browser.tabs.query({ url: VIDEO_SITES })) {
        if (tab.id === undefined || tab.discarded || tab.status !== 'complete') continue;
        if ((await announceVideoSettings(tab.id)) || !wanted) continue;
        await browser.scripting
          .executeScript({ target: { tabId: tab.id }, files: [VIDEO_SCRIPT] })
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
