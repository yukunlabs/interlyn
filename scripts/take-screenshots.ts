/**
 * Takes pictures of the real extension for the README and the product page: an article written for
 * this purpose, translated by the tests' fake provider with the text below. No network, no keys.
 */
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { relative } from 'node:path';

import { chromium, type Page } from '@playwright/test';

import { PARAGRAPHS } from '../site/demo';
import { HOVER_HIGHLIGHT } from '../src/shared/inline-style';
import {
  E2E_BUILD_DIR,
  expect,
  extensionIdOf,
  getServiceWorker,
  waitForFirstSettingsPage,
} from '../tests/e2e/extension';
import { startMockLlmServer } from '../tests/e2e/mock-llm-server';
import {
  copyOf,
  openExtensionPage,
  saveSettings,
  tabIdOf,
  toggle,
  toggleSplit,
} from '../tests/e2e/page-helpers';
import { settledScreenshot } from './settled-screenshot';

const ARTICLE_URL = 'http://reader.example/tide';

const [title, ...paragraphs] = PARAGRAPHS.map(([source]) => source);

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
      article { max-width: 664px; margin: 0 auto; }
      @media (prefers-color-scheme: dark) { body { background: #1c1c1e; color: #f5f5f7; } }
    </style>
  </head>
  <body><article><h1>${title}</h1>${paragraphs.map((p) => `<p>${p}</p>`).join('')}</article></body>
</html>`;

/** The dictionary entry for the word that the pictures look up. */
const WORD = 'forecast';
const ENTRY = {
  headword: WORD,
  phonetic: { uk: '\u02c8f\u0254\u02d0k\u0251\u02d0st', us: '\u02c8f\u0254\u02d0rk\u00e6st' },
  senses: [
    { pos: 'n.', meanings: ['\u9884\u62a5', '\u9884\u6d4b'], key: [0] },
    { pos: 'v.', meanings: ['\u9884\u6d4b\uff0c\u9884\u62a5'], key: [] },
  ],
  examples: [
    {
      en: 'The forecast says the wind will turn by noon.',
      zh: '\u9884\u62a5\u8bf4\u4e2d\u5348\u524d\u98ce\u5411\u4f1a\u53d8\u3002',
    },
  ],
  inContext:
    '\u8fd9\u91cc\u6307\u6f6e\u6c50\u8868\u4e0a\u9884\u5148\u7b97\u51fa\u7684\u6ee1\u6f6e\u65f6\u95f4\u548c\u6f6e\u9ad8\u3002\u5b83\u53ea\u662f\u9884\u8ba1\uff0c\u98ce\u4f1a\u8ba9\u5b9e\u9645\u60c5\u51b5\u4e0d\u540c\uff0c\u6240\u4ee5\u8bf4\u5b83\u4e0d\u662f\u627f\u8bfa\u3002',
};

const translations = new Map(PARAGRAPHS);

export type ShotName = 'inline' | 'side-by-side' | 'word' | 'popup' | 'settings';

export interface ScreenshotOptions {
  shots: readonly ShotName[];
  /** Where a picture goes. */
  path: (name: ShotName) => string;
  /** The window with the article and its inline translation. */
  page: { width: number; height: number };
  colorScheme: 'light' | 'dark';
}

/** Takes the pictures in a browser of their own, at twice their size in CSS pixels. */
export async function takeScreenshots({ shots, path, page: size, colorScheme }: ScreenshotOptions) {
  const llm = await startMockLlmServer();
  llm.setOptions({
    translate: (source) => {
      const translated = translations.get(source);
      if (!translated) throw new Error(`No translation for: ${source}`);
      return translated;
    },
    entry: ENTRY,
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
    colorScheme,
  });
  try {
    await waitForFirstSettingsPage(context);
    const extensionId = extensionIdOf(await getServiceWorker(context));
    const ext = await openExtensionPage(context, extensionId);
    const openai = { baseUrl: `${llm.origin}/v1`, apiKey: '', model: 'local-model' };
    const settings = { engine: 'openai-compatible', openai };
    await saveSettings(ext, settings);

    const article = await context.newPage();
    await article.setViewportSize(size);
    await article.goto(ARTICLE_URL);
    const tabId = await tabIdOf(ext, ARTICLE_URL);
    const translated = (page: Page) =>
      page.getByText(PARAGRAPHS.at(-1)![1]).waitFor({ state: 'visible', timeout: 10_000 });
    const shoot = async (page: Page, name: ShotName) => {
      if (!shots.includes(name)) return;
      await writeFile(path(name), await settledScreenshot(page));
      console.log(relative(process.cwd(), path(name)));
    };
    /** The paragraph with the word that is looked up. */
    const paragraph = article.locator('p', { hasText: WORD }).first();

    // Below each paragraph.
    await toggle(ext, tabId);
    await article.bringToFront();
    await translated(article);
    await shoot(article, 'inline');

    await toggle(ext, tabId);

    // A word's dictionary entry, below the word.
    await article.setViewportSize({ width: 520, height: 440 });
    const box = (await paragraph.boundingBox())!;
    await article.evaluate((y) => scrollBy(0, y), box.y - 20);
    const word = await paragraph.evaluate((p, text) => {
      const range = document.createRange();
      const start = p.firstChild!.textContent!.indexOf(text);
      range.setStart(p.firstChild!, start);
      range.setEnd(p.firstChild!, start + text.length);
      const { x, y, width, height } = range.getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2 };
    }, WORD);
    await article.mouse.dblclick(word.x, word.y);
    const bubble = article.locator('interlyn-bubble');
    await bubble.locator('.button').click();
    await bubble.locator('.examples li').waitFor();
    await shoot(article, 'word');
    await article.keyboard.press('Escape');
    await article.mouse.move(0, 0);
    await article.evaluate(() => {
      getSelection()?.removeAllRanges();
      scrollTo(0, 0);
    });

    // Side by side: each pane on its own, then next to each other as the window shows them.
    const pane = { width: 500, height: 560 };
    await article.setViewportSize(pane);
    await toggleSplit(ext, tabId);
    const copy = await copyOf(context, article);
    await copy.setViewportSize(pane);
    await copy.bringToFront();
    await translated(copy);
    // Pointing at a sentence highlights it on both sides.
    await article.bringToFront();
    await article
      .locator('p')
      .nth(1)
      .hover({ position: { x: 120, y: 12 } });
    for (const side of [article, copy])
      await expect
        .poll(() => side.evaluate((name) => CSS.highlights.has(name), HOVER_HIGHLIGHT))
        .toBe(true);
    const left = await settledScreenshot(article);
    const right = await settledScreenshot(copy);
    await toggleSplit(ext, tabId);
    const both = await context.newPage();
    await both.setViewportSize({ width: pane.width * 2 + 1, height: pane.height });
    await both.setContent(
      `<body style="margin:0;display:flex;gap:1px;background:${colorScheme === 'dark' ? '#48484a' : '#d2d2d7'}">${[
        left,
        right,
      ]
        .map(
          (image) =>
            `<img width="${pane.width}" src="data:image/png;base64,${image.toString('base64')}">`,
        )
        .join('')}</body>`,
    );
    await shoot(both, 'side-by-side');

    // The popup, as it opens over the article, and the settings with a model on this computer.
    await saveSettings(ext, {
      ...settings,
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
    await shoot(ext, 'popup');

    const options = await context.newPage();
    await options.setViewportSize({ width: 820, height: 664 });
    await options.goto(`chrome-extension://${extensionId}/options.html`);
    await options.getByText('Test connection').waitFor();
    await shoot(options, 'settings');
  } finally {
    await context.close();
    site.close();
    await llm.close();
  }
}
