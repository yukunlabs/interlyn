import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';

/** The commands from wxt.config.ts the pages show (the user may have rebound them). */
const COMMANDS = {
  toggle: 'toggle-translation',
  split: 'toggle-split',
  learn: 'toggle-learning',
} as const;

export type Shortcuts = Partial<Record<keyof typeof COMMANDS, string>>;

/** The current key bindings, as Chrome shows them ("⌥T" on macOS, "Alt+T" elsewhere). */
export function useShortcuts(): Shortcuts {
  const [shortcuts, setShortcuts] = useState<Shortcuts>({});
  useEffect(() => {
    let active = true;
    void browser.commands.getAll().then((commands) => {
      if (!active) return;
      const found: Shortcuts = {};
      for (const [key, name] of Object.entries(COMMANDS) as Array<[keyof Shortcuts, string]>) {
        const shortcut = commands.find((c) => c.name === name)?.shortcut;
        if (shortcut) found[key] = shortcut;
      }
      setShortcuts(found);
    });
    return () => {
      active = false;
    };
  }, []);
  return shortcuts;
}

/** The name of the Option / Alt key on this computer. */
export const ALT_KEY = /Mac/i.test(navigator.platform) ? 'Option' : 'Alt';
