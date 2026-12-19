import { expect, it, vi } from 'vitest';

import { createScrollSync } from '../../../src/content/scroll-sync';

it('does not send back the position it was just given', () => {
  const listeners = new Map<string, (event: unknown) => void>();
  const frames: Array<(() => void) | null> = [];
  const win = {
    document: { scrollingElement: { scrollHeight: 5_000 } },
    innerHeight: 800,
    scrollY: 1_000,
    addEventListener: (type: string, listener: (event: unknown) => void) =>
      listeners.set(type, listener),
    requestAnimationFrame: (run: () => void) => frames.push(run),
    cancelAnimationFrame: (id: number) => (frames[id - 1] = null),
    scrollTo: ({ top }: { top: number }) => (win.scrollY = top),
  };
  const send = vi.fn();
  const sync = createScrollSync({
    win: win as unknown as Window,
    boxes: () => [],
    send,
    now: () => 0,
  });
  sync.start();
  const scrolled = () => {
    listeners.get('wheel')!({ target: win.document });
    listeners.get('scroll')!({ target: win.document });
  };
  scrolled();
  sync.apply({ ids: [], offset: 0, ratio: 0.5 }); // the other side moved before the next frame
  for (const run of frames.splice(0)) run?.();
  expect(win.scrollY).toBe(2_100);
  expect(send).not.toHaveBeenCalled();

  scrolled(); // the reader goes on here
  for (const run of frames.splice(0)) run?.();
  expect(send).toHaveBeenCalledOnce();
});
