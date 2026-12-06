import type { browser } from 'wxt/browser';

declare global {
  /**
   * The `chrome` namespace, for code that Playwright / CDP evaluates *inside* extension pages
   * or content-script worlds (tests/e2e, scripts/). Extension source code must import
   * `browser` from 'wxt/browser' instead (enforced by eslint.config.js).
   */
  const chrome: typeof browser;
}

export {};
