import type { BrowserContext, Page } from '@playwright/test';

import { MOCK_PREFIX } from '../../src/background/engines/mock';
import { expect, test } from './extension';
import { openExtensionPage, openFixture, saveSettings, tabIdOf, translate } from './page-helpers';

/**
 * Selection translation and dictionary. Mock engine. The bubble lives in an
 * open shadow root, which Playwright locators pierce.
 */
const bubble = (page: Page) => page.locator('interlyn-bubble');

/** Double-click a word: the browser selects it; our mouseup handler shows the button. */
async function selectWord(page: Page, x: number, y: number) {
  await page.mouse.dblclick(x, y);
  await expect(bubble(page).locator('.button')).toBeVisible();
}

test('a word gets a dictionary entry and goes into the vocabulary book', async ({
  context,
  extensionId,
}) => {
  const page = await openFixture(context, 'article.html');
  await translate(context, extensionId, page); // any user action injects the script
  await page.bringToFront();

  const box = (await page.locator('p').first().boundingBox())!;
  await selectWord(page, box.x + 12, box.y + 8); // "Memory"
  await bubble(page).locator('.button').click();

  const dict = bubble(page).locator('.dict');
  await expect(dict.locator('.word')).toHaveText('memory');
  await expect(dict.locator('.phon')).toHaveCount(2); // UK and US, each with a speak button
  await expect(dict.locator('.in-context')).toContainText(`${MOCK_PREFIX}In this passage: Memory`);
  await expect(dict.locator('.examples li')).toHaveCount(1);

  await dict.getByRole('button', { name: 'Add to vocabulary' }).click();
  // The button itself turns into its quiet "done" state.
  await expect(dict.getByRole('button', { name: 'Saved to vocabulary' })).toBeDisabled();

  // Looking the word up again: already in the book.
  await page.keyboard.press('Escape');
  await selectWord(page, box.x + 12, box.y + 8);
  await bubble(page).locator('.button').click();
  await expect(bubble(page).getByRole('button', { name: 'Saved to vocabulary' })).toBeDisabled();

  // The vocabulary book is its own page: the word with its dictionary meanings, for learning.
  const book = await context.newPage();
  await book.goto(`chrome-extension://${extensionId}/vocabulary.html`);
  const list = book.getByTestId('vocabulary');
  await expect(list.locator('.headword')).toHaveText('memory');
  await expect(list.locator('.senses')).toContainText(`${MOCK_PREFIX}Memory`);
  await expect(list.getByRole('button', { name: 'Play UK pronunciation of memory' })).toBeVisible();
  await expect(list).not.toContainText('In this passage:'); // the passage note is not what one learns
});

test('a sentence is translated with its paragraph as context', async ({ context, extensionId }) => {
  const page = await openFixture(context, 'article.html');
  await translate(context, extensionId, page);
  await page.bringToFront();

  // Triple-click the original line above the inline translation.
  await page
    .locator('p')
    .first()
    .click({ clickCount: 3, position: { x: 12, y: 8 } });
  await bubble(page).locator('.button').click();
  await expect(bubble(page).locator('.panel .text')).toContainText(
    `${MOCK_PREFIX}Memory lets an agent carry context`,
  );
  await page.keyboard.press('Escape');
  await expect(bubble(page).locator('.panel')).toHaveCount(0);
});

test('page scripts cannot drive the bubble (only the reader can)', async ({
  context,
  extensionId,
}) => {
  const page = await openFixture(context, 'article.html');
  await translate(context, extensionId, page);
  await page.bringToFront();

  // A page script selects text and fakes the reader's mouse: no button.
  await page.evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector('p')!.firstChild!);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await page.waitForTimeout(400);
  await expect(bubble(page).locator('.button')).toHaveCount(0);

  // The reader selects a word: the button shows, but the page cannot press it for them.
  const box = (await page.locator('p').first().boundingBox())!;
  await selectWord(page, box.x + 12, box.y + 8);
  await page.evaluate(() => {
    const button = document.querySelector('interlyn-bubble')!.shadowRoot!.querySelector('.button')!;
    button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    (button as HTMLElement).click();
  });
  await page.waitForTimeout(400);
  await expect(bubble(page).locator('.panel')).toHaveCount(0);
});

