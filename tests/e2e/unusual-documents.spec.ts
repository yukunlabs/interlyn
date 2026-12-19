import { MOCK_PREFIX } from '../../src/background/engines/mock';
import { expect, PLAIN_HTTP_SITE, test } from './extension';
import {
  copyOf,
  countTranslations,
  openFixture,
  tabIdOf,
  toggle,
  toggleSplit,
  translate,
} from './page-helpers';

test('a feed shown in the page or on its own does not break translation', async ({
  context,
  extensionId,
}) => {
  const page = await openFixture(context, 'article.html');
  await page.evaluate(async () => {
    const frame = document.createElement('iframe');
    const loaded = new Promise((done) => frame.addEventListener('load', done, { once: true }));
    frame.src = 'feed.xml';
    document.body.prepend(frame);
    await loaded;
  });
  const { ext } = await translate(context, extensionId, page);
  await expect.poll(() => countTranslations(page)).toBe(2);

  const feed = await openFixture(context, 'feed.xml');
  const before = await feed.evaluate(() => new XMLSerializer().serializeToString(document));
  const tabId = await tabIdOf(ext, feed.url());
  expect(await toggle(ext, tabId)).toEqual({ ok: true, translating: true });
  await feed.bringToFront();
  // The job reaches the background only if the session started.
  await expect
    .poll(() => feed.evaluate(() => document.querySelectorAll('interlyn-tr').length))
    .toBeGreaterThan(0);
  expect(await toggle(ext, tabId)).toEqual({ ok: true, translating: false });
  await expect
    .poll(() => feed.evaluate(() => new XMLSerializer().serializeToString(document)))
    .toBe(before);

  // Selection works there as well: its button is drawn like in any other page.
  await feed.locator('span', { hasText: 'A short note about writing down' }).last().dblclick();
  await expect(feed.locator('interlyn-bubble .button')).toBeVisible();
});

test('an app that scrolls inside the page is translated one screen ahead', async ({
  context,
  extensionId,
}) => {
  const page = await openFixture(context, 'long-article.html');
  await page.setViewportSize({ width: 900, height: 700 });
  await page.evaluate(() => {
    const pane = document.createElement('main');
    pane.id = 'pane';
    pane.style.cssText = 'height: 600px; overflow: auto';
    pane.append(...document.body.childNodes);
    document.body.append(pane);
  });
  await translate(context, extensionId, page);
  const translated = () =>
    page.evaluate(() => {
      const pane = document.getElementById('pane')!.getBoundingClientRect();
      const tops = [...document.querySelectorAll('#pane p')]
        .filter((p) => p.querySelector('interlyn-tr'))
        .map((p) => p.getBoundingClientRect().top - pane.bottom);
      return Math.max(...tops);
    });
  await expect.poll(translated).toBeGreaterThan(100); // below what is on screen
  expect(await translated()).toBeLessThan(3_000); // but not the whole article
});

test('a page without text says so, and is translated once text arrives', async ({
  context,
  extensionId,
}) => {
  const page = await openFixture(context, 'picture-only.html');
  const { ext, tabId } = await translate(context, extensionId, page);
  const state = () =>
    ext.evaluate((id) => chrome.runtime.sendMessage({ type: 'tab/state', tabId: id }), tabId);
  await expect.poll(state).toMatchObject({
    translating: true,
    error: null,
    note: expect.stringContaining('no text to translate'),
  });

  await page.evaluate(() => {
    const paragraph = document.createElement('p');
    paragraph.textContent = 'The drawing shows the harbor in the morning.';
    document.getElementById('later')!.append(paragraph);
  });
  await expect(page.locator('#later interlyn-tr')).toContainText(MOCK_PREFIX);
  await expect.poll(state).toMatchObject({ translating: true, error: null, note: null });
});

test('a site without encryption is translated below the text and side by side', async ({
  context,
  extensionId,
}) => {
  const page = await context.newPage();
  await page.goto(`${PLAIN_HTTP_SITE}/article.html`);
  expect(await page.evaluate(() => isSecureContext)).toBe(false);

  const { ext, tabId } = await translate(context, extensionId, page);
  await expect(page.locator('h1 + interlyn-tr, h1 interlyn-tr').first()).toContainText(MOCK_PREFIX);
  await toggle(ext, tabId);

  expect(await toggleSplit(ext, tabId)).toEqual({ ok: true, split: true });
  const copy = await copyOf(context, page);
  await copy.bringToFront();
  await expect(copy.locator('h1')).toContainText(MOCK_PREFIX);
});
