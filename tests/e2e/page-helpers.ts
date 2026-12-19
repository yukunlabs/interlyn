import type { BrowserContext, Page } from '@playwright/test';

import type { SplitToggleResult, TabToggleResult } from '../../src/shared/messages';
import { expect } from './extension';
import { FIXTURE_PORT } from './fixture-server';

export const fixtureUrl = (name: string) => `http://127.0.0.1:${FIXTURE_PORT}/${name}`;

/** An extension page used to talk to the background the way the popup does. */
export async function openExtensionPage(
  context: BrowserContext,
  extensionId: string,
): Promise<Page> {
  const page = await context.newPage();
  const url = `chrome-extension://${extensionId}/popup.html`;
  await page.goto(url);
  return page;
}

export async function tabIdOf(extensionPage: Page, url: string): Promise<number> {
  const id = await extensionPage.evaluate(async (u) => {
    const [tab] = await chrome.tabs.query({ url: u });
    return tab?.id;
  }, url);
  if (id === undefined) throw new Error(`no tab for ${url}`);
  return id;
}

export async function toggle(extensionPage: Page, tabId: number): Promise<TabToggleResult> {
  return extensionPage.evaluate(
    (id) => chrome.runtime.sendMessage<object, TabToggleResult>({ type: 'tab/toggle', tabId: id }),
    tabId,
  );
}

/** Recycles the service worker, as Chrome does with an idle one; the pages stay as they are. */
export async function stopWorker(ext: Page, extensionId: string) {
  const cdp = await ext.context().newCDPSession(ext);
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.stopAllWorkers');
  await expect
    .poll(async () =>
      (await cdp.send('Target.getTargets')).targetInfos.some(
        (t) =>
          t.type === 'service_worker' && t.url.startsWith(`chrome-extension://${extensionId}/`),
      ),
    )
    .toBe(false);
  await cdp.detach();
}

/** Opens `name` from tests/fixtures/pages with every non-local request blocked. */
export async function openFixture(context: BrowserContext, name: string): Promise<Page> {
  const page = await context.newPage();
  await page.route(
    (url) => url.hostname !== '127.0.0.1',
    (route) => route.abort(),
  );
  await page.goto(fixtureUrl(name));
  return page;
}

/** Seed this isolated browser profile before exercising the extension entry points. */
export async function saveSettings(extensionPage: Page, settings: Record<string, unknown>) {
  await extensionPage.evaluate((value) => chrome.storage.local.set({ settings: value }), settings);
}

/** Turns translation on for `page` (via the background, like the popup button). Mock engine by default. */
export async function translate(
  context: BrowserContext,
  extensionId: string,
  page: Page,
  settings: Record<string, unknown> = { engine: 'mock' },
) {
  const ext = await openExtensionPage(context, extensionId);
  await saveSettings(ext, settings);
  const tabId = await tabIdOf(ext, page.url());
  const result = await toggle(ext, tabId);
  if (!result.ok) throw new Error(`toggle failed: ${result.message}`);
  await page.bringToFront();
  return { ext, tabId };
}

export const countTranslations = (page: Page) => page.locator('interlyn-tr').count();

/** Opens or closes a split view for `tabId` (via the background, like the popup button). */
export async function toggleSplit(ext: Page, tabId: number) {
  return ext.evaluate(
    (id) =>
      chrome.runtime.sendMessage<object, SplitToggleResult>({ type: 'split/toggle', tabId: id }),
    tabId,
  );
}

/** The split view's copy: the other tab showing the same URL (not just "the next page"). */
export async function copyOf(context: BrowserContext, left: Page): Promise<Page> {
  let copy: Page | undefined;
  await expect
    .poll(() => {
      copy = context.pages().find((p) => p !== left && p.url() === left.url());
      return copy !== undefined;
    })
    .toBe(true);
  return copy!;
}
