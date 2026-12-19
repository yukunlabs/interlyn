import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Frame, Locator, Page } from '@playwright/test';

import { MOCK_PREFIX } from '../../src/background/engines/mock';
import { expect, test } from './extension';
import {
  fixtureUrl,
  openExtensionPage,
  saveSettings,
  stopWorker,
  tabIdOf,
  toggle,
} from './page-helpers';
import { startMockLlmServer } from './mock-llm-server';

const first = 'Shareholders can read the original notice in their browser.';
const last = 'The final page includes a letter from the directors.';
const secondSentence = 'The board also posted a second sentence.';
const translatedFirstSentence =
  '\u80a1\u4e1c\u53ef\u4ee5\u5728\u6d4f\u89c8\u5668\u91cc\u9605\u8bfb\u516c\u544a\u539f\u6587\u3002';
const translatedBoard = '\u8463\u4e8b\u4f1a';
const translatedSecondSentence =
  translatedBoard + '\u4e5f\u53d1\u5e03\u4e86\u7b2c\u4e8c\u53e5\u8bdd\u3002';
const notice = fixtureUrl('company-notice.pdf?edition=1');

async function openPdf(extensionPage: Page, url: string) {
  // Opening directly at the URL avoids racing Chrome's first-install options page for a blank tab.
  await extensionPage.evaluate((url) => chrome.tabs.create({ url }), url);
  const findPage = () =>
    extensionPage
      .context()
      .pages()
      .find((page) => page.url() === url);
  await expect.poll(() => Boolean(findPage())).toBe(true);
  const page = findPage()!;
  await page.waitForFunction(() => document.contentType === 'application/pdf');
  await page.bringToFront();
  return page;
}

test('a direct PDF translates in place, restores and can be opened again', async ({
  context,
  extensionId,
}) => {
  const ext = await openExtensionPage(context, extensionId);
  await saveSettings(ext, { engine: 'mock' });
  const pdf = await openPdf(ext, notice);
  const id = await tabIdOf(ext, notice);
  for (let i = 0; i < 2; i++) {
    expect(await toggle(ext, id)).toMatchObject({ ok: true, translating: true });
    const translation = pdf.locator('interlyn-tr').filter({ hasText: first });
    await expect(translation).toBeVisible();
    const paragraph = pdf.locator('p').filter({ hasText: last }).first();
    await paragraph.scrollIntoViewIfNeeded();
    await expect(paragraph.locator('interlyn-tr')).toHaveText(MOCK_PREFIX + last);
    expect(pdf.url()).toBe(notice);
    expect(await toggle(ext, id)).toMatchObject({ ok: true, translating: false });
    await expect(pdf.locator('main')).toHaveCount(0);
    await expect(pdf.locator('interlyn-tr')).toHaveCount(0);
  }
});

