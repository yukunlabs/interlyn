/** The product page in a real browser: its scenes are made of CSS that only a browser works out. */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { expect, type Page, test } from '@playwright/test';

import { demoCss } from '../../site/demo';
import { type Facts, renderPage, SITE_SHOTS } from '../../site/page';

const SITE = 'http://product.example/';
const facts: Facts = {
  repository: 'https://github.com/someone/reader',
  release: { version: '1.2.3', date: '2027-02-03', intro: 'A version.', groups: [] },
  shortcuts: [{ command: 'toggle-split', keys: ['Alt', 'S'] }],
  shots: Object.fromEntries(
    SITE_SHOTS.map((name) => [name, { width: 600, height: 400 }]),
  ) as Facts['shots'],
};

test.use({ channel: 'chromium', viewport: { width: 1280, height: 800 } });

test.beforeEach(async ({ page }) => {
  await page.route(`${SITE}**`, async (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    if (name === '')
      await route.fulfill({ contentType: 'text/html', body: renderPage('en', facts) });
    else if (name === 'demo.css') await route.fulfill({ contentType: 'text/css', body: demoCss() });
    else if (name.endsWith('.css')) {
      const path = resolve(import.meta.dirname, '../../site', name);
      await route.fulfill({ contentType: 'text/css', body: await readFile(path, 'utf8') });
    } else await route.fulfill({ status: 404 });
  });
});

/** What the reader sees of the window: the caption, and which translations are in view. */
async function seen(page: Page) {
  return page.evaluate(() => {
    const visible = (el: Element) => {
      const box = el.getBoundingClientRect();
      const view = document.querySelector('.view')!.getBoundingClientRect();
      const fold = el.closest('.fold');
      return (
        box.left >= view.left &&
        box.right <= view.right + 1 &&
        (!fold || fold.getBoundingClientRect().height >= box.height)
      );
    };
    return {
      captions: [...document.querySelectorAll('.caption')]
        .filter((el) => {
          const style = getComputedStyle(el);
          return style.visibility === 'visible' && Number(style.opacity) > 0.9;
        })
        .map((el) => el.classList[1]),
      inline: [...document.querySelectorAll('.source .tr')].filter(visible).length,
      beside: [...document.querySelectorAll('.translation p')].filter(visible).length,
    };
  });
}

test('scrolling opens the translations, then puts them side by side', async ({ page }) => {
  await page.goto(SITE);
  /** Scrolls to a part of the time that the window stands still. */
  const scrollTo = (part: number) =>
    page.evaluate((p) => {
      const scene = document.querySelector('.scene')!.getBoundingClientRect();
      const top = scene.top + scrollY + (scene.height - innerHeight) * p;
      window.scrollTo({ top, behavior: 'instant' });
    }, part);

  await scrollTo(0);
  await expect.poll(() => seen(page)).toEqual({ captions: ['original'], inline: 0, beside: 0 });
  await scrollTo(0.45);
  await expect.poll(() => seen(page)).toEqual({ captions: ['inline'], inline: 7, beside: 0 });
  await scrollTo(0.95);
  await expect.poll(() => seen(page)).toEqual({ captions: ['split'], inline: 0, beside: 7 });
  const lit = page.locator('.window [data-s="4"]');
  for (const sentence of [lit.first(), lit.last()])
    await expect(sentence).toHaveCSS('background-color', 'rgba(255, 214, 10, 0.38)');
});

test('without motion, the reader switches between the views', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(SITE);
  expect(await seen(page)).toEqual({ captions: ['inline'], inline: 7, beside: 0 });
  await page.getByText('Side by side', { exact: true }).first().click();
  expect(await seen(page)).toEqual({ captions: ['split'], inline: 0, beside: 7 });
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
});

test('pointing at a word of the subtitles shows its counterpart', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(SITE);
  const lit = () =>
    page
      .locator('.subtitles [data-w]')
      .evaluateAll((words) =>
        words
          .filter((word) => getComputedStyle(word).backgroundColor !== 'rgba(0, 0, 0, 0)')
          .map((word) => word.getAttribute('data-w')),
      );
  expect(await lit()).toEqual(['3', '3']);
  for (const line of ['first', 'last'] as const) {
    await page.locator('.subtitles [data-w="4"]')[line]().hover();
    expect(await lit()).toEqual(['4', '4']);
  }
});

for (const width of [1280, 390]) {
  test(`nothing stands over the edge at ${width} pixels`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(SITE);
    const beyond = () => document.documentElement.scrollWidth - innerWidth;
    expect(await page.evaluate(beyond)).toBe(0);
  });
}
