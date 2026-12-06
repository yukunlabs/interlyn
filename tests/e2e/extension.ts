import { resolve } from 'node:path';

import { chromium, test as base, type BrowserContext, type Worker } from '@playwright/test';

/** Derived from the public `key` in wxt.config.ts; must never change. */
export const EXPECTED_EXTENSION_ID = 'fdkcigajpggjdijmpmfambcgfkdhjpkh';

const ROOT = resolve(import.meta.dirname, '../..');
/** `pnpm build` output (what users load). */
export const PROD_BUILD_DIR = resolve(ROOT, 'dist/interlyn-chrome-mv3');
/** `pnpm build:e2e` output: identical production code + host permissions for 127.0.0.1/localhost. */
export const E2E_BUILD_DIR = resolve(ROOT, 'dist/interlyn-chrome-mv3-e2e');

export async function launchWithExtension(extensionDir: string): Promise<BrowserContext> {
  return chromium.launchPersistentContext('', {
    // Playwright's bundled Chromium (new headless) still supports --load-extension.
    channel: 'chromium',
    args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`],
  });
}

export async function getServiceWorker(context: BrowserContext): Promise<Worker> {
  const existing = context.serviceWorkers().find((w) => w.url().startsWith('chrome-extension://'));
  return existing ?? context.waitForEvent('serviceworker');
}

export function extensionIdOf(worker: Worker): string {
  return new URL(worker.url()).host;
}

export const test = base.extend<{
  context: BrowserContext;
  serviceWorker: Worker;
  extensionId: string;
}>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring form.
  context: async ({}, use) => {
    const context = await launchWithExtension(E2E_BUILD_DIR);
    try {
      // On first install Chrome may reuse the newest tab for the options page. Let that
      // navigation finish choosing its tab before any fixture pages are created.
      const worker = await getServiceWorker(context);
      const options = `chrome-extension://${extensionIdOf(worker)}/options.html`;
      await base.expect
        .poll(() => context.pages().some((page) => page.url() === options), { timeout: 20_000 })
        .toBe(true);
      await use(context);
    } finally {
      await context.close();
    }
  },
  serviceWorker: async ({ context }, use) => {
    await use(await getServiceWorker(context));
  },
  extensionId: async ({ serviceWorker }, use) => {
    await use(extensionIdOf(serviceWorker));
  },
});

export const expect = test.expect;
