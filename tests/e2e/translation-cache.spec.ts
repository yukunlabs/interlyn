import { expect, test } from './extension';
import {
  countTranslations,
  openExtensionPage,
  openFixture,
  tabIdOf,
  toggle,
  translate,
} from './page-helpers';
import { startMockLlmServer } from './mock-llm-server';

/** Checks persistent caches, glossary updates and usage in the browser. */
let llm: Awaited<ReturnType<typeof startMockLlmServer>>;
test.beforeEach(async () => {
  llm = await startMockLlmServer();
});
test.afterEach(async () => {
  await llm.close();
});

const completions = () => llm.requests.filter((r) => r.path.endsWith('/chat/completions'));
/** The segment ids an engine call asked for (task lines `{"id": …, "s": …}`). */
const requestedSources = (index: number) => {
  const messages = completions()[index]!.body.messages as Array<{ role: string; content: string }>;
  return messages
    .find((m) => m.role === 'user')!
    .content.split('\n')
    .filter((line) => line.startsWith('{"id":'))
    .map((line) => (JSON.parse(line) as { s: string }).s);
};

test('a reload is served from the cache; a new term re-translates only where it occurs', async ({
  context,
  extensionId,
}) => {
  const settings = {
    engine: 'openai-compatible',
    openai: { baseUrl: `${llm.origin}/v1`, apiKey: 'sk-test', model: 'gpt-mock-mini' },
  };
  const page = await openFixture(context, 'article.html');
  await translate(context, extensionId, page, settings);
  await expect.poll(() => countTranslations(page)).toBe(2);
  const first = completions().length;
  expect(first).toBeGreaterThanOrEqual(2); // the brief + at least one translation batch

  // Reload and translate again: everything from the cache, no request at all.
  await page.reload();
  const ext = await openExtensionPage(context, extensionId);
  expect(await toggle(ext, await tabIdOf(ext, page.url()))).toMatchObject({ ok: true });
  await page.bringToFront();
  await expect.poll(() => countTranslations(page)).toBe(2);
  expect(completions().length).toBe(first);

  // The popup's usage line: tokens recorded for this page and today.
  type Usage = { page: number; today: number; limit: number };
  const usage = await ext.evaluate(
    (tabId) => chrome.runtime.sendMessage<object, Usage>({ type: 'usage/summary', tabId }),
    await tabIdOf(ext, page.url()),
  );
  expect(usage.limit).toBe(0);
  expect(usage.page).toBeGreaterThan(0);
  expect(usage.today).toBeGreaterThanOrEqual(usage.page);

  // Add a term in the settings page: the open page updates, only the paragraph is re-requested.
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  const glossary = options.getByTestId('glossary');
  await glossary.getByPlaceholder('Source term').fill('carry');
  await glossary.getByPlaceholder('Translation').fill('transport');
  await glossary.getByRole('button', { name: 'Add' }).click();
  await expect(glossary).toContainText('carry → transport');

  // Back to the page (headless Chrome only renders the front tab, like a reader looking at it).
  await page.bringToFront();
  await expect.poll(() => completions().length).toBe(first + 1);
  const [only] = [requestedSources(first)];
  expect(only).toHaveLength(1);
  expect(only[0]).toContain('carry context');
  await page.bringToFront();
  await expect.poll(() => countTranslations(page)).toBe(2);
});
