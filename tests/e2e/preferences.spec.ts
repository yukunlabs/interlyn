import { MOCK_PREFIX } from '../../src/background/engines/mock';
import { MODEL_PREFIX } from '../support/mock-llm';
import { expect, test } from './extension';
import {
  countTranslations,
  fixtureUrl,
  openExtensionPage,
  openFixture,
  saveSettings,
  translate,
} from './page-helpers';
import { startMockLlmServer } from './mock-llm-server';

test('a change made in the popup survives an open settings page', async ({
  context,
  extensionId,
}) => {
  const settingsPage = await context.newPage();
  await settingsPage.goto(`chrome-extension://${extensionId}/options.html`);
  await expect(settingsPage.locator('html')).toHaveAttribute('lang', 'en');
  await expect(settingsPage.getByTestId('target-lang')).toBeVisible();

  const popup = await openExtensionPage(context, extensionId);
  // Hold any popup-local write after it has read the old settings. The options page can
  // now save in the middle of that write, regardless of Chrome's IPC timing.
  await popup.evaluate(() => {
    const local = chrome.storage.local;
    const set = local.set.bind(local);
    local.set = async (items) => {
      if ('settings' in items) {
        document.documentElement.dataset.savePending = 'true';
        await new Promise<void>((done) =>
          window.addEventListener('release-save', () => done(), { once: true }),
        );
      }
      return set(items);
    };
  });
  await popup.getByTestId('learning').check();
  await expect
    .poll(() =>
      popup.evaluate(async () => {
        const { settings } = await chrome.storage.local.get('settings');
        return (
          document.documentElement.dataset.savePending === 'true' ||
          (settings as { learningMode?: boolean } | undefined)?.learningMode
        );
      }),
    )
    .toBe(true);

  await settingsPage.bringToFront();
  await settingsPage.getByTestId('target-lang').selectOption('ja');
  await expect
    .poll(() =>
      settingsPage.evaluate(async () => (await chrome.storage.local.get('settings')).settings),
    )
    .toMatchObject({ targetLang: 'ja' });
  await popup.evaluate(() => window.dispatchEvent(new Event('release-save')));
  await expect
    .poll(() =>
      settingsPage.evaluate(async () => {
        const { settings } = await chrome.storage.local.get('settings');
        const { learningMode, targetLang } = settings as {
          learningMode: boolean;
          targetLang: string;
        };
        return { learningMode, targetLang };
      }),
    )
    .toEqual({ learningMode: true, targetLang: 'ja' });

  const otherField = await popup.evaluate(async () => {
    const reply: unknown = await chrome.runtime
      .sendMessage({
        type: 'settings/update',
        change: { kind: 'edit', patch: { dailyTokenLimit: 17 } },
      })
      .catch(() => null);
    return reply ?? null;
  });
  expect(otherField).toBeNull();
});

test('a backup rechecks the current API key when a different endpoint is restored', async ({
  context,
  extensionId,
}) => {
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  const editing = await context.newPage();
  await editing.goto(options.url());
  await options.evaluate(() => {
    File.prototype.text = async function () {
      document.documentElement.dataset.importStarted = 'true';
      await new Promise<void>((done) =>
        window.addEventListener('continue-import', () => done(), { once: true }),
      );
      return Blob.prototype.text.call(this);
    };
  });
  await options
    .locator('.row', { has: options.getByText('Backup', { exact: true }) })
    .locator('input[type=file]')
    .setInputFiles({
      name: 'backup.json',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({
          format: 'interlyn-backup',
          settings: { openai: { baseUrl: 'https://other.example/v1' } },
        }),
      ),
    });
  await expect(options.locator('html')).toHaveAttribute('data-import-started', 'true');
  await editing.getByLabel('API key', { exact: true }).fill('key-for-original-endpoint');
  await editing.getByTestId('daily-limit').fill('42');
  const stored = () =>
    editing.evaluate(async () => (await chrome.storage.local.get('settings')).settings);
  await expect.poll(stored).toMatchObject({
    openai: { apiKey: 'key-for-original-endpoint' },
    dailyTokenLimit: 42,
  });
  await options.evaluate(() => window.dispatchEvent(new Event('continue-import')));
  await expect(
    options.getByText('Imported 0 glossary terms and 0 vocabulary words.'),
  ).toBeVisible();
  await expect.poll(stored).toMatchObject({
    openai: { baseUrl: 'https://other.example/v1', apiKey: '' },
    dailyTokenLimit: 42,
  });
  await expect(editing.getByLabel('API key', { exact: true })).toHaveValue('');
});

test('a restored backup shows its terms at once and says where text goes now', async ({
  context,
  extensionId,
}) => {
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  const restore = (backup: object) =>
    options
      .locator('.row', { has: options.getByText('Backup', { exact: true }) })
      .locator('input[type=file]')
      .setInputFiles({
        name: 'backup.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify({ format: 'interlyn-backup', ...backup })),
      });
  await restore({
    settings: {
      openai: { baseUrl: 'https://models.example/v1' },
      sites: { always: ['docs.example'], never: [] },
    },
    glossary: [{ source: 'harness', target: 'test rig', scope: 'global' }],
  });
  await expect(options.getByTestId('glossary')).toContainText('harness → test rig');
  const note = options.locator('.footnote', { hasText: 'Imported 1 glossary term' });
  await expect(note).toContainText('Translations now go to models.example.');
  await expect(note).toContainText('1 more site is translated automatically.');

  // A cache that holds only document briefs can be cleared as well.
  await expect(options.getByRole('button', { name: 'Clear' })).toBeEnabled();
});

