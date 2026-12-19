/**
 * Takes the README's pictures (docs/images) from the real extension: an article written for this
 * purpose, translated by the tests' fake provider with the text below. No network, no keys.
 * Run: pnpm screenshots
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';

import { chromium, type Page } from '@playwright/test';

import { E2E_BUILD_DIR, extensionIdOf, getServiceWorker } from '../tests/e2e/extension';
import { startMockLlmServer } from '../tests/e2e/mock-llm-server';
import {
  copyOf,
  openExtensionPage,
  saveSettings,
  tabIdOf,
  toggle,
  toggleSplit,
} from '../tests/e2e/page-helpers';

const IMAGES = resolve(import.meta.dirname, '../docs/images');
const ARTICLE_URL = 'http://reader.example/tide';

/** The article: each paragraph with its Simplified Chinese translation. */
const TEXT: ReadonlyArray<readonly [string, string]> = [
  ['Reading the tide', '\u8bfb\u61c2\u6f6e\u6c50'],
  [
    'Every morning the harbor master writes two numbers on a board by the old customs house: the time of high water and its height.',
    '\u6bcf\u5929\u65e9\u6668\uff0c\u6e2f\u52a1\u957f\u90fd\u4f1a\u5728\u8001\u6d77\u5173\u5927\u697c\u65c1\u7684\u544a\u793a\u677f\u4e0a\u5199\u4e0b\u4e24\u4e2a\u6570\u5b57\uff1a\u6ee1\u6f6e\u7684\u65f6\u95f4\u548c\u6f6e\u9ad8\u3002',
  ],
  [
    'Visitors walk past the board. The people who work here read it before the news, because it decides when the ferry can leave and when the mussel beds are safe to reach.',
    '\u6e38\u5ba2\u4ece\u544a\u793a\u677f\u524d\u8d70\u8fc7\uff0c\u5e76\u4e0d\u505c\u7559\u3002\u5728\u8fd9\u91cc\u5de5\u4f5c\u7684\u4eba\u5374\u4f1a\u5148\u770b\u5b83\uff0c\u518d\u770b\u65b0\u95fb\uff0c\u56e0\u4e3a\u5b83\u51b3\u5b9a\u4e86\u6e21\u8f6e\u4f55\u65f6\u53ef\u4ee5\u51fa\u53d1\uff0c\u8d3b\u8d1d\u6ee9\u4f55\u65f6\u53ef\u4ee5\u5b89\u5168\u524d\u5f80\u3002',
  ],
  [
    'The numbers are a forecast, not a promise. A strong wind from the west can hold the water in the bay for an hour longer than the table says.',
    '\u8fd9\u4e9b\u6570\u5b57\u662f\u9884\u62a5\uff0c\u4e0d\u662f\u627f\u8bfa\u3002\u5f3a\u52b2\u7684\u897f\u98ce\u80fd\u628a\u6d77\u6c34\u7559\u5728\u6e7e\u91cc\uff0c\u6bd4\u6f6e\u6c50\u8868\u4e0a\u5199\u7684\u591a\u505c\u7559\u4e00\u4e2a\u5c0f\u65f6\u3002',
  ],
  [
    'So the town keeps a second record. Anyone who sees the tide turn early or late adds a line to the notebook under the board.',
    '\u6240\u4ee5\u9547\u4e0a\u8fd8\u7559\u7740\u53e6\u4e00\u4efd\u8bb0\u5f55\u3002\u8c01\u770b\u5230\u6f6e\u6c34\u63d0\u65e9\u6216\u63a8\u8fdf\u8f6c\u5411\uff0c\u5c31\u5728\u544a\u793a\u677f\u4e0b\u7684\u672c\u5b50\u91cc\u6dfb\u4e0a\u4e00\u884c\u3002',
  ],
];
const [title, ...paragraphs] = TEXT.map(([source]) => source);

