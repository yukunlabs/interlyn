/**
 * Split view: the original page on the left, a copy on the right whose text
 * is replaced by the translation; scroll position and hovered sentence follow across.
 *
 * - Chrome 155+: `tabs.create({ url, splitWithTabId })` opens the copy in a native Split View, to
 *   the right of the original (documented default). No permission needed for that.
 * - Older Chrome (the option is rejected): two windows side by side, each half of the original
 *   window; the original window gets its size back on exit.
 * - The copy is a new tab, so injecting into it needs the site's host permission (`activeTab`
 *   covers only the clicked tab). It comes with the install; if the user restricted site access,
 *   the popup asks for it on the click (a user gesture).
 * - The left tab gets a `source` session (nothing translated, no quota used); the right tab a
 *   `replace` session in the fluent style.
 * - Pairs live in `storage.session`, so relaying keeps working after a service-worker restart.
 */

import { DEFAULT_TARGET } from '../core/languages';
import { DEFAULT_THEME, type PageTheme } from '../shared/inline-style';
import type { Logger } from '../shared/log';
import type { B2C, SplitToggleResult, TabConnectResult } from '../shared/messages';

export interface SplitPair {
  left: number;
  right: number;
  url: string;
  /** Fallback layout: two windows; `bounds` is the original window's size to restore. */
  windows?: {
    left: number;
    right: number;
    bounds: { left: number; top: number; width: number; height: number };
  };
}

export interface SplitStore {
  byTab(tabId: number): Promise<SplitPair | null>;
  save(pair: SplitPair): Promise<void>;
  remove(pair: SplitPair): Promise<void>;
}

interface TabInfo {
  id?: number;
  url?: string;
  windowId: number;
}

interface WindowInfo {
  id?: number;
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  tabs?: TabInfo[];
}

export interface SplitDeps {
  getTab: (tabId: number) => Promise<TabInfo>;
  createTab: (props: { url: string; splitWithTabId: number; active: boolean }) => Promise<TabInfo>;
  removeTab: (tabId: number) => Promise<void>;
  updateTab: (tabId: number, props: { url: string }) => Promise<void>;
  getWindow: (windowId: number) => Promise<WindowInfo>;
  createWindow: (props: {
    url: string;
    left: number;
    top: number;
    width: number;
    height: number;
    focused: boolean;
  }) => Promise<WindowInfo>;
  updateWindow: (
    windowId: number,
    props: { left: number; top: number; width: number; height: number; state?: 'normal' },
  ) => Promise<void>;
  removeWindow: (windowId: number) => Promise<void>;
  hasHostPermission: (url: string) => Promise<boolean>;
  /** Resolves once the tab finished loading `url` (or a redirect of it); never rejects. */
  waitForComplete: (tabId: number, url: string) => Promise<void>;
  connectTab: (tabId: number) => Promise<TabConnectResult>;
  send: (tabId: number, message: B2C) => boolean | Promise<boolean>;
  openOriginalPage?: (tabId: number, url: string, page: number) => Promise<void>;
  insertCss: (tabId: number) => Promise<void>;
  removeCss: (tabId: number) => Promise<void>;
  setBadge: (tabId: number, state: 'on' | 'off' | 'error') => Promise<void>;
  /** The left tab may be translated inline: put it back first. */
  restoreInline: (tabId: number) => Promise<void>;
  configurationProblem: () => Promise<string | null>;
  reportError: (tabId: number, message: string) => Promise<void>;
  theme?: () => Promise<PageTheme>;
  targetLang?: () => Promise<string>;
  store: SplitStore;
  log: Logger;
}

export interface SplitManager {
  toggle(tabId: number): Promise<SplitToggleResult>;
  enter(tabId: number): Promise<SplitToggleResult>;
  exit(tabId: number): Promise<SplitToggleResult>;
  isSplit(tabId: number): Promise<boolean>;
  /** Scroll / hover from one side, delivered to the other. */
  relay(
    fromTabId: number,
    message: Extract<B2C, { type: 'split/scroll' | 'split/hover' | 'split/pdf-page' }>,
  ): Promise<void>;
  /** The right page fought the text replacement and restored itself. */
  failed(tabId: number): Promise<void>;
  onTabRemoved(tabId: number): Promise<void>;
  /** A tab finished loading / changed split membership (tabs.onUpdated). */
  onTabUpdated(
    tabId: number,
    change: { status?: string; splitViewId?: number },
    url?: string,
  ): Promise<void>;
}

export const SPLIT_PERMISSION_TEXT =
  'Open Side by side in the extension popup and allow access to this site.';
const FAILED_TEXT =
  'Side by side closed because this page replaced its translated text. Try inline translation.';
const NAVIGATED_TEXT = 'Side by side closed because the new page is outside your site permissions.';

const isWebUrl = (url: string | undefined): url is string => !!url && /^https?:\/\//.test(url);

/** Same document? A changed #fragment (e.g. a table of contents following the scroll) isn't new. */
const samePage = (a: string, b: string) => a.split('#')[0] === b.split('#')[0];

