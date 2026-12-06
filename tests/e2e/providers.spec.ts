import type { Page } from '@playwright/test';

import { MODEL_PREFIX } from '../support/mock-llm';
import { expect, test } from './extension';
import { countTranslations, openFixture, tabIdOf, toggle } from './page-helpers';
import { startMockLlmServer } from './mock-llm-server';

let llm: Awaited<ReturnType<typeof startMockLlmServer>>;

test.beforeEach(async () => {
  llm = await startMockLlmServer();
});
test.afterEach(async () => {
  await llm.close();
});

async function configure(
  page: Page,
  engine: 'openai-compatible' | 'anthropic',
  origin: string,
  key: string,
  model: string,
) {
  const field = (label: string) => page.getByLabel(label, { exact: true });
  await page.locator(`input[name="engine"][value="${engine}"]`).check();
  if (engine === 'openai-compatible') {
    await field('Base URL').fill(`${origin}/v1`);
    await field('API key').fill(key);
    await field('Translation model').fill(model);
  } else {
    await field('API key').fill(key);
    await field('Translation model').fill(model);
    await field('Context model').fill(model);
    await field('Base URL').fill(origin);
  }
  // Settings save as the user types.
  await expect
    .poll(() =>
      page.evaluate(async () =>
        JSON.stringify((await chrome.storage.local.get('settings')).settings),
      ),
    )
    .toContain(engine === 'openai-compatible' ? key : origin);
}

const ENGINES = [
  { engine: 'openai-compatible' as const, model: 'gpt-mock-mini' },
  { engine: 'anthropic' as const, model: 'claude-haiku-5-5' },
];

for (const { engine, model } of ENGINES) {
  test(`${engine} supports a connection test and two-pass page translation`, async ({
    context,
    extensionId,
  }) => {
    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/options.html`);
    await configure(options, engine, llm.origin, 'sk-test-key', model);

    await options.getByRole('button', { name: 'Test connection' }).click();
    // The background validated the placeholders; the page shows the sample as plain text.
    await expect(options.getByTestId('test-result')).toContainText('Connection successful');
    await expect(options.getByTestId('test-result')).toContainText(
      `${MODEL_PREFIX}The agent remembers context.`,
    );

    const page = await openFixture(context, 'agent-memory-article.html');
    await page.setViewportSize({ width: 1280, height: 900 });
    const tabId = await tabIdOf(options, page.url());
    expect(await toggle(options, tabId)).toEqual({ ok: true, translating: true });
    await page.bringToFront();

    const firstParagraph = page.locator('article p:has(> interlyn-tr)').first();
    await expect(firstParagraph.locator('interlyn-tr')).toContainText(MODEL_PREFIX);
    // Formatting rebuilt from the original elements: the link inside the paragraph survives.
    const linked = page.locator('article p:has(> interlyn-tr a[href])').first();
    await expect(linked).toHaveCount(1);
    expect(await page.locator('interlyn-tr[data-interlyn-fallback]').count()).toBe(0);

    // Pass 1 ran on the page's main text (Readability), and its brief reached Pass 2.
    const translateRequests = () =>
      llm.requests.filter((r) =>
        JSON.stringify(r.body).includes('# Segments to translate (JSONL)'),
      );
    const briefRequest = llm.requests.find((r) =>
      JSON.stringify(r.body).includes('Prepare a translation brief'),
    );
    expect(briefRequest).toBeDefined();
    expect(JSON.stringify(briefRequest!.body)).toContain('Kierkegaard');
    await expect
      .poll(() =>
        translateRequests().some((r) =>
          JSON.stringify(r.body).includes('AI agents / LLM engineering'),
        ),
      )
      .toBe(true);
    // The key goes only to the configured endpoint, as a header.
    expect(translateRequests()[0]!.headers.authorization).toBe('Bearer sk-test-key');

    // Scrolling translates more (viewport first), then restore.
    const before = await countTranslations(page);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight / 2));
    await expect.poll(() => countTranslations(page)).toBeGreaterThan(before);
    expect(await toggle(options, tabId)).toEqual({ ok: true, translating: false });
    await expect.poll(() => countTranslations(page)).toBe(0);
  });
}

test('translations stream in segment by segment, and stopping cancels the request', async ({
  context,
  extensionId,
}) => {
  // One SSE event every 40 ms; each JSONL line spans several events.
  llm.setOptions({ eventDelayMs: 40, chunkSize: 12 });
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  await configure(options, 'openai-compatible', llm.origin, 'sk-test-key', 'gpt-mock-mini');

  const page = await openFixture(context, 'long-article.html');
  await page.setViewportSize({ width: 1000, height: 800 });
  const tabId = await tabIdOf(options, page.url());
  await toggle(options, tabId);
  await page.bringToFront();

  // Sample the number of rendered translations while the batch streams.
  const seen = new Set<number>();
  for (let i = 0; i < 40; i++) {
    seen.add(await countTranslations(page));
    await page.waitForTimeout(50);
  }
  expect(seen.size).toBeGreaterThanOrEqual(4); // several intermediate states, not one jump

  // Turning translation off mid-stream aborts the in-flight HTTP request.
  expect(await toggle(options, tabId)).toEqual({ ok: true, translating: false });
  await expect.poll(() => llm.aborted).toBeGreaterThan(0);
});

for (const [status, message] of [
  [401, 'API key is invalid'],
  [429, 'rate limit'],
] as const) {
  test(`HTTP ${status} stops the job, is not retried, and the popup says why`, async ({
    context,
    extensionId,
  }) => {
    llm.setOptions({ status });
    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/options.html`);
    await configure(options, 'openai-compatible', llm.origin, 'sk-wrong', 'gpt-mock-mini');
    await options.getByRole('button', { name: 'Test connection' }).click();
    await expect(options.getByTestId('test-result')).toContainText(message);

    const page = await openFixture(context, 'article.html');
    const tabId = await tabIdOf(options, page.url());
    const translateRequests = () =>
      llm.requests.filter((r) => JSON.stringify(r.body).includes('# Segments to translate (JSONL)'))
        .length;
    const beforeToggle = translateRequests();
    await toggle(options, tabId);
    await expect
      .poll(() =>
        options.evaluate(
          (id) =>
            chrome.runtime.sendMessage<object, { error: string | null }>({
              type: 'tab/state',
              tabId: id,
            }),
          tabId,
        ),
      )
      .toMatchObject({ error: expect.stringContaining(message) as unknown as string });
    expect(await countTranslations(page)).toBe(0);
    // Not retried: at most one request per batch (this page has 2: one block, one short).
    expect(translateRequests() - beforeToggle).toBeLessThanOrEqual(2);
  });
}
