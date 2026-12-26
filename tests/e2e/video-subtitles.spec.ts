import type { Page } from '@playwright/test';

import { MOCK_PREFIX } from '../../src/background/engines/mock';
import { expect, test } from './extension';
import { countTranslations, openExtensionPage, saveSettings, translate } from './page-helpers';
import { openYouTube, seek } from './youtube';

const button = (page: Page) => page.locator('.interlyn-subtitles-button');
const line = (page: Page, name: 'original' | 'translation' | 'note') =>
  page.locator(`interlyn-subtitles .${name}`);
type FakePlayer = {
  requested: string[];
  track(): { languageCode?: string };
  goTo(video: string): void;
};

test('subtitles in two languages follow the video, the jump and the next video', async ({
  context,
  extensionId,
}) => {
  const ext = await openExtensionPage(context, extensionId);
  await saveSettings(ext, { engine: 'mock' });
  const page = await openYouTube(context, 'bakery');

  // Until the reader asks for it there is a button and nothing else.
  await expect(button(page)).toHaveAttribute('aria-pressed', 'false');
  expect(await page.evaluate(() => (window as unknown as FakePlayer).requested)).toEqual([]);

  await button(page).click();
  await expect(line(page, 'original')).toHaveText('The bakery opens at six.');
  await expect(line(page, 'translation')).toContainText(`${MOCK_PREFIX}The bakery opens at six.`);
  await expect(page.locator('.ytp-caption-window-container')).toBeHidden();
  // The original leads; the translation is smaller.
  const size = (name: 'original' | 'translation') =>
    line(page, name).evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
  expect(await size('original')).toBeGreaterThan((await size('translation')) * 1.2);
  // The language of the voice, not the first in the list.
  expect(await page.evaluate(() => (window as unknown as FakePlayer).requested)).toEqual(['en']);

  await seek(page, 8.5);
  await expect(line(page, 'original')).toHaveText('Bread sells out by nine every day.');

  // YouTube changes the video without loading a page.
  await page.evaluate(() => (window as unknown as FakePlayer).goTo('garden'));
  await seek(page, 0.5);
  await expect(line(page, 'original')).toHaveText('The garden needs water.');
  await expect(line(page, 'translation')).toContainText('The garden needs water.');

  // Off: YouTube's own captions are as they were, which is off.
  await button(page).click();
  await expect(page.locator('interlyn-subtitles')).toHaveCount(0);
  await expect(page.locator('.ytp-caption-window-container')).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as FakePlayer).track().languageCode))
    .toBeUndefined();
});

test('the choice is remembered, and subtitles hide during an ad', async ({
  context,
  extensionId,
}) => {
  const ext = await openExtensionPage(context, extensionId);
  await saveSettings(ext, { engine: 'mock', videoSubtitles: true });
  const page = await openYouTube(context, 'bakery');
  await expect(line(page, 'translation')).toContainText(MOCK_PREFIX);
  await page.locator('#movie_player').evaluate((e) => e.classList.add('ad-showing'));
  await expect(line(page, 'original')).toBeHidden();
  await page.locator('#movie_player').evaluate((e) => e.classList.remove('ad-showing'));
  await expect(line(page, 'original')).toBeVisible();
});

