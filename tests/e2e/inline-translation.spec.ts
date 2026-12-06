import { MOCK_PREFIX } from '../../src/background/engines/mock';
import { expect, test } from './extension';
import { countTranslations, openFixture, toggle, translate } from './page-helpers';

test('translates the hello fixture inline and restores it exactly', async ({
  context,
  extensionId,
}) => {
  const page = await openFixture(context, 'article.html');
  const before = await page.evaluate(() => new XMLSerializer().serializeToString(document.body));

  const { ext, tabId } = await translate(context, extensionId, page);
  await expect.poll(() => countTranslations(page)).toBe(2);

  const h1 = page.locator('h1 interlyn-tr');
  await expect(h1).toHaveText(`${MOCK_PREFIX}The components of agent memory`);
  await expect(h1).toHaveAttribute('data-interlyn-layout', 'inline');

  const p = page.locator('p interlyn-tr');
  await expect(p).toHaveAttribute('data-interlyn-layout', 'block');
  await expect(p.locator('a')).toHaveCount(2);
  await expect(p.locator('a').first()).toHaveAttribute('href', '#agents');
  await expect(p.locator('code')).toHaveText('npm i');

  const restored = await toggle(ext, tabId);
  expect(restored).toEqual({ ok: true, translating: false });
  await expect.poll(() => countTranslations(page)).toBe(0);
  expect(await page.evaluate(() => new XMLSerializer().serializeToString(document.body))).toBe(
    before,
  );
});

test('Alt+T is registered as the toggle shortcut', async ({ serviceWorker }) => {
  const commands = await serviceWorker.evaluate(() => chrome.commands.getAll());
  const toggleCommand = commands.find((c) => c.name === 'toggle-translation');
  expect(toggleCommand?.description).toBe('Toggle page translation');
  // Chrome reports the active binding ("Alt+T"; "⌥T" on macOS builds).
  expect(toggleCommand?.shortcut).toMatch(/^(Alt\+T|⌥T)$/);
});
