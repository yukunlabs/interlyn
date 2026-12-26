/** Connects browser events, storage, the translation pipeline and the extension UI. */

import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';

import { createChatGptAuth } from '../src/background/auth/chatgpt-auth';
import {
  keyValue,
  setBadge,
  splitPairs,
  splitStore,
  tabStateStore,
  translatingTabIds,
  waitForComplete,
} from '../src/background/browser-stores';
import {
  createContentConnections,
  createTabConnector,
} from '../src/background/content-connections';
import { createEngineAdmin } from '../src/background/engine-admin';
import { engineFromSettings } from '../src/background/engines';
import { userMessage } from '../src/background/engines/errors';
import { createJobManager } from '../src/background/job-manager';
import { createOptionalFeatures } from '../src/background/optional-features';
import {
  getPdfSourceUrl,
  openOriginalPdfPage,
  registerPdfReader,
} from '../src/background/pdf-reader';
import { createSelectionService } from '../src/background/selection-service';
import { updateFromOptions, updateSettings } from '../src/background/settings-writer';
import { createSplitManager, SPLIT_PERMISSION_TEXT } from '../src/background/split-manager';
import { createTabControl } from '../src/background/tab-control';
import { createUsageMeter } from '../src/background/usage-meter';
import { createVideoService } from '../src/background/video-service';
import { TARGET_LANGUAGES } from '../src/core/languages';
import { INLINE_TRANSLATION_CSS } from '../src/shared/inline-style';
import { createLogger } from '../src/shared/log';
import {
  LIMITS,
  onContentConnect,
  onContentRequest,
  onSelectionConnect,
  onUiRequest,
  onVideoConnect,
  requestFrameSelection,
  type B2C,
  type WorkerInfo,
} from '../src/shared/messages';
import { database } from '../src/storage/db';
import {
  configurationProblem,
  engineIdentity,
  publicSettings,
  siteRuleOf,
  themeOf,
  withSiteRule,
  type Settings,
} from '../src/storage/settings';
import { loadSettings, onSettingsChanged } from '../src/storage/settings-store';
import {
  createTranslationCache,
  hostOf,
  pruneUsage,
  tokensForPage,
  tokensToday,
  userGlossaryFor,
} from '../src/storage/stores';

/** How long a freshly injected content script has to ping back. */
const CONNECT_TIMEOUT_MS = 5_000;
const COMMANDS = {
  toggle: 'toggle-translation',
  split: 'toggle-split',
  selection: 'translate-selection',
  learning: 'toggle-learning',
};
const MENU = {
  translate: 'interlyn-translate-page',
  restore: 'interlyn-restore-page',
  split: 'interlyn-split-page',
  selection: 'interlyn-translate-selection',
};