test('the popup stops announcing a release once it is installed', async ({
  context,
  extensionId,
}) => {
  const ext = await openExtensionPage(context, extensionId);
  const announce = async (latest: string) => {
    const url = `https://github.com/yukunlabs/interlyn/releases/tag/v${latest}`;
    await ext.evaluate((update) => chrome.storage.local.set({ update }), { latest, url });
    await ext.reload();
    await expect(ext.locator('main')).toHaveAttribute('data-worker', 'ok');
  };
  await announce('99.0.0');
  await expect(ext.getByTestId('update')).toBeVisible();
  await announce('0.1.0');
  await expect(ext.getByTestId('update')).toHaveCount(0);
});

test('learning mode reveals translations on hover or while Alt is held', async ({
  context,
  extensionId,
}) => {
  const page = await openFixture(context, 'article.html');
  await translate(context, extensionId, page);
  await expect.poll(() => countTranslations(page)).toBe(2);
  const filter = () => page.locator('p interlyn-tr').evaluate((el) => getComputedStyle(el).filter);
  expect(await filter()).toBe('none');

  // Turned on from anywhere (here: settings), open pages follow at once.
  const ext = await openExtensionPage(context, extensionId);
  await saveSettings(ext, { engine: 'mock', learningMode: true });
  await page.bringToFront();
  await expect.poll(filter).toContain('blur');

  await page.locator('p').first().hover();
  await expect.poll(filter).toBe('none');
  await page.mouse.move(5, 400);
  await expect.poll(filter).toContain('blur');

  await page.keyboard.down('Alt');
  await expect.poll(filter).toBe('none');
  await page.keyboard.up('Alt');
  await expect.poll(filter).toContain('blur');
});

test('a segment that failed keeps the original, says why, and retries on click', async ({
  context,
  extensionId,
}) => {
  const llm = await startMockLlmServer();
  try {
    llm.setOptions({ status: 500, retryAfterSeconds: 1 });
    const page = await openFixture(context, 'article.html');
    await translate(context, extensionId, page, {
      engine: 'openai-compatible',
      openai: { baseUrl: `${llm.origin}/v1`, apiKey: 'sk-test', model: 'gpt-mock-mini' },
    });
    const badges = page.locator('interlyn-tr[data-interlyn-failed]');
    await expect(badges.first()).toBeVisible({ timeout: 15_000 }); // after the backoff retries
    await expect(badges.first()).toHaveAttribute(
      'title',
      'The translation service returned an error. Click to retry.',
    );

    llm.setOptions({});
    const count = await badges.count();
    for (let i = 0; i < count; i++) await badges.first().click();
    await expect(badges).toHaveCount(0, { timeout: 15_000 });
    await expect(page.locator('p interlyn-tr')).toContainText(MODEL_PREFIX);
  } finally {
    await llm.close();
  }
});

test('2500 paragraphs: translation starts fast and scrolling has no long tasks', async ({
  context,
  extensionId,
}) => {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1000, height: 800 });
  const url = fixtureUrl('generated-2500.html');
  await page.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html><head><title>Long</title></head><body><main>${Array.from(
        { length: 2500 },
        (_, i) =>
          `<p>Paragraph ${i + 1} explains how <a href="#a${i}">agents</a> keep <em>memory</em> across long tasks.</p>`,
      ).join('')}</main></body></html>`,
    }),
  );
  await page.goto(url);

  const started = Date.now();
  await translate(context, extensionId, page);
  await expect.poll(() => countTranslations(page)).toBeGreaterThan(5);
  const firstScreenMs = Date.now() - started;
  expect(firstScreenMs).toBeLessThan(3000);

  // Measure long tasks while the reader scrolls through the page.
  await page.evaluate(() => {
    const w = window as unknown as { longTasks: number[] };
    w.longTasks = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) w.longTasks.push(entry.duration);
    }).observe({ type: 'longtask' });
  });
  await page.mouse.move(500, 400);
  for (let i = 0; i < 25; i++) {
    await page.mouse.wheel(0, 900);
    await page.waitForTimeout(60);
  }
  await page.waitForTimeout(500);
  const longTasks = await page.evaluate(
    () => (window as unknown as { longTasks: number[] }).longTasks,
  );
  console.log('perf', { firstScreenMs, longTasks: longTasks.map(Math.round) });
  expect(Math.max(0, ...longTasks)).toBeLessThan(150);
  expect(await page.locator('interlyn-tr').count()).toBeGreaterThan(100);
  expect(await page.locator('p').last().textContent()).not.toContain(MOCK_PREFIX); // far away: not yet
});
