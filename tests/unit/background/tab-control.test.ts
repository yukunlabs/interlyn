// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { createTabControl, type TabControlDeps } from '../../../src/background/tab-control';

function setup(overrides: Partial<TabControlDeps> = {}) {
  const translating = new Set<number>();
  const errors = new Map<number, string>();
  const notes = new Map<number, string>();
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
      getNote: (id) => Promise.resolve(notes.get(id) ?? null),
      setNote: (id, text) => Promise.resolve(void (text ? notes.set(id, text) : notes.delete(id))),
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

  it('keeps a note apart from errors, and on the running translation', async () => {
    const { control, deps } = setup();
    await control.start(1);
    await control.note(1, 'no text');
    expect(await control.lastNote(1)).toBe('no text');
    expect(await control.lastError(1)).toBeNull();
    expect(await control.isTranslating(1)).toBe(true);
    expect(deps.setBadge).toHaveBeenLastCalledWith(1, 'on');

    await control.reportError(1, 'wrong key');
    await control.note(1, null);
    expect(await control.lastNote(1)).toBeNull();
    expect(await control.lastError(1)).toBe('wrong key');
  });

  it('drops the note when the page goes away or is translated anew', async () => {
    const { control } = setup();
    await control.notice(1, 'already in English');
    expect(await control.isTranslating(1)).toBe(false);
    expect(await control.lastNote(1)).toBe('already in English');
    await control.forget(1);
    expect(await control.lastNote(1)).toBeNull();

    await control.notice(1, 'already in English');
    await control.start(1);
    expect(await control.lastNote(1)).toBeNull();
  });
});