export default defineBackground(() => {
  registerPdfReader();
  const log = createLogger('bg');
  const worker: WorkerInfo = { instanceId: crypto.randomUUID(), startedAt: Date.now() };
  log.info('service worker started', { instanceId: worker.instanceId });

  // Only trusted extension contexts may read saved credentials.
  void browser.storage.local
    .setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })
    ?.catch(() => log.warn('storage.local access level not restrictable here'));

  const chatgpt = createChatGptAuth({
    local: keyValue('local'),
    session: keyValue('session'),
    openTab: async (url) => (await browser.tabs.create({ url, active: true })).id!,
    closeTab: (tabId) => browser.tabs.remove(tabId),
    focusTab: async (tabId) => {
      await browser.tabs.update(tabId, { active: true });
    },
    log,
  });
  const services = { chatgpt };
  /** Settings problems plus what only the background knows (ChatGPT sign-in). */
  const engineProblem = async (settings: Settings): Promise<string | null> =>
    (settings.engine === 'chatgpt-subscription' ? await chatgpt.problem() : null) ??
    configurationProblem(settings);

  const db = database();
  const cache = createTranslationCache(db);
  void cache.evictIfNeeded().catch(() => {});
  void pruneUsage(db, Date.now()).catch(() => {});
  const usage = createUsageMeter({ db, log });

  const tabHost = async (tabId: number) =>
    hostOf((await browser.tabs.get(tabId).catch(() => undefined))?.url ?? '');
  const report = (what: string) => (result: { ok: boolean; message?: string }) => {
    if (!result.ok) log.warn(`${what} failed`, { message: result.message });
  };

  const connections = createContentConnections({
    worker,
    log,
    onMessage: (tabId, message, reply) => {
      switch (message.type) {
        case 'job/start':
          jobs.start(tabId, message);
          break;
        case 'segments/request':
          void jobs.request(tabId, message, reply);
          break;
        case 'job/stop':
          jobs.stop(tabId, message.jobId);
          break;
        case 'split/scroll':
        case 'split/hover':
        case 'split/pdf-page':
          void split
            .relay(tabId, message)
            .catch(() => log.warn('split peer is no longer available'));
          break;
        case 'page/failed':
          void split.failed(tabId);
          break;
        case 'page/skipped':
          void pageSkipped(tabId);
          break;
        case 'page/empty':
          void pageEmpty(tabId, message.empty);
          break;
      }
    },
    // The page's script went away = the document was unloaded (navigation, tab closed).
    onDisconnect: (tabId) => {
      jobs.stop(tabId);
      void control.forget(tabId);
    },
  });
  const connectTab = createTabConnector({
    connections,
    timeoutMs: CONNECT_TIMEOUT_MS,
    inject: async (tabId) => {
      await browser.scripting.executeScript({
        target: { tabId },
        files: ['/content-scripts/content.js'],
      });
    },
  });
  const pageCss = {
    insertCss: (tabId: number) =>
      browser.scripting.insertCSS({ target: { tabId }, css: INLINE_TRANSLATION_CSS }),
    removeCss: (tabId: number) =>
      browser.scripting.removeCSS({ target: { tabId }, css: INLINE_TRANSLATION_CSS }),
  };
  const pageLook = {
    theme: async () => themeOf(await loadSettings()),
    targetLang: async () => (await loadSettings()).targetLang,
    configurationProblem: async () => engineProblem(await loadSettings()),
  };

  const control = createTabControl({
    connectTab: (tabId) => connectTab(tabId),
    send: (tabId, message) => connections.send(tabId, message),
    ...pageCss,
    ...pageLook,
    setBadge,
    store: tabStateStore,
    log,
    defaultStyle: async () => (await loadSettings()).inlineStyle, // faithful by default
    siteExcluded: async (tabId) =>
      siteRuleOf(await loadSettings(), await tabHost(tabId)) === 'never'
        ? 'This site is set to never translate. Change its rule in the popup or settings.'
        : null,
  });

  /** Over the page's Port or, when that closed with an earlier worker, by tab. False: no answer. */
  const deliver = async (tabId: number, message: B2C) => {
    if (connections.send(tabId, message)) return true;
    if (message.type === 'page/start') return false;
    return (
      (await browser.tabs.sendMessage(tabId, message, { frameId: 0 }).catch(() => false)) === true
    );
  };
  const split = createSplitManager({
    getTab: (tabId) => browser.tabs.get(tabId),
    createTab: (props) => browser.tabs.create(props),
    removeTab: (tabId) => browser.tabs.remove(tabId),
    updateTab: async (tabId, props) => {
      await browser.tabs.update(tabId, props);
    },
    getWindow: async (windowId) => (await browser.windows.get(windowId, { populate: false })) ?? {},
    createWindow: async (props) => (await browser.windows.create(props)) ?? {},
    updateWindow: async (windowId, props) => {
      await browser.windows.update(windowId, props);
    },
    removeWindow: (windowId) => browser.windows.remove(windowId),
    hasHostPermission: (url) =>
      browser.permissions.contains({ origins: [`${new URL(url).origin}/*`] }),
    waitForComplete,
    connectTab: (tabId) => connectTab(tabId),
    send: deliver,
    openOriginalPage: openOriginalPdfPage,
    ...pageCss,
    ...pageLook,
    setBadge,
    restoreInline: async (tabId) => {
      if (await control.isTranslating(tabId)) await control.restore(tabId);
    },
    reportError: (tabId, message) => control.reportError(tabId, message),
    store: splitStore,
    log,
  });

  /** Cache, terms and limits for a document at `url`: the same for pages and videos. */
  const jobExtras = async (url: string) => {
    const settings = await loadSettings();
    const userGlossary = await userGlossaryFor(db, url).catch((error: unknown) => {
      log.warn('reading the user glossary failed', { error: String(error) });
      return { site: [], global: [] };
    });
    return {
      cache,
      cacheId: engineIdentity(settings).cacheId,
      userGlossary,
      beforeEngineCall: () => usage.checkDailyLimit(),
      targetLang: settings.targetLang,
    };
  };

  const jobs = createJobManager({
    engine: async () => engineFromSettings(await loadSettings(), services),
    firstMention: async () => (await loadSettings()).firstMention,
    log,
    onJobError: (tabId, error) =>
      void control.reportError(tabId, `Translation stopped: ${userMessage(error)}`),
    onUsage: (_tabId, used, pass, url) => usage.record(pass, used, url),
    extras: jobExtras,
  });

  /** Chrome stops a worker after 30 s without an event or a call like this one. */
  const keepAwake = async <T>(work: Promise<T>): Promise<T> => {
    const timer = setInterval(() => void browser.runtime.getPlatformInfo(), 20_000);
    try {
      return await work;
    } finally {
      clearInterval(timer);
    }
  };

  const videos = createVideoService({
    log,
    engine: async () => engineFromSettings(await loadSettings(), services),
    onUsage: (used, pass, url) => usage.record(pass, used, url),
    extras: jobExtras,
    keepAwake,
  });

  /** Translates a page again, in either mode: unchanged segments come from the cache. */
  const retranslate = async (tabId: number) => {
    if (await split.refresh(tabId)) return;
    if (!(await control.isTranslating(tabId))) return;
    await control.restore(tabId);
    report('retranslate')(await control.start(tabId));
  };

  /** the page is already in the target language — say so, leave it alone. */
  const pageSkipped = async (tabId: number) => {
    const { targetLang } = await loadSettings();
    const name = TARGET_LANGUAGES.find((l) => l.code === targetLang)?.label ?? targetLang;
    const pair = await splitStore.byTab(tabId);
    if (pair) await split.exit(tabId);
    await control.notice(
      pair?.left ?? tabId,
      `This page is already in ${name}. You can change the target language in settings.`,
    );
  };

  /** No text found (yet): say so, and keep translating what may still arrive. */
  const pageEmpty = async (tabId: number, empty: boolean) => {
    const pair = await splitStore.byTab(tabId);
    for (const id of pair ? [pair.left, pair.right] : [tabId])
      await control.note(
        id,
        empty
          ? 'Interlyn found no text to translate here yet. Text in images can’t be translated.'
          : null,
      );
  };

  const selections = createSelectionService({
    db,
    jobs,
    services,
    usage,
    engineProblem,
    retranslate,
    log,
  });
  const engineAdmin = createEngineAdmin({ services, engineProblem, log });
  const optional = createOptionalFeatures({ log });

  /** Context menu / shortcut: inject if needed, then translate what is selected. */
  const showSelection = async (tabId: number, text: string, frameId = 0) => {
    if (frameId !== 0) {
      try {
        await browser.scripting.executeScript({
          target: { tabId, frameIds: [frameId] },
          files: ['/content-scripts/selection.js'],
        });
        await requestFrameSelection(tabId, frameId);
      } catch {
        log.warn('selection frame unavailable', { tabId, frameId });
      }
      return;
    }
    const connected = await connectTab(tabId);
    // The page reads its own selection; this copy serves where it cannot.
    const copy = text.slice(0, LIMITS.selectionLength);
    if (connected.ok) connections.send(tabId, { type: 'selection/show', text: copy });
    else report('selection')(connected);
  };

  /** Shortcut / menu: enter or leave the split view; without permission, say how to grant it. */
  const toggleSplit = async (tabId: number) => {
    const result = await split.toggle(tabId);
    if (!result.ok) {
      report('split toggle')(result);
      await control.reportError(tabId, result.message ?? SPLIT_PERMISSION_TEXT);
    }
  };

  /**
   * The two modes don't mix in one tab: closes the split view `tabId` is part of, if any, and
   * returns the tab that shows the original.
   */
  const leaveSplit = async (tabId: number) => {
    const pair = await splitStore.byTab(tabId);
    if (pair) await split.exit(tabId);
    return pair?.left ?? tabId;
  };

  /**
   * A tab whose script holds no Port reports loading. Either its document is being replaced, or
   * the app in it only changed the address after Chrome recycled the worker. A page that is still
   * there opens its Port again, whose disconnect then tells when it really goes away.
   */
  const pageChecks = new Map<number, Promise<void>>();
  const checkPage = async (tabId: number) => {
    if ((await control.isTranslating(tabId)) && (await deliver(tabId, { type: 'page/check' })))
      return;
    if (!connections.has(tabId)) await control.forget(tabId);
  };

  /** Always translate this site: translate on load where we hold the site's permission. */
  const autoTranslate = async (tabId: number, url: string) => {
    const host = hostOf(url);
    if (!host || !/^https?:/.test(url)) return;
    if (siteRuleOf(await loadSettings(), host) !== 'always') return;
    if (await split.isSplit(tabId)) return;
    await pageChecks.get(tabId); // the previous page's state is settled first
    if (!(await browser.permissions.contains({ origins: [`${new URL(url).origin}/*`] }))) return;
    if (await control.isTranslating(tabId)) return;
    report('auto translate')(await control.start(tabId));
  };

  onSelectionConnect((ask, port, { tabId }) => void selections.answer(ask, port, tabId));
  onContentConnect((port, tabId) => connections.accept(port, tabId), {
    onInvalidMessage: (type) => log.warn('dropped invalid content message', { type }),
  });

  onVideoConnect((port, tabId) => videos.accept(port, tabId));

  onContentRequest(
    {
      'glossary/add': (request, { tabId }) => selections.addTerm(tabId, request),
      'vocab/add': (request, { tabId }) => selections.addWord(tabId, request),
      'selection/config': async () => ({ targetLang: (await loadSettings()).targetLang }),
      'video/config': async ({ on }) => {
        if (on !== undefined)
          await updateSettings((settings) => ({ ...settings, videoSubtitles: on }));
        const { videoButton, videoSubtitles, targetLang, learningMode, subtitleFont } =
          await loadSettings();
        return {
          button: videoButton,
          on: videoButton && videoSubtitles,
          targetLang,
          learning: learningMode,
          font: subtitleFont,
        };
      },
      'video/attach': async (_request, { tabId }) => {
        await browser.scripting.executeScript({
          target: { tabId },
          files: ['/content-scripts/player.js'],
          world: 'MAIN',
        });
        return { ok: true };
      },
    },
    { onRejected: (reason) => log.warn('rejected content request', { reason }) },
  );

  onUiRequest(
    {
      'settings/update': async ({ change }) => {
        await updateFromOptions(change);
        return { ok: true };
      },
      'settings/learning-mode': async ({ enabled }) => {
        if (enabled === undefined) return (await loadSettings()).learningMode;
        await updateSettings((settings) => ({ ...settings, learningMode: enabled }));
        return enabled;
      },
      'worker/status': () => ({ worker, connectedTabs: connections.size }),
      'pdf/source-url': (_request, sender) => getPdfSourceUrl(sender, (id) => splitStore.byTab(id)),
      'tab/state': async ({ tabId }) => {
        const [settings, host] = await Promise.all([loadSettings(), tabHost(tabId)]);
        return {
          translating: await control.isTranslating(tabId),
          split: await split.isSplit(tabId),
          host,
          siteRule: siteRuleOf(settings, host),
          error: await control.lastError(tabId),
          note: await control.lastNote(tabId),
          engine: publicSettings(settings, await engineProblem(settings)),
        };
      },
      'tab/toggle': ({ tabId }) => control.toggle(tabId),
      'split/toggle': ({ tabId }) => split.toggle(tabId),
      'usage/summary': async ({ tabId }) => {
        const settings = await loadSettings();
        const url = (await browser.tabs.get(tabId).catch(() => undefined))?.url ?? '';
        const [page, today] = await Promise.all([
          url ? tokensForPage(db, url) : Promise.resolve(0),
          tokensToday(db, Date.now(), engineIdentity(settings).engine),
        ]);
        return { page, today, limit: settings.dailyTokenLimit };
      },
      'glossary/changed': async () => {
        const splits = (await splitPairs()).map((pair) => pair.left);
        for (const tabId of [...(await translatingTabIds()), ...splits]) void retranslate(tabId);
        return { ok: true as const };
      },
      'site/set-rule': async ({ tabId, rule }) => {
        const host = await tabHost(tabId);
        if (!host)
          return { ok: false as const, message: 'Site rules are available on web pages only.' };
        await updateSettings((settings) => withSiteRule(settings, host, rule));
        if (rule === 'never') {
          const original = await leaveSplit(tabId);
          if (await control.isTranslating(original)) await control.restore(original);
        }
        if (rule === 'always' && !(await control.isTranslating(tabId))) {
          if (await split.isSplit(tabId)) return { ok: true as const, translating: false };
          const started = await control.start(tabId);
          if (!started.ok)
            return { ok: true as const, translating: false, message: started.message };
        }
        return { ok: true as const, translating: await control.isTranslating(tabId) };
      },
      'engine/test': () => engineAdmin.test(),
      'engine/models': () => engineAdmin.models(),
      'chatgpt/status': () => chatgpt.status(),
      'chatgpt/sign-in': async ({ consent }, sender) => {
        try {
          await chatgpt.beginSignIn({
            ...(consent ? { consent } : {}),
            ...(sender.tab?.id !== undefined ? { returnTabId: sender.tab.id } : {}),
          });
          return { ok: true as const };
        } catch (error) {
          log.warn('chatgpt sign-in could not start', { error: String(error) });
          return { ok: false as const, message: 'Could not open the ChatGPT sign-in page.' };
        }
      },
      'chatgpt/sign-out': async () => {
        await chatgpt.signOut();
        return { ok: true as const };
      },
    },
    { onRejected: (reason) => log.warn('rejected UI request', { reason }) },
  );

  browser.commands.onCommand.addListener((command, tab) => {
    if (tab?.id === undefined) return;
    const tabId = tab.id;
    if (command === COMMANDS.toggle) {
      // In a split view, Alt+T leaves it (the two modes don't mix in one tab).
      void split.isSplit(tabId).then(async (isSplit) => {
        if (isSplit) await split.exit(tabId);
        else report('shortcut toggle')(await control.toggle(tabId));
      });
    }
    if (command === COMMANDS.split) void toggleSplit(tabId);
    if (command === COMMANDS.selection) void showSelection(tabId, '');
    if (command === COMMANDS.learning)
      void updateSettings((settings) => ({ ...settings, learningMode: !settings.learningMode }));
  });

  browser.contextMenus.onClicked.addListener((info, tab) => {
    if (tab?.id === undefined) return;
    const tabId = tab.id;
    if (info.menuItemId === MENU.translate)
      void leaveSplit(tabId).then(async (original) => {
        const started = await control.start(original);
        report('menu translate')(started);
        if (!started.ok) await control.reportError(original, started.message);
      });
    if (info.menuItemId === MENU.restore)
      void split.isSplit(tabId).then(async (isSplit) => {
        if (isSplit) await split.exit(tabId);
        else report('menu restore')(await control.restore(tabId));
      });
    if (info.menuItemId === MENU.split) void toggleSplit(tabId);
    if (info.menuItemId === MENU.selection && !info.editable)
      void showSelection(tabId, info.selectionText ?? '', info.frameId);
  });

  browser.runtime.onInstalled.addListener((details) => {
    void browser.contextMenus.removeAll().then(() => {
      const contexts: ['page', 'selection'] = ['page', 'selection'];
      browser.contextMenus.create({ id: MENU.translate, title: 'Translate this page', contexts });
      browser.contextMenus.create({ id: MENU.restore, title: 'Show original', contexts });
      browser.contextMenus.create({ id: MENU.split, title: 'Side by side', contexts: ['page'] });
      browser.contextMenus.create({
        id: MENU.selection,
        title: 'Translate selection',
        contexts: ['selection'],
      });
    });
    // First install: nothing works without an engine, so start at the settings page.
    if (details.reason === 'install') void browser.runtime.openOptionsPage();
    if (details.reason === 'install' || details.reason === 'update')
      void optional.injectIntoOpenTabs();
  });

  // A navigation or a closed tab destroys the page's content script and its translations.
  browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    // "loading" also fires for same-document navigations (pushState, hash changes while the
    // reader scrolls an SPA): the page and its translation are still there. While our script's
    // Port is open, its disconnect (above) is the reliable sign that the document went away.
    if (changeInfo.status === 'loading' && !connections.has(tabId)) {
      jobs.stop(tabId);
      const check = checkPage(tabId).finally(() => {
        if (pageChecks.get(tabId) === check) pageChecks.delete(tabId);
      });
      pageChecks.set(tabId, check);
    }
    if (changeInfo.status === 'complete' && tab.url)
      void autoTranslate(tabId, tab.url).catch((error: unknown) =>
        log.warn('auto translate failed', { error: String(error) }),
      );
    if (changeInfo.status === 'complete' || changeInfo.splitViewId !== undefined) {
      void split
        .onTabUpdated(
          tabId,
          {
            ...(changeInfo.status ? { status: changeInfo.status } : {}),
            ...(changeInfo.splitViewId !== undefined
              ? { splitViewId: changeInfo.splitViewId }
              : {}),
          },
          tab.url,
        )
        .catch((error: unknown) => log.warn('split follow failed', { error: String(error) }));
    }
    // Sign in with ChatGPT: the authorization tab is redirected to the loopback callback, where
    // nothing listens; the URL alone carries the code (checked against the pending state).
    const url = changeInfo.url ?? tab.pendingUrl ?? tab.url;
    if (url)
      void chatgpt
        .handleNavigation(tabId, url)
        .catch((error: unknown) =>
          log.warn('chatgpt callback handling failed', { error: String(error) }),
        );
  });

  browser.tabs.onRemoved.addListener((tabId) => {
    void chatgpt.handleTabRemoved(tabId);
    void split.onTabRemoved(tabId);
    jobs.stop(tabId);
    void tabStateStore.set(tabId, false);
    void tabStateStore.setError(tabId, null);
    void tabStateStore.setNote(tabId, null);
  });

  browser.alarms.onAlarm.addListener((alarm) => optional.onAlarm(alarm));
  optional.resync();
  browser.permissions.onAdded.addListener(() => optional.resync());
  browser.permissions.onRemoved.addListener(() => optional.resync());

  // Settings changes: optional features follow, and look changes (style, learning mode) reach
  // open pages and videos at once.
  let lastTheme = '';
  onSettingsChanged((settings) => {
    optional.resync();
    void optional.updateVideoTabs();
    const theme = themeOf(settings);
    const key = JSON.stringify(theme);
    if (key === lastTheme) return;
    lastTheme = key;
    void Promise.all([translatingTabIds(), splitPairs()]).then(([translating, pairs]) => {
      const tabs = new Set([...connections.tabIds(), ...translating]);
      for (const pair of pairs) tabs.add(pair.left).add(pair.right);
      for (const tabId of tabs) void deliver(tabId, { type: 'page/theme', theme });
    });
  });
});