test('the first PDF page translates while the final page is still being read', async ({
  context,
  extensionId,
}) => {
  // Keep the page tree and xref available to PDF.js. Only the last page's text stream is held.
  const original = await readFile(
    new URL('../fixtures/pages/company-notice.pdf', import.meta.url),
    'latin1',
  );
  const gap = 512 * 1024;
  const parts = ['%PDF-1.4\n'];
  const offsets = [0];
  let paddingOffset = 0;
  let size = parts[0]!.length;
  for (const [object] of original.matchAll(/^\d+ 0 obj\n[\s\S]*?endobj\n/gm)) {
    if (offsets.length === 9) {
      // The page tree can read ahead through the token after the last page dictionary.
      paddingOffset = size;
      const padding = '10 0 obj\nnull\nendobj\n' + ' '.repeat(gap);
      parts.push(padding);
      size += padding.length;
    }
    offsets.push(size);
    parts.push(object);
    size += object.length;
  }
  const xref = size + gap;
  parts.push(
    ' '.repeat(gap),
    'xref\n0 11\n0000000000 65535 f \n',
    ...[...offsets.slice(1), paddingOffset].map(
      (offset) => String(offset).padStart(10, '0') + ' 00000 n \n',
    ),
    'trailer\n<< /Size 11 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n',
  );
  const bytes = Buffer.from(parts.join(''), 'latin1');
  const release = Promise.withResolvers<void>();
  let reading = false;
  const server = createServer((req, res) => {
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Number(range[2]) + 1 : bytes.length;
    res.writeHead(range ? 206 : 200, {
      'Content-Type': 'application/pdf',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      'Content-Length': end - start,
      ...(range ? { 'Content-Range': `bytes ${start}-${end - 1}/${bytes.length}` } : {}),
    });
    const until = offsets[9]!;
    if (reading && start <= until && end > until) {
      res.write(bytes.subarray(start, until));
      void release.promise.then(() => res.end(bytes.subarray(until, end)));
    } else res.end(bytes.subarray(start, end));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/notice.pdf`;
    const ext = await openExtensionPage(context, extensionId);
    await saveSettings(ext, { engine: 'mock' });
    const pdf = await openPdf(ext, url);
    reading = true;
    await toggle(ext, await tabIdOf(ext, url));
    await expect(pdf.locator('#pdf-1-0')).toContainText('Company notice');
    await expect(pdf.locator('interlyn-tr').filter({ hasText: first })).toBeVisible();
    await expect(pdf.locator('#pdf-3-0')).toHaveCount(0);
    release.resolve();
    const end = pdf.locator('#pdf-3-0');
    await end.scrollIntoViewIfNeeded();
    await expect(end.locator('interlyn-tr')).toHaveText(MOCK_PREFIX + last);
  } finally {
    release.resolve();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});

test('split PDF keeps the original layout, translates the copy and links back to a page', async ({
  context,
  extensionId,
}) => {
  const ext = await openExtensionPage(context, extensionId);
  await saveSettings(ext, { engine: 'mock' });
  const left = await openPdf(ext, notice);
  const id = await tabIdOf(ext, notice);
  const split = () =>
    ext.evaluate((tabId) => chrome.runtime.sendMessage({ type: 'split/toggle', tabId }), id);
  const rightOpened = context.waitForEvent('page');
  expect(await split()).toMatchObject({ ok: true, split: true });
  const right = await rightOpened;
  await right.bringToFront();
  const paragraph = right.locator('p').filter({ hasText: last }).first();
  await expect(paragraph).toBeAttached();
  await paragraph.scrollIntoViewIfNeeded();
  await expect(paragraph).toHaveText(MOCK_PREFIX + last);
  expect(right.url()).toBe(notice);
  await expect(left.locator('main')).toHaveCount(0);
  await expect(left.locator('interlyn-tr')).toHaveCount(0);
  await left.bringToFront();
  const frame = left.frameLocator('iframe[title="Original PDF"]');
  await expect(frame.locator('canvas').first()).toBeVisible();
  await right.bringToFront();
  await right.getByRole('button', { name: 'View original page 3' }).click();
  await expect(left).toHaveURL(notice + '#page=3');
  await expect(frame.locator('section[data-page="3"]')).toBeInViewport();
  await right.getByRole('button', { name: 'View original page 1' }).click();
  await expect(left).toHaveURL(notice + '#page=1');
  await expect(frame.locator('section[data-page="1"]')).toBeInViewport();
  expect(await split()).toMatchObject({ ok: true, split: false });
  await expect.poll(() => right.isClosed()).toBe(true);
});

async function pointAtWord(page: Page, paragraph: Locator, word: string) {
  const box = await paragraph.evaluate((element, needle) => {
    const nodes = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
      const index = (node as Text).data.indexOf(needle);
      if (index < 0) continue;
      const range = new Range();
      range.setStart(node, index);
      range.setEnd(node, index + needle.length);
      const rect = range.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    }
    throw new Error('missing word in test paragraph');
  }, word);
  const frame = await (await paragraph.elementHandle()).ownerFrame();
  if (frame?.parentFrame()) {
    const bounds = (await (await frame.frameElement()).boundingBox())!;
    box.x += bounds.x;
    box.y += bounds.y;
  }
  await page.mouse.move(box.x, box.y);
}

function highlighted(page: Page | Frame) {
  return page.evaluate(() => {
    const range = CSS.highlights.get('interlyn-hover')?.values().next().value as Range | undefined;
    return range?.toString().trim() ?? '';
  });
}

const bilingual = test.extend<{ translationServer: string }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring form.
  translationServer: async ({}, use) => {
    const server = await startMockLlmServer();
    server.setOptions({
      translate: (s) =>
        s === first + ' ' + secondSentence
          ? translatedFirstSentence + translatedSecondSentence
          : MOCK_PREFIX + s,
    });
    try {
      await use(server.origin);
    } finally {
      await server.close();
    }
  },
});

bilingual(
  'PDF sentences highlight in both directions on the original page layout',
  async ({ context, extensionId, translationServer }) => {
    const ext = await openExtensionPage(context, extensionId);
    await saveSettings(ext, {
      engine: 'openai-compatible',
      openai: { baseUrl: translationServer + '/v1', apiKey: '', model: 'fixture', briefModel: '' },
    });
    const left = await openPdf(ext, notice);
    const tabId = await tabIdOf(ext, notice);
    const split = () =>
      ext.evaluate((tabId) => chrome.runtime.sendMessage({ type: 'split/toggle', tabId }), tabId);
    const rightOpened = context.waitForEvent('page');
    expect(await split()).toMatchObject({ ok: true, split: true });
    const right = await rightOpened;
    const target = right.locator('p').filter({ hasText: translatedBoard });
    await expect(target).toBeVisible();
    await left.bringToFront();
    const frameElement = left.locator('iframe[title="Original PDF"]');
    await expect(frameElement).toBeVisible();
    const frame = (await (await frameElement.elementHandle()).contentFrame())!;
    const original = frame.locator('p').filter({ hasText: secondSentence });
    await expect(original).toContainText(first);
    await expect(frame.locator('canvas').first()).toBeVisible();
    await right.bringToFront();
    await pointAtWord(right, target, translatedBoard);
    await expect.poll(() => highlighted(frame)).toBe(secondSentence);
    await left.bringToFront();
    await pointAtWord(left, original, 'Shareholders');
    await expect.poll(() => highlighted(right)).toBe(translatedFirstSentence);
    await left.mouse.move(1, 1);
    await expect.poll(() => highlighted(right)).toBe('');
    // MV3 normally recycles the worker while someone pauses to read. Neither pane should
    // need a reload, a second hover, or a second translation request to relink.
    await stopWorker(ext, extensionId);
    await right.bringToFront();
    const end = right.locator('p').filter({ hasText: last });
    await end.scrollIntoViewIfNeeded();
    await expect(end).toHaveText(MOCK_PREFIX + last);
    await pointAtWord(right, end, 'directors');
    await expect.poll(() => highlighted(frame)).toBe(last);
    await expect(frame.locator('section[data-page="3"]')).toBeInViewport();
    expect(left.url()).toBe(notice);
    expect(await split()).toMatchObject({ ok: true, split: false });
    await expect(frameElement).toHaveCount(0);
    expect(await left.evaluate(() => document.contentType)).toBe('application/pdf');
  },
);

test('the original-layout frame obtains a source only inside a PDF split', async ({
  context,
  extensionId,
}) => {
  const page = await context.newPage();
  await page.goto(fixtureUrl('article.html'));
  const ext = await openExtensionPage(context, extensionId);
  const frameUrl = await ext.evaluate(() => chrome.runtime.getURL('/pdf-source.html'));
  await page.evaluate((url) => {
    const frame = document.createElement('iframe');
    frame.src = url;
    document.body.append(frame);
  }, frameUrl);
  const iframe = page.frameLocator('iframe');
  await expect(iframe.locator('main')).toBeAttached();
  const frame = page.frames().find((f) => f.url().endsWith('/pdf-source.html'))!;
  expect(
    await frame.evaluate(() => chrome.runtime.sendMessage({ type: 'pdf/source-url' })),
  ).toBeNull();
  // Any page can embed this frame, so it may ask for nothing else.
  expect(
    await frame.evaluate(() =>
      chrome.runtime.sendMessage({ type: 'worker/status' }).then(
        (answer: unknown) => answer ?? 'refused',
        () => 'refused',
      ),
    ),
  ).toBe('refused');
});

test('a PDF address with a fractional page still opens its original layout', async ({
  context,
  extensionId,
}) => {
  const ext = await openExtensionPage(context, extensionId);
  await saveSettings(ext, { engine: 'mock' });
  const url = `${notice}#page=2.5`;
  const left = await openPdf(ext, url);
  const tabId = await tabIdOf(ext, notice);
  expect(
    await ext.evaluate(
      (id) => chrome.runtime.sendMessage({ type: 'split/toggle', tabId: id }),
      tabId,
    ),
  ).toMatchObject({ ok: true, split: true });
  await left.bringToFront();
  await expect(left.locator('iframe[title="Original PDF"]')).toBeVisible();
});

test('a PDF that moved to another site is not read there', async ({ context, extensionId }) => {
  // Read with the reader's cookies, the other site's file would appear inside this one's page.
  const bytes = await readFile(new URL('../fixtures/pages/image-only.pdf', import.meta.url));
  let moved = false;
  const server = createServer((_req, res) => {
    if (moved) res.writeHead(302, { Location: notice }).end();
    else
      res
        .writeHead(200, { 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store' })
        .end(bytes);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/report`;
    const ext = await openExtensionPage(context, extensionId);
    await saveSettings(ext, { engine: 'mock' });
    const pdf = await openPdf(ext, url);
    moved = true;
    await toggle(ext, await tabIdOf(ext, url));
    await expect(pdf.getByRole('status')).toContainText('This PDF could not be read.');
    await expect(pdf.getByText(first)).toHaveCount(0);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});

test('a website cannot tell that Interlyn is installed', async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(fixtureUrl('article.html'));
  const found = await page.evaluate(
    (url) =>
      fetch(url).then(
        () => true,
        () => false,
      ),
    `chrome-extension://${extensionId}/pdf-source.html`,
  );
  expect(found).toBe(false);
});

test('an image-only PDF explains why it has no translation and restores the original', async ({
  context,
  extensionId,
}) => {
  const ext = await openExtensionPage(context, extensionId);
  await saveSettings(ext, { engine: 'mock' });
  const pdf = await openPdf(ext, fixtureUrl('image-only.pdf'));
  const id = await tabIdOf(ext, pdf.url());
  await toggle(ext, id);
  await expect(pdf.getByRole('status')).toHaveText(
    'This PDF has no extractable text. Scanned pages require OCR.',
    {
      timeout: 20_000,
    },
  );
  await expect(pdf.locator('interlyn-tr')).toHaveCount(0);
  await toggle(ext, id);
  await expect(pdf.locator('main')).toHaveCount(0);
});

test('a PDF without a URL suffix supports strict styles, cancellation and retry', async ({
  context,
  extensionId,
}) => {
  const bytes = await readFile(new URL('../fixtures/pages/company-notice.pdf', import.meta.url));
  const gate = Promise.withResolvers<void>();
  let stallNext = false;
  let stalled = false;
  const server = createServer((req, res) => {
    if (req.url !== '/document?edition=4') {
      res.writeHead(404).end();
      return;
    }
    const send = () =>
      res
        .writeHead(200, {
          'Content-Type': 'application/pdf',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "style-src 'none'",
        })
        .end(bytes);
    if (stallNext) {
      stallNext = false;
      stalled = true;
      void gate.promise.then(send);
    } else send();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/document?edition=4`;
    const ext = await openExtensionPage(context, extensionId);
    await saveSettings(ext, { engine: 'mock' });
    const pdf = await openPdf(ext, url);
    const id = await tabIdOf(ext, url);
    stallNext = true;
    await toggle(ext, id);
    await expect.poll(() => stalled).toBe(true);
    await expect(pdf.getByRole('status')).toBeVisible();
    await toggle(ext, id);
    await expect(pdf.locator('main')).toHaveCount(0);
    gate.resolve();
    await toggle(ext, id);
    await expect(pdf.locator('main')).toHaveCSS('position', 'fixed');
    await expect(pdf.locator('interlyn-tr').filter({ hasText: first })).toBeVisible();
    expect(pdf.url()).toBe(url);
  } finally {
    gate.resolve();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});