test('a word explains itself where it is: click, right-click, or several words', async ({
  context,
  extensionId,
}) => {
  const ext = await openExtensionPage(context, extensionId);
  await saveSettings(ext, { engine: 'mock', videoSubtitles: true });
  const page = await openYouTube(context, 'bakery');
  await seek(page, 8.5);
  await expect(line(page, 'translation')).toContainText('Bread sells out');
  await page.evaluate(() => document.querySelector('video')!.play());
  const paused = () => page.evaluate(() => document.querySelector('video')!.paused);
  const word = (text: string) => page.locator('interlyn-subtitles .word', { hasText: text });
  const card = page.locator('interlyn-bubble .dict');
  const match = page.locator('interlyn-subtitles .translation .chosen');

  await word('Bread').click();
  await expect(card).toContainText('In this passage: Bread');
  await expect(match).toHaveText('Bread');
  expect(await paused()).toBe(true);
  // The card hides neither line, and the click did not reach the player underneath.
  const [a, b] = [await card.boundingBox(), await line(page, 'translation').boundingBox()];
  expect(a!.y >= b!.y + b!.height || a!.y + a!.height <= b!.y).toBe(true);
  expect(await page.evaluate(() => (window as unknown as { clicks: number }).clicks)).toBe(0);

  // The word is kept with the moment it is said.
  await card.getByRole('button', { name: /vocabulary/i }).click();
  await expect
    .poll(() =>
      ext.evaluate(
        () =>
          new Promise((resolve) => {
            const open = indexedDB.open('interlyn');
            open.onsuccess = () => {
              const rows = open.result.transaction('vocabulary').objectStore('vocabulary').getAll();
              rows.onsuccess = () => {
                resolve(JSON.stringify(rows.result));
                open.result.close();
              };
            };
          }),
      ),
    )
    .toMatch(/watch\?v=bakery&t=\d+s.*/);

  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await expect(match).toHaveCount(0);

  await word('nine').click({ button: 'right' });
  await expect(card).toContainText('In this passage: nine');
  expect(await page.evaluate(() => (window as unknown as { menus: number }).menus)).toBe(0);

  const [from, to] = [await word('sells').boundingBox(), await word('out').boundingBox()];
  await page.mouse.move(from!.x + 5, from!.y + 5);
  await page.mouse.down();
  await page.mouse.move(to!.x + 5, to!.y + 5, { steps: 4 });
  await page.mouse.up();
  await expect(card).toContainText('In this passage: sells out');
  await expect(match).toHaveText(['sells', 'out']);

  // Playing on closes it.
  await page.evaluate(() => document.querySelector('video')!.play());
  await expect(card).toHaveCount(0);
});

test('pointing at a word shows what it became, in both directions', async ({
  context,
  extensionId,
}) => {
  const ext = await openExtensionPage(context, extensionId);
  await saveSettings(ext, { engine: 'mock', videoSubtitles: true });
  const page = await openYouTube(context, 'bakery');
  await seek(page, 8.5);
  const words = (name: 'original' | 'translation', text: string) =>
    line(page, name).locator('span', { hasText: text });
  await expect(words('translation', 'nine')).toHaveCount(1);
  const linked = (name: 'original' | 'translation') => line(page, name).locator('.linked');

  await words('original', 'nine').hover();
  await expect(linked('translation')).toHaveText('nine');
  await expect(linked('original')).toHaveText('nine');
  await words('translation', 'Bread').hover();
  await expect(linked('original')).toHaveText('Bread');
  await page.mouse.move(5, 5);
  await expect(linked('original')).toHaveCount(0);
  await expect(linked('translation')).toHaveCount(0);
  // Pointing is only looking: no card.
  await expect(page.locator('interlyn-bubble .dict')).toHaveCount(0);
});

test('the font chosen in the settings is there when the reader comes back', async ({
  context,
  extensionId,
}) => {
  const ext = await openExtensionPage(context, extensionId);
  await saveSettings(ext, { engine: 'mock', videoSubtitles: true });
  const page = await openYouTube(context, 'bakery');
  const family = (name: 'original' | 'translation') =>
    line(page, name).evaluate((element) => getComputedStyle(element).fontFamily);
  await expect(line(page, 'translation')).toContainText(MOCK_PREFIX);
  expect(await family('original')).toContain('Roboto');

  await ext.goto(`chrome-extension://${extensionId}/options.html`);
  await ext.getByTestId('subtitle-font').selectOption('book');
  await expect(ext.getByTestId('subtitle-preview')).toHaveCSS('font-family', /Charter/);
  await expect.poll(() => family('translation')).toContain('Charter');

  // The button can be hidden, and subtitles go with it.
  await ext.getByTestId('video-button').uncheck();
  await expect(button(page)).toHaveCount(0);
  await expect(page.locator('interlyn-subtitles')).toHaveCount(0);
  await expect(page.locator('.ytp-caption-window-container')).toBeVisible();
  const other = await openYouTube(context, 'garden');
  await ext.getByTestId('video-button').check();
  await expect(line(page, 'translation')).toContainText(MOCK_PREFIX);
  // This one was opened while there was no button.
  await expect(button(other)).toBeVisible();
});