const ARTICLE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>${title}</title>
    <style>
      body { margin: 0; padding: 36px 48px; background: #fff; color: #1d1d1f;
             font: 17px/1.6 Charter, Georgia, serif; }
      h1 { margin: 0 0 20px; font-size: 29px; line-height: 1.25; }
      p { margin: 0 0 18px; }
    </style>
  </head>
  <body><article><h1>${title}</h1>${paragraphs.map((p) => `<p>${p}</p>`).join('')}</article></body>
</html>`;

const translations = new Map(TEXT);
const llm = await startMockLlmServer();
llm.setOptions({
  translate: (source) => {
    const translated = translations.get(source);
    if (!translated) throw new Error(`No translation for: ${source}`);
    return translated;
  },
});

const site = createServer((_, response) => {
  response.setHeader('content-type', 'text/html; charset=utf-8').end(ARTICLE);
});
await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));

const context = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  args: [
    `--disable-extensions-except=${E2E_BUILD_DIR}`,
    `--load-extension=${E2E_BUILD_DIR}`,
    // Also holds for the tab the extension opens by itself, unlike Playwright's routes.
    `--host-resolver-rules=MAP reader.example 127.0.0.1:${(site.address() as AddressInfo).port}`,
  ],
  deviceScaleFactor: 2,
  colorScheme: 'light',
});
try {
  const extensionId = extensionIdOf(await getServiceWorker(context));
  const ext = await openExtensionPage(context, extensionId);
  const openai = { baseUrl: `${llm.origin}/v1`, apiKey: '', model: 'local-model' };
  await saveSettings(ext, { engine: 'openai-compatible', openai });

  const article = await context.newPage();
  await article.setViewportSize({ width: 760, height: 600 });
  await article.goto(ARTICLE_URL);
  const tabId = await tabIdOf(ext, ARTICLE_URL);
  const translated = (page: Page) =>
    page.getByText(TEXT.at(-1)![1]).waitFor({ state: 'visible', timeout: 10_000 });
  const shoot = async (page: Page, name: string) => {
    await page.screenshot({ path: resolve(IMAGES, name) });
    console.log(`docs/images/${name}`);
  };

  // Below each paragraph.
  await toggle(ext, tabId);
  await article.bringToFront();
  await translated(article);
  await shoot(article, 'inline.png');
  await toggle(ext, tabId);

  // Side by side: each pane on its own, then next to each other as the window shows them.
  const pane = { width: 500, height: 560 };
  await article.setViewportSize(pane);
  await toggleSplit(ext, tabId);
  const copy = await copyOf(context, article);
  await copy.setViewportSize(pane);
  await copy.bringToFront();
  await translated(copy);
  const right = await copy.screenshot();
  await article.bringToFront();
  const left = await article.screenshot();
  await toggleSplit(ext, tabId);
  const both = await context.newPage();
  await both.setViewportSize({ width: pane.width * 2 + 1, height: pane.height });
  await both.setContent(
    `<body style="margin:0;display:flex;gap:1px;background:#d2d2d7">${[left, right]
      .map(
        (image) =>
          `<img width="${pane.width}" src="data:image/png;base64,${image.toString('base64')}">`,
      )
      .join('')}</body>`,
  );
  await shoot(both, 'side-by-side.png');

  // The popup, as it opens over the article, and the settings with a model on this computer.
  await saveSettings(ext, {
    engine: 'openai-compatible',
    openai: { ...openai, baseUrl: 'http://localhost:11434/v1' },
  });
  await ext.addInitScript((id) => {
    const tab = chrome.tabs.get(id);
    chrome.tabs.query = () => tab.then((t) => [t]);
  }, tabId);
  await ext.setViewportSize({ width: 300, height: 345 });
  await ext.reload();
  await ext.bringToFront();
  await ext.getByText('reader.example').waitFor();
  await shoot(ext, 'popup.png');

  const settings = await context.newPage();
  await settings.setViewportSize({ width: 820, height: 664 });
  await settings.goto(`chrome-extension://${extensionId}/options.html`);
  await settings.getByText('Test connection').waitFor();
  await shoot(settings, 'settings.png');
} finally {
  await context.close();
  site.close();
  await llm.close();
}
