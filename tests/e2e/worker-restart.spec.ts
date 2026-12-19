import type { Page } from '@playwright/test';

import { MOCK_PREFIX } from '../../src/background/engines/mock';
import { expect, test } from './extension';
import {
  copyOf,
  countTranslations,
  fixtureUrl,
  openExtensionPage,
  openFixture,
  saveSettings,
  stopWorker,
  tabIdOf,
  toggleSplit,
  translate,
} from './page-helpers';

/** Chrome stops an idle service worker after about 30 seconds: every open page outlives it. */
const isTranslating = (ext: Page, tabId: number) =>
  ext.evaluate(
    async (id) =>
      (
        await chrome.runtime.sendMessage<object, { translating: boolean }>({
          type: 'tab/state',
          tabId: id,
        })
      ).translating,
    tabId,
  );

test('a translated page follows the style settings after the worker went idle', async ({
  context,
  extensionId,
}) => {
  const page = await openFixture(context, 'article.html');
  const { ext } = await translate(context, extensionId, page);
  await expect.poll(() => countTranslations(page)).toBe(2);
  await stopWorker(ext, extensionId);
  await saveSettings(ext, { engine: 'mock', learningMode: true });
  await expect(page.locator('html')).toHaveAttribute('data-interlyn-learning', 'blur');
});

test('an app changing its address keeps its translation state; leaving the page ends it', async ({
  context,
  extensionId,
}) => {
  const page = await openFixture(context, 'article.html');
  const { ext, tabId } = await translate(context, extensionId, page);
  await expect.poll(() => countTranslations(page)).toBe(2);
  await stopWorker(ext, extensionId);
  await page.evaluate(() => history.pushState({}, '', '?view=2'));
  await expect
    .poll(() => ext.evaluate(async (id) => (await chrome.tabs.get(id)).url, tabId))
    .toContain('?view=2');
  // The page is asked whether it is still there, which also links it to the new worker.
  await expect
    .poll(() =>
      ext.evaluate(
        async () =>
          (
            await chrome.runtime.sendMessage<object, { connectedTabs: number }>({
              type: 'worker/status',
            })
          ).connectedTabs,
      ),
    )
    .toBe(1);
  expect(await isTranslating(ext, tabId)).toBe(true);

  await stopWorker(ext, extensionId);
  await page.goto(fixtureUrl('long-article.html'));
  await expect.poll(() => isTranslating(ext, tabId)).toBe(false);
});

test('a glossary change also reaches a split view after the worker went idle', async ({
  context,
  extensionId,
}) => {
  const left = await openFixture(context, 'article.html');
  const ext = await openExtensionPage(context, extensionId);
  await saveSettings(ext, { engine: 'mock' });
  const leftId = await tabIdOf(ext, left.url());
  expect(await toggleSplit(ext, leftId)).toEqual({ ok: true, split: true });
  const right = await copyOf(context, left);
  await right.bringToFront();
  await expect(right.locator('p').first()).toContainText(MOCK_PREFIX);
  const translated = await right.locator('p').first().textContent();
  await right.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { seen });
    new MutationObserver((records) => {
      for (const { target } of records) seen.push(target.textContent ?? '');
    }).observe(document.querySelector('p')!, { characterData: true, subtree: true });
  });
  await stopWorker(ext, extensionId);
  await ext.evaluate(() => chrome.runtime.sendMessage({ type: 'glossary/changed' }));
  // Put back to the original, then written again.
  await expect
    .poll(() => right.evaluate(() => (window as unknown as { seen: string[] }).seen.length))
    .toBeGreaterThanOrEqual(2);
  await expect(right.locator('p').first()).toHaveText(translated!);
});
