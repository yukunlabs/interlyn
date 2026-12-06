import type { Page } from '@playwright/test';

import { MOCK_PREFIX } from '../../src/background/engines/mock';
import { expect, test } from './extension';
import {
  countTranslations,
  fixtureUrl,
  openExtensionPage,
  openFixture,
  tabIdOf,
  toggle,
  translate,
} from './page-helpers';

/** the page's language is detected; the target is the reader's choice. */
async function tabState(ext: Page, page: Page) {
  const tabId = await tabIdOf(ext, page.url());
  return ext.evaluate(
    (id) =>
      chrome.runtime.sendMessage<object, { translating: boolean; error: string | null }>({
        type: 'tab/state',
        tabId: id,
      }),
    tabId,
  );
}

test('a page already in the target language is left alone, and the popup says why', async ({
  context,
  extensionId,
}) => {
  const page = await context.newPage();
  const url = fixtureUrl('chinese-page.html');
  await page.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html lang="zh-CN"><head><title>\u4e2d\u6587\u9875\u9762</title></head><body><main>
        <h1>\u667a\u80fd\u4f53\u7684\u8bb0\u5fc6\u7531\u54ea\u4e9b\u90e8\u5206\u7ec4\u6210</h1>
        <p>\u957f\u65f6\u95f4\u8fd0\u884c\u7684\u667a\u80fd\u4f53\u9700\u8981\u628a\u91cd\u8981\u7684\u4fe1\u606f\u5199\u8fdb\u7b14\u8bb0\uff0c\u5e76\u5728\u9700\u8981\u7684\u65f6\u5019\u91cd\u65b0\u8bfb\u53d6\uff0c\u8fd9\u6837\u624d\u80fd\u5728\u5f88\u591a\u8f6e\u5bf9\u8bdd\u4e4b\u540e\u4ecd\u7136\u8bb0\u5f97\u81ea\u5df1\u505a\u8fc7\u4ec0\u4e48\u3002</p>
        <p>\u672c\u6587\u4ecb\u7ecd\u8bb0\u5fc6\u7684\u51e0\u4e2a\u7ec4\u6210\u90e8\u5206\uff0c\u4ee5\u53ca\u5b83\u4eec\u5728\u5b9e\u9645\u7cfb\u7edf\u91cc\u662f\u600e\u6837\u914d\u5408\u5de5\u4f5c\u7684\u3002</p>
      </main></body></html>`,
    }),
  );
  await page.goto(url);
  const ext = await openExtensionPage(context, extensionId);
  await ext.evaluate(() => chrome.storage.local.set({ settings: { engine: 'mock' } }));
  expect(await toggle(ext, await tabIdOf(ext, page.url()))).toMatchObject({ ok: true });

  await expect
    .poll(async () => (await tabState(ext, page)).error)
    .toContain('already in Simplified Chinese');
  expect((await tabState(ext, page)).translating).toBe(false);
  expect(await countTranslations(page)).toBe(0);
});

test('translations follow the chosen target language', async ({ context, extensionId }) => {
  const page = await openFixture(context, 'article.html');
  await translate(context, extensionId, page, { engine: 'mock', targetLang: 'ja' });
  await expect.poll(() => countTranslations(page)).toBe(2);
  await expect(page.locator('p interlyn-tr')).toHaveAttribute('lang', 'ja');
});

test('a page whose language cannot be told is still translated', async ({
  context,
  extensionId,
}) => {
  // No <html lang>, and too little text for the detector: the language is unknown.
  const page = await context.newPage();
  const url = fixtureUrl('unknown-language.html');
  await page.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><html><head><title>t</title></head><body><p>Agents forget.</p></body></html>',
    }),
  );
  await page.goto(url);
  await translate(context, extensionId, page);
  await expect(page.locator('p interlyn-tr')).toHaveText(`${MOCK_PREFIX}Agents forget.`);
});

test('Traditional Chinese is translated into Simplified Chinese (same script, other language)', async ({
  context,
  extensionId,
}) => {
  const page = await context.newPage();
  const url = fixtureUrl('traditional-chinese.html');
  await page.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html lang="zh-TW"><head><title>\u8a18\u61b6</title></head><body><main>
        <p>\u9577\u6642\u9593\u57f7\u884c\u7684\u667a\u6167\u4ee3\u7406\u9700\u8981\u628a\u91cd\u8981\u7684\u8cc7\u8a0a\u5beb\u9032\u7b46\u8a18\uff0c\u4e26\u5728\u9700\u8981\u7684\u6642\u5019\u91cd\u65b0\u8b80\u53d6\u3002</p>
      </main></body></html>`,
    }),
  );
  await page.goto(url);
  await translate(context, extensionId, page); // target: Simplified Chinese (default)
  await expect(page.locator('p interlyn-tr')).toContainText(MOCK_PREFIX);
});
