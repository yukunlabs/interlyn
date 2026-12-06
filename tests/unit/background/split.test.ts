// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import {
  createSplitManager,
  type SplitDeps,
  type SplitPair,
} from '../../../src/background/split-manager';
import type { B2C } from '../../../src/shared/messages';

const URL_A = 'https://example.dev/a';

function setup(overrides: Partial<SplitDeps> = {}) {
  const pairs = new Map<number, SplitPair>();
  const sent: Array<[number, B2C]> = [];
  const deps: SplitDeps = {
    getTab: vi.fn((id: number) => Promise.resolve({ id, url: URL_A, windowId: 1 })),
    createTab: vi.fn(() => Promise.resolve({ id: 20, windowId: 1 })),
    removeTab: vi.fn(() => Promise.resolve()),
    updateTab: vi.fn(() => Promise.resolve()),
    getWindow: vi.fn(() => Promise.resolve({ id: 1, left: 0, top: 0, width: 1400, height: 900 })),
    createWindow: vi.fn(() => Promise.resolve({ id: 2, tabs: [{ id: 30, windowId: 2 }] })),
    updateWindow: vi.fn(() => Promise.resolve()),
    removeWindow: vi.fn(() => Promise.resolve()),
    hasHostPermission: vi.fn(() => Promise.resolve(true)),
    waitForComplete: vi.fn(() => Promise.resolve()),
    connectTab: vi.fn(() => Promise.resolve({ ok: true as const, alreadyConnected: false })),
    send: vi.fn((tabId: number, message: B2C) => {
      sent.push([tabId, message]);
      return true;
    }),
    insertCss: vi.fn(() => Promise.resolve()),
    removeCss: vi.fn(() => Promise.resolve()),
    setBadge: vi.fn(() => Promise.resolve()),
    restoreInline: vi.fn(() => Promise.resolve()),
    configurationProblem: vi.fn(() => Promise.resolve(null)),
    reportError: vi.fn(() => Promise.resolve()),
    store: {
      byTab: (tabId) =>
        Promise.resolve(
          [...pairs.values()].find((p) => p.left === tabId || p.right === tabId) ?? null,
        ),
      save: (pair) => Promise.resolve(void pairs.set(pair.left, pair)),
      remove: (pair) => Promise.resolve(void pairs.delete(pair.left)),
    },
    log: { info: () => {}, warn: () => {} },
    ...overrides,
  };
  return { split: createSplitManager(deps), deps, pairs, sent };
}

describe('split view', () => {
  it('sends an original-page jump only from the translated copy, falling back if its peer disconnected', async () => {
    const openOriginalPage = vi.fn(() => Promise.resolve());
    const t = setup({
      openOriginalPage,
      send: (_tab, message) => message.type !== 'split/pdf-page',
    });
    await t.split.enter(10);
    const jump = { type: 'split/pdf-page', page: 3 } as const;
    await t.split.relay(10, jump);
    await t.split.relay(99, jump);
    expect(openOriginalPage).not.toHaveBeenCalled();
    await t.split.relay(20, jump);
    expect(openOriginalPage).toHaveBeenCalledExactlyOnceWith(10, URL_A, 3);
  });

  it('falls back to two side-by-side windows when the Split View API is missing', async () => {
    const t = setup({
      createTab: vi.fn(() => Promise.reject(new Error("Unexpected property: 'splitWithTabId'"))),
    });
    expect(await t.split.enter(10)).toEqual({ ok: true, split: true });
    expect(t.deps.updateWindow).toHaveBeenCalledWith(1, {
      left: 0,
      top: 0,
      width: 700,
      height: 900,
      state: 'normal',
    });
    expect(t.deps.createWindow).toHaveBeenCalledWith({
      url: URL_A,
      left: 700,
      top: 0,
      width: 700,
      height: 900,
      focused: false,
    });
    await t.split.exit(30);
    expect(t.deps.removeWindow).toHaveBeenCalledWith(2);
    expect(t.deps.updateWindow).toHaveBeenLastCalledWith(1, {
      left: 0,
      top: 0,
      width: 1400,
      height: 900,
    });
  });

  it('follows the original to a new page, and ends when the user unsplits or closes the copy', async () => {
    const t = setup();
    await t.split.enter(10);
    await t.split.onTabUpdated(10, { status: 'complete' }, `${URL_A}#section-2`); // scrolled: same page
    expect(t.deps.updateTab).not.toHaveBeenCalled();
    await t.split.onTabUpdated(10, { status: 'complete' }, 'https://example.dev/b');
    expect(t.deps.updateTab).toHaveBeenCalledWith(20, { url: 'https://example.dev/b' });
    expect(t.pairs.get(10)?.url).toBe('https://example.dev/b');

    await t.split.onTabUpdated(20, { splitViewId: -1 });
    expect(await t.split.isSplit(10)).toBe(false);
    expect(t.deps.removeTab).not.toHaveBeenCalled(); // unsplit keeps both tabs

    await t.split.enter(10);
    await t.split.onTabRemoved(20);
    expect(await t.split.isSplit(10)).toBe(false);
    expect(t.sent.at(-1)).toEqual([10, { type: 'page/restore' }]);
  });
});
