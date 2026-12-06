import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { chromium, expect, test } from '@playwright/test';

import { EXPECTED_EXTENSION_ID, PROD_BUILD_DIR } from './extension';
import { openFixture, saveSettings } from './page-helpers';

test('the production manifest grants access to HTTP and HTTPS pages', async () => {
  const manifest = JSON.parse(await readFile(join(PROD_BUILD_DIR, 'manifest.json'), 'utf8')) as {
    permissions?: string[];
    host_permissions?: string[];
    optional_host_permissions?: string[];
    content_scripts?: unknown[];
  };
  expect(manifest.permissions).toEqual([
    'activeTab',
    'scripting',
    'contextMenus',
    'storage',
    'alarms',
    'offscreen',
  ]);
  // Selection translation needs access when the reader opens a page.
  expect(manifest.host_permissions).toEqual(['https://*/*', 'http://*/*']);
  expect(manifest.optional_host_permissions).toBeUndefined();
  // The selection script is registered at runtime (and can be turned off), never in the manifest.
  expect(manifest.content_scripts).toBeUndefined();
});

test('the toolbar popup translates the page and restores the original text', async () => {
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    args: ['--enable-unsafe-extension-debugging'],
    ignoreDefaultArgs: ['--disable-extensions'],
  });
  try {
    const cdp = await context.browser()!.newBrowserCDPSession();
    const { id } = await cdp.send('Extensions.loadUnpacked', { path: PROD_BUILD_DIR });
    expect(id).toBe(EXPECTED_EXTENSION_ID);
    const findSettings = () =>
      context.pages().find((p) => p.url() === `chrome-extension://${id}/options.html`);
    await expect.poll(() => !!findSettings()).toBe(true);
    const settings = findSettings()!;

    const article = await openFixture(context, 'article.html');
    const messages: string[] = [];
    article.on('console', (message) => messages.push(message.text()));
    const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] });
    const target = targetInfos.find((t) => t.url === article.url());
    if (!target) throw new Error('Article tab was not registered');
    const openPopup = async () => {
      await cdp.send('Extensions.triggerAction', { id, targetId: target.targetId });
      // The extension's settings page can inspect its toolbar window without moving focus.
      const view = await settings.waitForFunction(
        () => chrome.extension.getViews({ type: 'popup' })[0] as unknown as Window,
      );
      return {
        state: () =>
          view.evaluate(({ document }) => {
            const toggle = document.querySelector<HTMLButtonElement>('[data-testid="toggle"]');
            return {
              problem: document.querySelector('[data-testid="engine-problem"]')?.textContent,
              worker: document.querySelector<HTMLElement>('main.popup')?.dataset.worker,
              action: toggle?.getAttribute('aria-label'),
              enabled: !!toggle && !toggle.disabled,
            };
          }),
        clickToggle: () =>
          view.evaluate(({ document }) => {
            document.querySelector<HTMLButtonElement>('[data-testid="toggle"]')!.click();
          }),
        close: async () => {
          await view.evaluate((popup) => popup.close());
          await expect
            .poll(() =>
              settings.evaluate(() => chrome.extension.getViews({ type: 'popup' }).length),
            )
            .toBe(0);
        },
      };
    };

    let popup = await openPopup();
    await expect
      .poll(popup.state)
      .toMatchObject({ problem: expect.stringContaining('Open settings'), enabled: false });
    await popup.close();
    await saveSettings(settings, { engine: 'mock' });

    popup = await openPopup();
    await expect
      .poll(popup.state)
      .toMatchObject({ worker: 'ok', action: 'Translate this page', enabled: true });
    await popup.clickToggle();
    await expect(article.locator('interlyn-tr')).toHaveCount(2);
    await expect.poll(() => messages.join('\n')).toContain('[interlyn:content] pong received');
    await popup.close();

    popup = await openPopup();
    await expect.poll(popup.state).toMatchObject({ action: 'Show original', enabled: true });
    await popup.clickToggle();
    await expect(article.locator('interlyn-tr')).toHaveCount(0);
  } finally {
    await context.close();
  }
});