test('only the reader can turn subtitles on', async ({ context, extensionId }) => {
  const ext = await openExtensionPage(context, extensionId);
  await saveSettings(ext, { engine: 'mock' });
  const page = await openYouTube(context, 'bakery');
  await button(page).evaluate((element: HTMLElement) => element.click());
  await page.waitForTimeout(500);
  await expect(button(page)).toHaveAttribute('aria-pressed', 'false');
  await button(page).click();
  await expect(button(page)).toHaveAttribute('aria-pressed', 'true');
});

test('skipping through videos ends at the captions of the last one', async ({
  context,
  extensionId,
}) => {
  const ext = await openExtensionPage(context, extensionId);
  await saveSettings(ext, { engine: 'mock', videoSubtitles: true });
  const page = await openYouTube(context, 'stuck1');
  const requested = () => page.evaluate(() => (window as unknown as FakePlayer).requested.length);
  await expect.poll(requested).toBe(1);
  for (const [i, video] of ['stuck2', 'stuck3'].entries()) {
    await page.evaluate((id) => (window as unknown as FakePlayer).goTo(id), video);
    await expect.poll(requested).toBe(i + 2);
  }
  await page.evaluate(() => (window as unknown as FakePlayer).goTo('garden'));
  await expect(line(page, 'original')).toHaveText('The garden needs water.', { timeout: 5_000 });
});

test('a talk with written captions in many languages is shown in its own', async ({
  context,
  extensionId,
}) => {
  const ext = await openExtensionPage(context, extensionId);
  await saveSettings(ext, { engine: 'mock', videoSubtitles: true });
  const page = await openYouTube(context, 'talk');
  await expect(line(page, 'original')).toHaveText('A talk has many translations.');
  expect(await page.evaluate(() => (window as unknown as FakePlayer).requested)).toEqual(['en']);
});

test('the button is labelled like those of the player', async ({ context, extensionId }) => {
  void extensionId;
  const page = await openYouTube(context, 'bakery');
  const label = page.locator('.interlyn-subtitles-tooltip');
  await button(page).hover();
  await expect(label).toHaveText('Bilingual subtitles');
  const [a, b] = [await label.boundingBox(), await button(page).boundingBox()];
  expect(a!.y + a!.height).toBeLessThan(b!.y);
  await page.mouse.move(5, 5);
  await expect(label).toHaveCount(0);
});

test('a video without captions says so', async ({ context, extensionId }) => {
  const ext = await openExtensionPage(context, extensionId);
  await saveSettings(ext, { engine: 'mock', videoSubtitles: true });
  const page = await openYouTube(context, 'silent');
  await expect(line(page, 'note')).toHaveText('This video has no captions to translate.');

  // Nor a live one, whose own captions stay on screen.
  await page.evaluate(() => (window as unknown as FakePlayer).goTo('broadcast'));
  await expect(line(page, 'note')).toHaveText('Live videos cannot be translated.');
  await expect(page.locator('.ytp-caption-window-container')).toBeVisible();
});

test('without an engine the original stays and the reason is shown', async ({
  context,
  extensionId,
}) => {
  const ext = await openExtensionPage(context, extensionId);
  await saveSettings(ext, { engine: 'openai-compatible', videoSubtitles: true });
  const page = await openYouTube(context, 'bakery');
  await expect(line(page, 'original')).toHaveText('The bakery opens at six.');
  await expect(line(page, 'note')).not.toBeEmpty();
});

test('the page and its video are translated side by side without stopping each other', async ({
  context,
  extensionId,
}) => {
  const page = await openYouTube(context, 'bakery');
  await page.evaluate(() => {
    const p = document.createElement('p');
    p.textContent = 'This is the description of a film about a small bakery in the old town.';
    document.body.append(p);
  });
  await translate(context, extensionId, page, { engine: 'mock', videoSubtitles: false });
  await expect.poll(() => countTranslations(page)).toBeGreaterThan(0);
  await button(page).click();
  await expect(line(page, 'translation')).toContainText(MOCK_PREFIX);
  expect(await countTranslations(page)).toBeGreaterThan(0);
  // The subtitles are not text of the page: nothing is translated or added inside them.
  await page.waitForTimeout(1_500);
  await expect(line(page, 'original')).toHaveText('The bakery opens at six.');
});
