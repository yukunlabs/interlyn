/** Coordinates a tab's translation state across the toolbar, keyboard shortcut and context menu. */

import { DEFAULT_TARGET } from '../core/languages';
import { DEFAULT_THEME, type PageTheme } from '../shared/inline-style';
import type { Logger } from '../shared/log';
import type { B2C, TabConnectResult, TabToggleResult } from '../shared/messages';
import type { Style } from '../shared/types';

export interface TabStateStore {
  get(tabId: number): Promise<boolean>;
  set(tabId: number, translating: boolean): Promise<void>;
  getError(tabId: number): Promise<string | null>;
  setError(tabId: number, message: string | null): Promise<void>;
  getNote(tabId: number): Promise<string | null>;
  setNote(tabId: number, message: string | null): Promise<void>;
}

export interface TabControlDeps {
  connectTab: (tabId: number) => Promise<TabConnectResult>;
  send: (tabId: number, message: B2C) => boolean;
  insertCss: (tabId: number) => Promise<void>;
  removeCss: (tabId: number) => Promise<void>;
  setBadge: (tabId: number, state: 'on' | 'off' | 'error') => Promise<void>;
  /** Non-null: the engine cannot run (shown to the user instead of injecting anything). */
  configurationProblem: () => Promise<string | null>;
  store: TabStateStore;
  log: Logger;
  /** Inline style (a fixed value, or read from settings at start). */
  defaultStyle: Style | (() => Promise<Style>);
  /** How translations look (style settings, learning mode). */
  theme?: () => Promise<PageTheme>;
  /** The translation's language (settings). */
  targetLang?: () => Promise<string>;
  /** Non-null: the user excluded this tab's site. */
  siteExcluded?: (tabId: number) => Promise<string | null>;
}

export interface TabControl {
  toggle(tabId: number): Promise<TabToggleResult>;
  start(tabId: number): Promise<TabToggleResult>;
  restore(tabId: number): Promise<TabToggleResult>;
  isTranslating(tabId: number): Promise<boolean>;
  lastError(tabId: number): Promise<string | null>;
  lastNote(tabId: number): Promise<string | null>;
  /** A job stopped on a fatal engine error: tell the user (badge + popup). */
  reportError(tabId: number, message: string): Promise<void>;
  /** Nothing to do here (e.g. the page is already in the target language): off, with a note. */
  notice(tabId: number, message: string): Promise<void>;
  /** Something to know about the running translation that is not an error; null takes it back. */
  note(tabId: number, message: string | null): Promise<void>;
  /** The page's content script is gone (navigation / tab closed): its translation is gone too. */
  forget(tabId: number): Promise<void>;
}

const UNPREPARED_TEXT = 'Interlyn couldn’t reach this page. Reload it and try again.';

export function createTabControl(deps: TabControlDeps): TabControl {
  const ignore = (what: string) => (error: unknown) =>
    deps.log.warn(`${what} failed`, { error: String(error) });

  const setState = async (tabId: number, translating: boolean) => {
    await deps.store.set(tabId, translating);
    await deps.store.setError(tabId, null);
    await deps.store.setNote(tabId, null);
    await deps.setBadge(tabId, translating ? 'on' : 'off').catch(ignore('badge'));
  };

  const control: TabControl = {
    isTranslating: (tabId) => deps.store.get(tabId),
    lastError: (tabId) => deps.store.getError(tabId),
    lastNote: (tabId) => deps.store.getNote(tabId),

    async reportError(tabId, message) {
      await deps.store.setError(tabId, message);
      await deps.setBadge(tabId, 'error').catch(ignore('badge'));
    },

    async notice(tabId, message) {
      await setState(tabId, false);
      await deps.store.setNote(tabId, message);
    },

    note: (tabId, message) => deps.store.setNote(tabId, message),

    async start(tabId) {
      const problem = await deps.configurationProblem();
      if (problem) return { ok: false, reason: 'not_configured', message: problem };
      const excluded = await deps.siteExcluded?.(tabId);
      if (excluded) return { ok: false, reason: 'excluded', message: excluded };
      const connected = await deps.connectTab(tabId);
      if (!connected.ok) return connected;
      try {
        await deps.insertCss(tabId);
      } catch (error) {
        ignore('insertCSS')(error); // the tab navigated or closed meanwhile
        return { ok: false, reason: 'inject_failed', message: UNPREPARED_TEXT };
      }
      const style =
        typeof deps.defaultStyle === 'function' ? await deps.defaultStyle() : deps.defaultStyle;
      const theme = (await deps.theme?.()) ?? DEFAULT_THEME;
      const targetLang = (await deps.targetLang?.()) ?? DEFAULT_TARGET;
      if (!deps.send(tabId, { type: 'page/start', mode: 'inline', style, theme, targetLang })) {
        return { ok: false, reason: 'timeout', message: UNPREPARED_TEXT };
      }
      await setState(tabId, true);
      return { ok: true, translating: true };
    },

    async restore(tabId) {
      // If the worker restarted, the old Port is gone but the page may still show translations:
      // connectTab re-injects, and WXT retires the old instance, which restores the page itself.
      const connected = await deps.connectTab(tabId);
      if (connected.ok) deps.send(tabId, { type: 'page/restore' });
      await deps.removeCss(tabId).catch(ignore('removeCSS'));
      await setState(tabId, false);
      return connected.ok ? { ok: true, translating: false } : connected;
    },

    async toggle(tabId) {
      return (await deps.store.get(tabId)) ? control.restore(tabId) : control.start(tabId);
    },

    async forget(tabId) {
      const { store } = deps;
      if ((await store.get(tabId)) || (await store.getError(tabId)) || (await store.getNote(tabId)))
        await setState(tabId, false);
    },
  };
  return control;
}
