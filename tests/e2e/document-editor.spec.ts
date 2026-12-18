import { MOCK_PREFIX } from '../../src/background/engines/mock';
import { expect, test } from './extension';
import {
  copyOf,
  openExtensionPage,
  openFixture,
  saveSettings,
  tabIdOf,
  toggle,
  toggleSplit,
  translate,
} from './page-helpers';

/** Online documents (Feishu / Lark Docs) whose editor opts out of browser translation. */
test.describe('document editor pages', () => {
  test('inline: translates the document, keeps marked names and editable blocks', async ({
    context,
    extensionId,
  }) => {
    const page = await openFixture(context, 'document-editor.html');
    const { ext, tabId } = await translate(context, extensionId, page);

    await expect(page.locator('#heading interlyn-tr')).toHaveText(
      `${MOCK_PREFIX}Spring field trip plan`,
    );
    await expect(page.locator('#intro interlyn-tr')).toContainText(
      `${MOCK_PREFIX}Everyone joins one of two groups`,
    );
    await expect(page.locator('#contact interlyn-tr')).toContainText(
      `${MOCK_PREFIX}Ask Northwind for the bus schedule`,
    );
    await expect(page.locator('#name')).toHaveText('Northwind');
    await expect(page.locator('#draft interlyn-tr')).toHaveCount(0);

    // A block the editor renders later, as the reader scrolls.
    await page.evaluate(() => (window as unknown as { renderMore(): void }).renderMore());
    await expect(page.locator('#later interlyn-tr')).toContainText(
      `${MOCK_PREFIX}Lunch is served by the lake`,
    );

    await toggle(ext, tabId);
    await expect(page.locator('interlyn-tr')).toHaveCount(0);
  });

  test('split view: the copy shows the translated document', async ({ context, extensionId }) => {
    const left = await openFixture(context, 'document-editor.html');
    const ext = await openExtensionPage(context, extensionId);
    await saveSettings(ext, { engine: 'mock' });
    expect(await toggleSplit(ext, await tabIdOf(ext, left.url()))).toEqual({
      ok: true,
      split: true,
    });
    const right = await copyOf(context, left);
    await right.bringToFront();

    await expect(right.locator('#heading')).toHaveText(`${MOCK_PREFIX}Spring field trip plan`);
    await expect(right.locator('#intro')).toContainText(
      `${MOCK_PREFIX}Everyone joins one of two groups`,
    );
    // The editor's line-end marker is not text to translate and stays as it was.
    await expect(right.locator('#intro [data-enter]')).toHaveText('\u200B');
    await expect(right.locator('#contact')).toContainText(`${MOCK_PREFIX}Ask`);
    await expect(right.locator('#name')).toHaveText('Northwind');
    await expect(right.locator('#draft')).toHaveText('A paragraph someone is editing.');
    await expect(left.locator('#intro')).not.toContainText(MOCK_PREFIX);
  });
});
