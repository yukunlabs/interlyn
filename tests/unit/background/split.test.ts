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

  it('opens one copy when the shortcut is pressed twice', async () => {
    const t = setup();
    const [first, second] = await Promise.all([t.split.toggle(10), t.split.toggle(10)]);
    expect([first, second]).toEqual([
      { ok: true, split: true },
      { ok: true, split: true },
    ]);
    expect(t.deps.createTab).toHaveBeenCalledOnce();
  });

  it('leaves the page alone when the split was closed while its copy was loading', async () => {
    let loaded!: () => void;
    const t = setup({ waitForComplete: () => new Promise<void>((resolve) => (loaded = resolve)) });
    const entering = t.split.enter(10);
    await vi.waitFor(() => expect(loaded).toBeTypeOf('function'));
    await t.split.toggle(10);
    const before = t.sent.length;
    loaded();
    expect(await entering).toEqual({ ok: true, split: false });
    expect(t.sent).toHaveLength(before); // nothing started, nothing restored a second time
    expect(t.deps.removeTab).toHaveBeenCalledOnce();
  });

  it('closes the copy and explains when a side cannot be prepared', async () => {
    const t = setup({ insertCss: vi.fn(() => Promise.reject(new Error('tab navigated'))) });
    expect(await t.split.enter(10)).toMatchObject({ ok: false, reason: 'inject_failed' });
    expect(t.deps.removeTab).toHaveBeenCalledWith(20);
    expect(await t.split.isSplit(10)).toBe(false);
  });

  it('gives the window its size back when the copy cannot open or is closed', async () => {
    const full = { left: 0, top: 0, width: 1400, height: 900 };
    const noSplitApi = { createTab: vi.fn(() => Promise.reject(new Error('unsupported'))) };
    const failing = setup({
      ...noSplitApi,
      createWindow: vi.fn(() => Promise.reject(new Error('no window'))),
    });
    expect(await failing.split.enter(10)).toMatchObject({ ok: false });
    expect(failing.deps.updateWindow).toHaveBeenLastCalledWith(1, full);
    expect(await failing.split.isSplit(10)).toBe(false);

    const closed = setup(noSplitApi);
    await closed.split.enter(10);
    await closed.split.onTabRemoved(30);
    expect(closed.deps.updateWindow).toHaveBeenLastCalledWith(1, full);
  });

  it('translates only the copy again when the glossary changed', async () => {
    const t = setup();
    expect(await t.split.refresh(10)).toBe(false);
    await t.split.enter(10);
    t.sent.length = 0;
    expect(await t.split.refresh(20)).toBe(true);
    // Starting the original again would reload a PDF's viewer and lose the reader's place.
    expect(t.sent.map(([tab, m]) => [tab, m.type === 'page/start' && m.mode])).toEqual([
      [20, 'replace'],
    ]);
    expect(t.deps.createTab).toHaveBeenCalledOnce();
  });
});
