import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Page } from '@playwright/test';

import type { TabToggleResult, WorkerStatus } from '../../src/shared/messages';
import {
  EXPECTED_EXTENSION_ID,
  expect,
  extensionIdOf,
  getServiceWorker,
  launchWithExtension,
  PROD_BUILD_DIR,
  test,
} from './extension';
import { FIXTURE_PORT } from './fixture-server';
import { openExtensionPage } from './page-helpers';

const FIXTURE_URL = `http://127.0.0.1:${FIXTURE_PORT}/article.html`;

/** Calls the background from an extension page, exactly like the popup does. */
async function askBackground<T>(extensionPage: Page, request: object): Promise<T> {
  return extensionPage.evaluate((req) => chrome.runtime.sendMessage<object, T>(req), request);
}

async function tabIdOf(extensionPage: Page, url: string): Promise<number> {
  const id = await extensionPage.evaluate(async (u) => {
    const [tab] = await chrome.tabs.query({ url: u });
    return tab?.id;
  }, url);
  if (id === undefined) throw new Error(`no tab for ${url}`);
  return id;
}

test('loads with the fixed extension ID and opens a local fixture page', async ({
  context,
  extensionId,
}) => {
  expect(extensionId).toBe(EXPECTED_EXTENSION_ID);
  const page = await context.newPage();
  await page.goto(FIXTURE_URL);
  await expect(page).toHaveTitle('Article with inline formatting');
});

test('popup reaches the background (and shows no error)', async ({ context, extensionId }) => {
  const popup = await openExtensionPage(context, extensionId);
  await expect(popup.locator('main.popup')).toHaveAttribute('data-worker', 'ok');
  await expect(popup.getByTestId('worker-status')).toHaveCount(0);
});

test('content script round-trips ping/pong with the background over a Port', async ({
  context,
  extensionId,
}) => {
  const page = await context.newPage();
  const contentLogs: string[] = [];
  page.on('console', (msg) => {
    if (msg.text().startsWith('[interlyn:content]')) contentLogs.push(msg.text());
  });
  await page.goto(FIXTURE_URL);

  const ext = await openExtensionPage(context, extensionId);
  const tabId = await tabIdOf(ext, `${FIXTURE_URL}*`);

  await ext.evaluate(() => chrome.storage.local.set({ settings: { engine: 'mock' } }));
  // Turning translation on injects the content script, which round-trips a ping first.
  await expect(askBackground<TabToggleResult>(ext, { type: 'tab/toggle', tabId })).resolves.toEqual(
    {
      ok: true,
      translating: true,
    },
  );
  await expect.poll(() => contentLogs.join('\n')).toContain('pong received');
  const status = await askBackground<WorkerStatus>(ext, { type: 'worker/status' });
  expect(status.connectedTabs).toBe(1);

  // Navigating away destroys the content script; the background notices the closed Port.
  await page.reload();
  await expect
    .poll(
      async () => (await askBackground<WorkerStatus>(ext, { type: 'worker/status' })).connectedTabs,
    )
    .toBe(0);
});

test('background rejects requests that do not come from extension pages', async ({
  context,
  extensionId,
}) => {
  const page = await context.newPage();
  await page.goto(FIXTURE_URL);
  const ext = await openExtensionPage(context, extensionId);
  const tabId = await tabIdOf(ext, `${FIXTURE_URL}*`);
  await ext.evaluate(() => chrome.storage.local.set({ settings: { engine: 'mock' } }));
  await askBackground(ext, { type: 'tab/toggle', tabId });

  // A content-script-world sendMessage must get no answer (the listener declines it).
  const reply = await ext.evaluate(async (id) => {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: id },
      func: async () => {
        try {
          const answered: unknown = await chrome.runtime.sendMessage({ type: 'worker/status' });
          return { answered: answered ?? null };
        } catch (error) {
          return { error: String(error) };
        }
      },
    });
    return result?.result;
  }, tabId);
  expect(reply).not.toHaveProperty('answered.worker');
});

test('the production build keeps the same ID when loaded from two different folders', async () => {
  const ids: string[] = [];
  const dirs: string[] = [];
  try {
    for (const label of ['a', 'b']) {
      const dir = await mkdtemp(join(tmpdir(), `interlyn-id-${label}-`));
      dirs.push(dir);
      await cp(PROD_BUILD_DIR, dir, { recursive: true });
      const context = await launchWithExtension(dir);
      try {
        ids.push(extensionIdOf(await getServiceWorker(context)));
      } finally {
        await context.close();
      }
    }
  } finally {
    await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
  }
  expect(dirs[0]).not.toBe(dirs[1]);
  expect(ids).toEqual([EXPECTED_EXTENSION_ID, EXPECTED_EXTENSION_ID]);
});
