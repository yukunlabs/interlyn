import { expect, test } from './extension';
import { countTranslations, openFixture, tabIdOf, toggle, translate } from './page-helpers';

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
