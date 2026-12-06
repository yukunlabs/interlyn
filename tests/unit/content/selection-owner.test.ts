import { describe, expect, it, vi } from 'vitest';

import { claimSelection, selectionClaimed } from '../../../src/content/selection-owner';

describe('selection ownership', () => {
  const translator = () => ({ start: vi.fn(), stop: vi.fn(), translateNow: vi.fn() });

  it('routes frame commands to the current owner and unregisters the listener on takeover', () => {
    const first = translator();
    const next = translator();
    const unlisten = vi.fn();
    const listen = vi.fn((_receive: () => void) => unlisten);
    claimSelection(first, () => true, listen);
    listen.mock.calls[0]![0]();
    expect(first.translateNow).toHaveBeenCalledWith('');
    claimSelection(next);
    expect(unlisten).toHaveBeenCalledOnce();
    delete (globalThis as Record<symbol, unknown>)[Symbol.for('interlyn.selection')];
  });

  it('one owner per page; a script orphaned by an update does not block the new one', () => {
    const KEY = Symbol.for('interlyn.selection');
    const holder = globalThis as Record<symbol, unknown>;
    // What an older version left behind: the bare translator, its extension context gone.
    const old = translator();
    holder[KEY] = old;
    expect(selectionClaimed()).toBe(false);

    let valid = true;
    const first = translator();
    claimSelection(first, () => valid);
    expect(old.stop).toHaveBeenCalled();
    expect(first.start).toHaveBeenCalled();
    expect(selectionClaimed()).toBe(true);

    valid = false; // the extension was reloaded
    expect(selectionClaimed()).toBe(false);
    const second = translator();
    claimSelection(second);
    expect(first.stop).toHaveBeenCalled();
    delete holder[KEY];
  });
});
