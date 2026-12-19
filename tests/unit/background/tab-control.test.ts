// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { createTabControl, type TabControlDeps } from '../../../src/background/tab-control';

function setup(overrides: Partial<TabControlDeps> = {}) {
  const translating = new Set<number>();
  const errors = new Map<number, string>();
  const deps: TabControlDeps = {
    connectTab: () => Promise.resolve({ ok: true, alreadyConnected: false }),
    send: vi.fn(() => true),
    insertCss: () => Promise.resolve(),
    removeCss: () => Promise.resolve(),
    setBadge: vi.fn(() => Promise.resolve()),
    configurationProblem: () => Promise.resolve(null),
    store: {
      get: (id) => Promise.resolve(translating.has(id)),
      set: (id, on) => Promise.resolve(void (on ? translating.add(id) : translating.delete(id))),
      getError: (id) => Promise.resolve(errors.get(id) ?? null),
      setError: (id, text) =>
        Promise.resolve(void (text ? errors.set(id, text) : errors.delete(id))),
    },
    log: { info: () => {}, warn: () => {} },
    defaultStyle: 'faithful',
    ...overrides,
  };
  return { control: createTabControl(deps), deps };
}

describe('tab control', () => {
  it('explains a page that went away while it was being prepared', async () => {
    const t = setup({ insertCss: () => Promise.reject(new Error('No tab with id: 1')) });
    expect(await t.control.start(1)).toMatchObject({ ok: false, reason: 'inject_failed' });
    expect(await t.control.isTranslating(1)).toBe(false);
  });
});