export function createSplitManager(deps: SplitDeps): SplitManager {
  const ignore = (what: string) => (error: unknown) =>
    deps.log.warn(`split: ${what} failed`, { error: String(error) });

  /** Opens the copy next to the original: native Split View, else two windows. */
  const openRight = async (tab: TabInfo & { id: number }, url: string): Promise<SplitPair> => {
    try {
      const right = await deps.createTab({ url, splitWithTabId: tab.id, active: false });
      if (right.id !== undefined) return { left: tab.id, right: right.id, url };
    } catch (error) {
      deps.log.info('split view API unavailable; using two windows', { error: String(error) });
    }
    const window = await deps.getWindow(tab.windowId);
    const bounds = {
      left: window.left ?? 0,
      top: window.top ?? 0,
      width: window.width ?? 1280,
      height: window.height ?? 800,
    };
    const half = Math.floor(bounds.width / 2);
    await deps.updateWindow(tab.windowId, { ...bounds, width: half, state: 'normal' });
    const created = await deps.createWindow({
      url,
      left: bounds.left + half,
      top: bounds.top,
      width: bounds.width - half,
      height: bounds.height,
      focused: false,
    });
    const right = created.tabs?.[0]?.id;
    if (created.id === undefined || right === undefined) throw new Error('window not created');
    return { left: tab.id, right, url, windows: { left: tab.windowId, right: created.id, bounds } };
  };

  /** Injects both sides and starts them (also after the left side navigated). */
  const startPair = async (pair: SplitPair): Promise<SplitToggleResult> => {
    await deps.waitForComplete(pair.right, pair.url);
    const [left, right] = await Promise.all([
      deps.connectTab(pair.left),
      deps.connectTab(pair.right),
    ]);
    if (!left.ok) return left;
    if (!right.ok) return right;
    await Promise.all([deps.insertCss(pair.left), deps.insertCss(pair.right)]);
    const theme = (await deps.theme?.()) ?? DEFAULT_THEME;
    const targetLang = (await deps.targetLang?.()) ?? DEFAULT_TARGET;
    const start = { type: 'page/start', style: 'fluent', theme, targetLang } as const;
    await Promise.all([
      deps.send(pair.left, { ...start, mode: 'source' }),
      deps.send(pair.right, { ...start, mode: 'replace' }),
    ]);
    await Promise.all([deps.setBadge(pair.left, 'on'), deps.setBadge(pair.right, 'on')]).catch(
      ignore('badge'),
    );
    return { ok: true, split: true };
  };

  /** Ends a pair. `closeRight: false` keeps the translated copy (the user unsplit it). */
  const end = async (pair: SplitPair, options: { closeRight: boolean }) => {
    await deps.store.remove(pair);
    await deps.send(pair.left, { type: 'page/restore' });
    await deps.removeCss(pair.left).catch(() => {});
    await deps.setBadge(pair.left, 'off').catch(() => {});
    if (!options.closeRight) return;
    if (pair.windows) {
      await deps.removeWindow(pair.windows.right).catch(ignore('close window'));
      await deps
        .updateWindow(pair.windows.left, pair.windows.bounds)
        .catch(ignore('restore window'));
    } else {
      await deps.removeTab(pair.right).catch(() => {}); // the user may have closed it already
    }
  };

  const manager: SplitManager = {
    isSplit: async (tabId) => (await deps.store.byTab(tabId)) !== null,

    async toggle(tabId) {
      return (await deps.store.byTab(tabId)) ? manager.exit(tabId) : manager.enter(tabId);
    },

    async enter(tabId) {
      const problem = await deps.configurationProblem();
      if (problem) return { ok: false, reason: 'not_configured', message: problem };
      const tab = await deps.getTab(tabId);
      if (tab.id === undefined || !isWebUrl(tab.url)) {
        return {
          ok: false,
          reason: 'unsupported_page',
          message: 'Side by side is available on web pages only.',
        };
      }
      if (!(await deps.hasHostPermission(tab.url))) {
        return { ok: false, reason: 'need_permission', message: SPLIT_PERMISSION_TEXT };
      }
      await deps.restoreInline(tabId).catch(ignore('restore inline'));
      const pair = await openRight({ ...tab, id: tab.id }, tab.url);
      await deps.store.save(pair);
      deps.log.info('split view opened', { windows: Boolean(pair.windows) });
      const started = await startPair(pair);
      if (!started.ok) await end(pair, { closeRight: true });
      return started;
    },

    async exit(tabId) {
      const pair = await deps.store.byTab(tabId);
      if (pair) await end(pair, { closeRight: true });
      return { ok: true, split: false };
    },

    async relay(fromTabId, message) {
      const pair = await deps.store.byTab(fromTabId);
      if (!pair) return;
      if (message.type === 'split/pdf-page' && fromTabId !== pair.right) return;
      const to = fromTabId === pair.left ? pair.right : pair.left;
      const delivered = await deps.send(to, message);
      if (!delivered && message.type === 'split/pdf-page') {
        await deps.openOriginalPage?.(to, pair.url, message.page);
      }
    },

    async failed(tabId) {
      const pair = await deps.store.byTab(tabId);
      if (!pair) return;
      await end(pair, { closeRight: true });
      await deps.reportError(pair.left, FAILED_TEXT);
    },

    async onTabRemoved(tabId) {
      const pair = await deps.store.byTab(tabId);
      if (!pair) return;
      // Closing the copy ends the split; closing the original leaves the copy as a normal tab.
      await end(pair, { closeRight: false });
    },

    async onTabUpdated(tabId, change, url) {
      const pair = await deps.store.byTab(tabId);
      if (!pair) return;
      if (change.splitViewId === -1 && !pair.windows) {
        await end(pair, { closeRight: false }); // the user unsplit the tabs: keep both
        return;
      }
      if (tabId !== pair.left || change.status !== 'complete' || !url || samePage(url, pair.url))
        return;
      // The original navigated: the copy follows (if we may inject into the new site).
      if (!isWebUrl(url) || !(await deps.hasHostPermission(url))) {
        await end(pair, { closeRight: true });
        await deps.reportError(pair.left, NAVIGATED_TEXT);
        return;
      }
      const next = { ...pair, url };
      await deps.store.save(next);
      await deps.updateTab(pair.right, { url });
      const started = await startPair(next);
      if (!started.ok) await end(next, { closeRight: true });
    },
  };
  return manager;
}