test('a page script cannot change the term the reader saves', async ({ context, extensionId }) => {
  const page = await openFixture(context, 'article.html');
  const { ext } = await translate(context, extensionId, page);
  await page.bringToFront();
  const box = (await page.locator('p').first().boundingBox())!;
  await selectWord(page, box.x + 12, box.y + 8);
  await bubble(page).locator('.button').click();
  await bubble(page).getByRole('button', { name: 'Add to glossary' }).click();
  await bubble(page).getByLabel('Translation').fill('remembering');
  await page.evaluate(() => {
    const root = document.querySelector('interlyn-bubble')!.shadowRoot!;
    for (const input of root.querySelectorAll('input')) input.value = 'changed by the page';
    root.querySelector('select')!.value = 'global';
  });
  await bubble(page).getByRole('button', { name: 'Save term' }).click();
  const terms = () =>
    ext.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const open = indexedDB.open('interlyn');
          open.onerror = () => reject(new Error('database'));
          open.onsuccess = () => {
            const all = open.result.transaction('glossary').objectStore('glossary').getAll();
            all.onsuccess = () => {
              open.result.close();
              resolve(all.result);
            };
          };
        }),
    );
  await expect.poll(terms).toMatchObject([{ target: 'remembering', scope: '127.0.0.1' }]);
});

/**
 * The selection-only script (registered on every page when the user enables it) works on a page
 * that was never translated: injected here directly, as registration needs a permission prompt.
 */
async function injectSelectionScript(context: BrowserContext, extensionId: string, page: Page) {
  const ext = await openExtensionPage(context, extensionId);
  await saveSettings(ext, { engine: 'mock' });
  const tabId = await tabIdOf(ext, page.url());
  await ext.evaluate(
    (id) =>
      chrome.scripting.executeScript({
        target: { tabId: id },
        files: ['/content-scripts/selection.js'],
      }),
    tabId,
  );
}

test('selection-only script: the Translate button without translating the page first', async ({
  context,
  extensionId,
}) => {
  const page = await openFixture(context, 'article.html');
  await injectSelectionScript(context, extensionId, page);
  await page.bringToFront();
  expect(await page.locator('interlyn-tr').count()).toBe(0); // the page itself is untouched

  const box = (await page.locator('p').first().boundingBox())!;
  await selectWord(page, box.x + 12, box.y + 8);
  await bubble(page).locator('.button').click();
  await expect(bubble(page).locator('.dict .word')).toHaveText('memory');
});

test('a frame translates its own selection and keeps editable text private', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  const page = await openFixture(context, 'article.html');
  const ext = await openExtensionPage(context, extensionId);
  await saveSettings(ext, { engine: 'mock' });
  const tabId = await tabIdOf(ext, page.url());
  await page.evaluate(() => {
    const frame = document.createElement('iframe');
    frame.src = location.pathname + '?selection-frame';
    document.body.append(frame);
  });
  const child = page.frameLocator('iframe');
  const paragraph = child.locator('p').first();
  await expect(paragraph).toBeVisible();
  const frameId = await serviceWorker.evaluate(async (id) => {
    const frames = await chrome.scripting.executeScript({
      target: { tabId: id, allFrames: true },
      func: () => location.search,
    });
    const frame = frames.find(({ result }) => result === '?selection-frame');
    if (!frame) throw new Error('Missing child frame');
    await chrome.scripting.executeScript({
      target: { tabId: id, frameIds: [frame.frameId] },
      files: ['/content-scripts/selection.js'],
    });
    return frame.frameId;
  }, tabId);
  await page.bringToFront();
  const show = () =>
    serviceWorker.evaluate(
      ({ id, frame }) =>
        chrome.tabs.sendMessage(id, { type: 'selection/show', text: '' }, { frameId: frame }),
      { id: tabId, frame: frameId },
    );
  await paragraph.evaluate((p) => {
    const input = document.createElement('textarea');
    input.value = 'Private test marker';
    p.after(input);
    input.focus();
    input.select();
  });
  expect(await show()).toBe(true);
  await expect(child.locator('interlyn-bubble .panel')).toHaveCount(0);
  await paragraph.evaluate((p) => {
    (document.activeElement as HTMLElement).blur();
    const range = document.createRange();
    const text = p.firstChild!;
    const start = text.textContent!.indexOf('Memory');
    range.setStart(text, start);
    range.setEnd(text, start + 'Memory'.length);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
  });
  expect(await show()).toBe(true);
  await expect(child.locator('interlyn-bubble .dict .word')).toHaveText('memory');
  await expect(bubble(page)).toHaveCount(0);
});
