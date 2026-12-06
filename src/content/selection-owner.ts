/**
 * One selection translator per page. Our content scripts share the extension's isolated world, so
 * the selection-only script (registered on every page when enabled) and the page-translation
 * script can see each other here: the newest one takes over and the previous one stops.
 */

import type { SelectionTranslator } from './selection';

const KEY = Symbol.for('interlyn.selection');
interface Claim {
  translator: SelectionTranslator;
  /** False once the extension was reloaded or updated (an orphaned script). */
  isValid: () => boolean;
}
/** Older versions stored the translator itself; treat that as an orphan. */
type Holder = { [KEY]?: Claim | SelectionTranslator };

const claimOf = (value: Holder[typeof KEY]): Claim | null =>
  value && 'isValid' in value && typeof value.isValid === 'function' ? value : null;

export function claimSelection(
  translator: SelectionTranslator,
  isValid: () => boolean = () => true,
  listen?: (receive: () => void) => () => void,
): SelectionTranslator {
  const holder = globalThis as Holder;
  const previous = holder[KEY];
  try {
    (claimOf(previous)?.translator ?? (previous as SelectionTranslator | undefined))?.stop();
  } catch {
    // an orphaned script may fail to clean up; it is replaced either way
  }
  const unlisten = listen?.(() => {
    if (isValid()) translator.translateNow('');
  });
  const owner = unlisten
    ? {
        ...translator,
        stop() {
          unlisten();
          translator.stop();
        },
      }
    : translator;
  holder[KEY] = { translator: owner, isValid };
  translator.start();
  return owner;
}

/** True when a live script (not one orphaned by an update) already handles selections here. */
export function selectionClaimed(): boolean {
  const claim = claimOf((globalThis as Holder)[KEY]);
  try {
    return claim !== null && claim.isValid();
  } catch {
    return false;
  }
}
