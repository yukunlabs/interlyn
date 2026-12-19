/**
 * The background's browser-facing state: per-tab translation state and split pairs in
 * `storage.session` (they survive service-worker restarts and end with the browser session),
 * key/value adapters for the ChatGPT sign-in, the toolbar badge, and waiting for a tab to load.
 */

import { browser } from 'wxt/browser';

import type { KeyValue } from './auth/chatgpt-auth';
import type { SplitPair, SplitStore } from './split-manager';
import type { TabStateStore } from './tab-control';

const TAB_KEY = 'tab:';

/** A message per tab, under `<prefix><tab id>`. */
const tabText = (prefix: string) => ({
  get: async (tabId: number) => {
    const key = `${prefix}${tabId}`;
    const value: unknown = (await browser.storage.session.get(key))[key];
    return typeof value === 'string' ? value : null;
  },
  set: async (tabId: number, message: string | null) => {
    const key = `${prefix}${tabId}`;
    if (message) await browser.storage.session.set({ [key]: message });
    else await browser.storage.session.remove(key);
  },
});
const tabErrors = tabText('tab-error:');
const tabNotes = tabText('tab-note:');

export const tabStateStore: TabStateStore = {
  async get(tabId) {
    const key = `${TAB_KEY}${tabId}`;
    return (await browser.storage.session.get(key))[key] === true;
  },
  async set(tabId, translating) {
    const key = `${TAB_KEY}${tabId}`;
    if (translating) await browser.storage.session.set({ [key]: true });
    else await browser.storage.session.remove(key);
  },
  getError: tabErrors.get,
  setError: tabErrors.set,
  getNote: tabNotes.get,
  setNote: tabNotes.set,
};

/** Tabs that are translated inline right now. */
export async function translatingTabIds(): Promise<number[]> {
  return Object.keys(await browser.storage.session.get(null))
    .filter((key) => key.startsWith(TAB_KEY))
    .map((key) => Number(key.slice(TAB_KEY.length)))
    .filter((id) => Number.isInteger(id));
}

/**
 * Split pairs: `split:<left>` → pair, `split-of:<either tab>` → left. Kept in memory as well —
 * every scroll and hover relay looks its pair up — and in storage.session, which the next
 * service-worker instance reads from. This worker is the only writer.
 */
const pairsByTab = new Map<number, SplitPair | null>();

const isPair = (value: unknown): value is SplitPair =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as SplitPair).left === 'number' &&
  typeof (value as SplitPair).right === 'number' &&
  typeof (value as SplitPair).url === 'string';

async function readPair(tabId: number): Promise<SplitPair | null> {
  const ofKey = `split-of:${tabId}`;
  const left: unknown = (await browser.storage.session.get(ofKey))[ofKey];
  if (typeof left !== 'number') return null;
  const pairKey = `split:${left}`;
  const pair: unknown = (await browser.storage.session.get(pairKey))[pairKey];
  return isPair(pair) ? pair : null;
}

export const splitStore: SplitStore = {
  async byTab(tabId) {
    if (pairsByTab.has(tabId)) return pairsByTab.get(tabId)!;
    const pair = await readPair(tabId);
    // A save or remove that landed while storage was being read is newer: keep it.
    if (!pairsByTab.has(tabId)) pairsByTab.set(tabId, pair);
    return pairsByTab.get(tabId)!;
  },
  async save(pair) {
    pairsByTab.set(pair.left, pair);
    pairsByTab.set(pair.right, pair);
    await browser.storage.session.set({
      [`split:${pair.left}`]: pair,
      [`split-of:${pair.left}`]: pair.left,
      [`split-of:${pair.right}`]: pair.left,
    });
  },
  async remove(pair) {
    pairsByTab.set(pair.left, null);
    pairsByTab.set(pair.right, null);
    await browser.storage.session.remove([
      `split:${pair.left}`,
      `split-of:${pair.left}`,
      `split-of:${pair.right}`,
    ]);
  },
};

/** Every open split view. */
export async function splitPairs(): Promise<SplitPair[]> {
  const stored = await browser.storage.session.get(null);
  return Object.entries(stored).flatMap(([key, pair]) =>
    key.startsWith('split:') && isPair(pair) ? [pair] : [],
  );
}

export function keyValue(area: 'local' | 'session'): KeyValue {
  const storage = browser.storage[area];
  return {
    get: async (key) => (await storage.get(key))[key],
    set: (key, value) => storage.set({ [key]: value }),
    remove: (key) => storage.remove(key),
  };
}

const BADGE = { on: { text: 'T', color: '#0a6cff' }, error: { text: '!', color: '#d70015' } };

export async function setBadge(tabId: number, state: 'on' | 'off' | 'error'): Promise<void> {
  if (state === 'off') {
    await browser.action.setBadgeText({ tabId, text: '' });
    return;
  }
  await browser.action.setBadgeText({ tabId, text: BADGE[state].text });
  await browser.action.setBadgeBackgroundColor({ tabId, color: BADGE[state].color });
}

/** How long to wait for a tab (the split view's copy) to load before going ahead anyway. */
const LOAD_TIMEOUT_MS = 20_000;

/** Resolves when `tabId` finished loading `url` (or anything after a fresh navigation). */
export function waitForComplete(tabId: number, url: string): Promise<void> {
  return new Promise<void>((resolve) => {
    let sawLoading = false;
    const done = () => {
      clearTimeout(timer);
      browser.tabs.onUpdated.removeListener(listener);
      browser.tabs.onRemoved.removeListener(onRemoved);
      resolve();
    };
    const onRemoved = (id: number) => {
      if (id === tabId) done();
    };
    const listener = (id: number, change: { status?: string }, tab: { url?: string }) => {
      if (id !== tabId) return;
      if (change.status === 'loading') sawLoading = true;
      if (change.status === 'complete' && (sawLoading || tab.url === url)) done();
    };
    const timer = setTimeout(done, LOAD_TIMEOUT_MS);
    browser.tabs.onUpdated.addListener(listener);
    browser.tabs.onRemoved.addListener(onRemoved);
    void browser.tabs.get(tabId).then((tab) => {
      // Already on its way: a redirect will complete under another address.
      if (tab.status === 'loading') sawLoading = true;
      if (tab.status === 'complete' && tab.url === url) done();
    }, done);
  });
}
