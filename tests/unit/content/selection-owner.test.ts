import { describe, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';

import { createSelectionTranslator, type Ask } from '../../../src/content/selection';
import { claimSelection, selectionClaimed } from '../../../src/content/selection-owner';
import {
  askSelection,
  isB2C,
  onFrameSelection,
  onTabDelivery,
  wrapPort,
} from '../../../src/shared/messages';
import { loadHtml } from '../helpers/dom';
import { createPortPair } from '../helpers/fake-port';

describe('selection ownership', () => {
  const translator = () => ({
    start: vi.fn(),
    stop: vi.fn(),
    translateNow: vi.fn(),
    explain: vi.fn(),
    close: vi.fn(),
  });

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

describe('a script orphaned by an extension reload', () => {
  const translator = () => ({
    start: vi.fn(),
    stop: vi.fn(),
    translateNow: vi.fn(),
    explain: vi.fn(),
    close: vi.fn(),
  });

  /** Chrome removes `runtime` (or, depending on timing, its events) from such a script. */
  async function orphaned(runtime: unknown, run: () => void | Promise<void>) {
    const original = Object.getOwnPropertyDescriptor(browser, 'runtime')!;
    Object.defineProperty(browser, 'runtime', { value: runtime, configurable: true });
    try {
      await run();
    } finally {
      Object.defineProperty(browser, 'runtime', original);
      delete (globalThis as Record<symbol, unknown>)[Symbol.for('interlyn.selection')];
    }
  }

  it.each([
    ['runtime removed', undefined],
    ['events removed', {}],
  ])('stops cleanly (%s)', async (_label, runtime) => {
    const orphan = translator();
    const owner = claimSelection(orphan, () => true, onFrameSelection);
    const stopDelivery = onTabDelivery(() => {});
    await orphaned(runtime, () => {
      expect(() => owner.stop()).not.toThrow();
      expect(orphan.stop).toHaveBeenCalled(); // its page listeners are gone too
      expect(() => stopDelivery()).not.toThrow();
    });
  });

  it('reports a lost channel instead of throwing when asked to translate', async () => {
    const onClosed = vi.fn();
    const ask = { type: 'translate', text: 'Hello', context: '' } as const;
    await orphaned(undefined, async () => {
      expect(() => askSelection(ask, vi.fn(), onClosed)).not.toThrow();
      await Promise.resolve();
      expect(onClosed).toHaveBeenCalledOnce(); // the bubble shows an error, not "Translating…"
    });
  });

  it('reads its Port closing without a runtime', async () => {
    const { content } = createPortPair('interlyn/content');
    const port = wrapPort(content.asPortLike(), { isIncoming: isB2C });
    const closed = vi.fn();
    port.onDisconnect(closed);
    await orphaned(undefined, () => {
      expect(() => content.simulateRemoteDisconnect()).not.toThrow();
    });
    expect(closed).toHaveBeenCalledWith(undefined);
    expect(port.connected).toBe(false);
  });

  it('keeps its "reload the page" message on screen when the reader presses Translate', async () => {
    const doc = loadHtml('<p>Birds return in spring.</p>');
    // The channel to the extension is gone: the ask reports it closed.
    const ask = vi.fn<Ask>((_ask, _reply, onClosed) => {
      queueMicrotask(onClosed);
      return () => {};
    });
    const selection = createSelectionTranslator({ doc, ask, isValid: () => false });
    selection.start();
    const range = doc.createRange();
    range.selectNodeContents(doc.querySelector('p')!);
    doc.defaultView!.getSelection()!.addRange(range);
    selection.translateNow(''); // what the button does on mousedown
    await Promise.resolve();
    const bubble = doc.querySelector('interlyn-bubble')!;
    expect(bubble.shadowRoot!.textContent).toContain('Reload the page');

    for (const type of ['mousedown', 'mouseup']) {
      const event = new doc.defaultView!.MouseEvent(type, { bubbles: true, composed: true });
      Object.defineProperty(event, 'isTrusted', { value: true });
      bubble.dispatchEvent(event);
    }
    expect(bubble.isConnected).toBe(true);
    selection.stop();
  });

  it('shows nothing once stopped, even for a selection made just before', async () => {
    const doc = loadHtml('<p>Birds return in spring.</p>');
    const rect = vi
      .spyOn(doc.defaultView!.Range.prototype, 'getBoundingClientRect')
      .mockReturnValue({
        left: 10,
        top: 10,
        right: 90,
        bottom: 30,
        width: 80,
        height: 20,
      } as DOMRect);
    const selection = createSelectionTranslator({
      doc,
      ask: vi.fn<Ask>(),
      request: () => Promise.resolve({ targetLang: 'zh-CN' } as never),
      pageLanguage: () => Promise.resolve('en'),
    });
    selection.start();
    const range = doc.createRange();
    range.selectNodeContents(doc.querySelector('p')!);
    doc.defaultView!.getSelection()!.addRange(range);
    const mouseUp = () => {
      const event = new doc.defaultView!.MouseEvent('mouseup', { bubbles: true });
      Object.defineProperty(event, 'isTrusted', { value: true });
      doc.querySelector('p')!.dispatchEvent(event);
    };
    const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

    mouseUp();
    await settle();
    expect(doc.querySelector('interlyn-bubble')).not.toBeNull(); // the Translate button
    selection.stop();
    expect(doc.querySelector('interlyn-bubble')).toBeNull();

    selection.start();
    mouseUp();
    selection.stop(); // e.g. a newer script takes over within the same tick
    await settle();
    expect(doc.querySelector('interlyn-bubble')).toBeNull();
    rect.mockRestore();
  });

  it('a cancelled ask never reports closed', async () => {
    const onClosed = vi.fn();
    await orphaned(undefined, async () => {
      const cancel = askSelection(
        { type: 'translate', text: 'Hi', context: '' },
        vi.fn(),
        onClosed,
      );
      cancel();
      await Promise.resolve();
    });
    expect(onClosed).not.toHaveBeenCalled();
  });

  it('closes its Port without throwing when Chrome refuses', () => {
    const { content } = createPortPair('interlyn/content');
    const port = wrapPort(content.asPortLike(), { isIncoming: isB2C });
    const unsubscribe = port.onMessage(() => {});
    const invalidated = () => {
      throw new Error('Extension context invalidated.');
    };
    content.disconnect = invalidated;
    content.onMessage.removeListener = invalidated;
    expect(() => unsubscribe()).not.toThrow();
    expect(() => port.disconnect()).not.toThrow();
    expect(port.connected).toBe(false);
  });

  it('stops offering selection translation at the next selection', () => {
    const doc = loadHtml('<p>Birds return in spring.</p>');
    const isValid = vi.fn(() => false);
    const selection = createSelectionTranslator({ doc, ask: vi.fn<Ask>(), isValid });
    selection.start();
    const mouseUp = () => {
      const event = new doc.defaultView!.MouseEvent('mouseup', { bubbles: true });
      Object.defineProperty(event, 'isTrusted', { value: true }); // the reader's own input
      doc.querySelector('p')!.dispatchEvent(event);
    };
    mouseUp();
    expect(isValid).toHaveBeenCalledOnce();
    mouseUp(); // its listeners are gone
    expect(isValid).toHaveBeenCalledOnce();
  });
});
