import type { Page } from '@playwright/test';

import { MOCK_PREFIX } from '../../src/background/engines/mock';
import { expect, test } from './extension';
import {
  copyOf,
  fixtureUrl,
  openExtensionPage,
  openFixture,
  saveSettings,
  tabIdOf,
  toggleSplit,
} from './page-helpers';

/** Checks translation and navigation across both tabs of a split view. */
const highlighted = (page: Page) =>
  page.evaluate(() => {
    const highlight = CSS.highlights.get('interlyn-hover');
    if (!highlight) return [];
    return [...highlight].map((range) => (range as Range).toString());
  });

test('a paragraph remounted on one side keeps its split hover correspondence', async ({
  context,
  extensionId,
}) => {
  const left = await openFixture(context, 'long-article.html');
  // Hydration assigned a different DOM ID to the neighbor in this copy.
  await left.locator('#p2').evaluate((p) => {
    p.id = 'client-generated-neighbor';
  });
  const ext = await openExtensionPage(context, extensionId);
  await saveSettings(ext, { engine: 'mock' });
  await toggleSplit(ext, await tabIdOf(ext, left.url()));
  const right = await copyOf(context, left);
  await right.bringToFront();
  await expect(right.locator('#p1')).toContainText(MOCK_PREFIX);
  const original = await left.locator('#p1').textContent();
  const translated = await right.locator('#p1').textContent();
  const neighbor = await right.locator('#p2').textContent();

  await left.bringToFront();
  const hover = async (page: Page, selector: string) => {
    const point = await page.locator(selector).evaluate((el) => {
      const range = document.createRange();
      range.setStart(el.firstChild!, 2);
      range.setEnd(el.firstChild!, 5);
      const box = range.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    });
    await page.mouse.move(point.x, point.y);
  };
  await hover(left, '#client-generated-neighbor');
  await expect.poll(() => highlighted(right)).toEqual([neighbor]);
  await hover(left, '#p1');
  await expect.poll(() => highlighted(right)).toEqual([translated]);
  await left.locator('#p1').evaluate((p) => p.replaceWith(p.cloneNode(true)));
  await expect
    .poll(async () => {
      await hover(left, '#p1');
      return highlighted(left);
    })
    .toEqual([original]);
  await expect.poll(() => highlighted(right)).toEqual([translated]);

  // Keep the pointer on the same sentence through a framework replacing its text nodes.
  await right.bringToFront();
  await hover(right, '#p1');
  await expect.poll(() => highlighted(left)).toEqual([original]);
  await right.locator('#p1').evaluate((p, text) => {
    const replacement = p.cloneNode(false) as Element;
    replacement.textContent = text;
    p.replaceWith(replacement);
  }, original);
  await expect(right.locator('#p1')).toHaveText(translated!);
  await hover(right, '#p1');
  await expect.poll(() => highlighted(right)).toEqual([translated]);
});

test('split view: original left, translated copy right, scroll and hover follow', async ({
  context,
  extensionId,
}) => {
  const left = await openFixture(context, 'long-article.html');
  await left.setViewportSize({ width: 900, height: 700 });
  const ext = await openExtensionPage(context, extensionId);
  await saveSettings(ext, { engine: 'mock' });
  const leftId = await tabIdOf(ext, left.url());

  expect(await toggleSplit(ext, leftId)).toEqual({ ok: true, split: true });
  const right = await copyOf(context, left);
  await right.setViewportSize({ width: 900, height: 700 });
  await right.waitForLoadState();
  expect(right.url()).toBe(fixtureUrl('long-article.html'));
  // In a real Split View both panes render; headless Chrome only renders the front tab.
  await right.bringToFront();

  // Right: the page's own nodes now carry the translation; nothing was inserted.
  await expect(right.locator('#p1')).toHaveText(
    `${MOCK_PREFIX}Paragraph 1 describes how agents store and recall memories across long tasks.`,
  );
  expect(await right.locator('interlyn-tr').count()).toBe(0);
  // Left: untouched.
  await expect(left.locator('#p1')).toHaveText(
    'Paragraph 1 describes how agents store and recall memories across long tasks.',
  );
  expect(await left.locator('interlyn-tr').count()).toBe(0);

  // Scroll the left side like a reader would: the right follows to the same paragraph.
  await left.bringToFront();
  await left.mouse.move(400, 300);
  await left.mouse.wheel(0, 3000);
  await expect.poll(() => left.evaluate(() => window.scrollY)).toBeGreaterThan(2000);
  const leftTop = await left.evaluate(() =>
    [...document.querySelectorAll('p')].findIndex((p) => p.getBoundingClientRect().bottom > 0),
  );
  await expect
    .poll(() =>
      right.evaluate(() =>
        [...document.querySelectorAll('p')].findIndex((p) => p.getBoundingClientRect().bottom > 0),
      ),
    )
    .toBe(leftTop);

  // Hover a sentence on the left: it and the matching translated sentence light up.
  const target = left.locator(`#p${leftTop + 2}`);
  const box = (await target.boundingBox())!;
  await left.mouse.move(box.x + 40, box.y + 8);
  await expect.poll(() => highlighted(left)).toEqual([await target.textContent()]);
  await expect
    .poll(() => highlighted(right))
    .toEqual([await right.locator(`#p${leftTop + 2}`).textContent()]);

  // Leave: the copy closes, the original is as it was.
  expect(await toggleSplit(ext, leftId)).toEqual({ ok: true, split: false });
  await expect.poll(() => right.isClosed()).toBe(true);
  await expect(left.locator('#p1')).toHaveText(
    'Paragraph 1 describes how agents store and recall memories across long tasks.',
  );
});

test('scrolling the translated side moves the original too', async ({ context, extensionId }) => {
  const left = await openFixture(context, 'long-article.html');
  await left.setViewportSize({ width: 900, height: 700 });
  const ext = await openExtensionPage(context, extensionId);
  await saveSettings(ext, { engine: 'mock' });
  await toggleSplit(ext, await tabIdOf(ext, left.url()));
  const right = await copyOf(context, left);
  await right.setViewportSize({ width: 900, height: 700 });
  await right.bringToFront(); // headless Chrome only renders the front tab
  await expect(right.locator('#p1')).toContainText(MOCK_PREFIX);

  await right.mouse.move(400, 300);
  await right.mouse.wheel(0, 5000);
  await expect.poll(() => left.evaluate(() => window.scrollY)).toBeGreaterThan(3000);
});

test('an app that scrolls inside the page follows in both directions', async ({
  context,
  extensionId,
}) => {
  const left = await openFixture(context, 'scrolling-app.html');
  await left.setViewportSize({ width: 490, height: 560 });
  const ext = await openExtensionPage(context, extensionId);
  await saveSettings(ext, { engine: 'mock' });
  await toggleSplit(ext, await tabIdOf(ext, left.url()));
  const right = await copyOf(context, left);
  await right.setViewportSize({ width: 450, height: 560 }); // lines wrap differently here
  await right.bringToFront(); // headless Chrome only renders the front tab
  await expect(right.locator('#n1')).toContainText(MOCK_PREFIX);

  type AreaId = 'document' | 'outline';
  /** Where the area is, once it has stopped moving. */
  const settled = async (page: Page, area: AreaId) => {
    let last = -1;
    await expect
      .poll(async () => {
        const before = last;
        last = await page.evaluate((id) => document.getElementById(id)!.scrollTop, area);
        return last === before;
      })
      .toBe(true);
    return last;
  };
  /** The paragraph at the top of the document. */
  const reading = (page: Page) =>
    page.evaluate(() => {
      const top = document.getElementById('document')!.getBoundingClientRect().top;
      const notes = [...document.querySelectorAll('#document p')];
      return notes.findIndex((note) => note.getBoundingClientRect().bottom > top);
    });
  // With the keyboard: a pane is narrower than the viewport emulated here, and Chrome does not
  // hand wheel events outside the pane to an inner area.
  const press = async (page: Page, area: AreaId, key: string, times: number) => {
    await page.bringToFront();
    const before = await settled(page, area);
    await page.mouse.click(area === 'document' ? 300 : 60, 300);
    for (let i = 0; i < times; i++) await page.keyboard.press(key);
    await expect
      .poll(() => page.evaluate((id) => document.getElementById(id)!.scrollTop, area))
      .not.toBe(before);
    return settled(page, area);
  };
  const sameParagraph = () =>
    expect
      .poll(async () => Math.abs((await reading(right)) - (await reading(left))))
      .toBeLessThanOrEqual(1);

  const first = await press(left, 'document', 'PageDown', 6);
  expect(await reading(left)).toBeGreaterThan(5);
  await right.bringToFront();
  await sameParagraph();

  // The outline is a short aside: moving it moves nothing on the other side.
  const before = await settled(right, 'document');
  await press(left, 'outline', 'PageDown', 3);
  await right.bringToFront();
  await right.waitForTimeout(300);
  expect(await settled(right, 'document')).toBe(before);

  await press(right, 'document', 'PageDown', 6);
  await left.bringToFront();
  await sameParagraph();
  expect(await settled(left, 'document')).toBeGreaterThan(first);

  await press(right, 'document', 'Home', 1);
  await left.bringToFront();
  await expect
    .poll(() => left.evaluate(() => document.getElementById('document')!.scrollTop))
    .toBe(0);
});

test('the top and the end line up even when blocks are shown out of HTML order', async ({
  context,
  extensionId,
}) => {
  // Reported on claude.dev: at the top of the page the copy jumped to the share list, which comes
  // early in the HTML but is shown after the article.
  const left = await openFixture(context, 'split-reordered.html');
  await left.setViewportSize({ width: 490, height: 560 });
  const ext = await openExtensionPage(context, extensionId);
  await saveSettings(ext, { engine: 'mock' });
  await toggleSplit(ext, await tabIdOf(ext, left.url()));
  const right = await copyOf(context, left);
  await right.setViewportSize({ width: 490, height: 560 });
  await right.bringToFront(); // headless Chrome only renders the front tab
  await expect(right.locator('h1')).toContainText(MOCK_PREFIX);

  const scrollLeft = async (dy: number) => {
    await left.bringToFront();
    await left.mouse.move(240, 300);
    for (let i = 0; i < 8; i++) await left.mouse.wheel(0, dy);
    await right.bringToFront();
  };
  const atBottom = (page: Page) =>
    page.evaluate(() => scrollY + innerHeight >= document.scrollingElement!.scrollHeight - 2);

  await scrollLeft(400);
  await expect.poll(() => right.evaluate(() => scrollY)).toBeGreaterThan(1000);
  await scrollLeft(-2000); // back to the top
  expect(await left.evaluate(() => scrollY)).toBe(0);
  await expect.poll(() => right.evaluate(() => scrollY)).toBe(0);
  await scrollLeft(4000); // to the very end
  expect(await atBottom(left)).toBe(true);
  await expect.poll(() => atBottom(right)).toBe(true);
});

for (const name of [
  'agent-memory-article.html',
  'api-reference.html',
  'encyclopedia.html',
  'component-guide.html',
]) {
  test(`${name}: the translated copy keeps the page structure exactly`, async ({
    context,
    extensionId,
  }) => {
    const left = await openFixture(context, name);
    await left.setViewportSize({ width: 1000, height: 900 });
    const ext = await openExtensionPage(context, extensionId);
    await saveSettings(ext, { engine: 'mock' });
    expect(await toggleSplit(ext, await tabIdOf(ext, left.url()))).toEqual({
      ok: true,
      split: true,
    });
    const right = await copyOf(context, left);
    const errors: string[] = [];
    right.on('pageerror', (error) => errors.push(error.message));
    await right.setViewportSize({ width: 1000, height: 900 });
    await right.bringToFront(); // headless Chrome only renders the front tab

    await expect
      .poll(() =>
        right.evaluate((prefix) => document.body.innerText.split(prefix).length - 1, MOCK_PREFIX),
      )
      .toBeGreaterThan(3);
    const shape = (page: Page) =>
      page.evaluate(() =>
        [...document.body.querySelectorAll('*')].map((e) => e.localName).join(','),
      );
    expect(await shape(right)).toBe(await shape(left)); // same elements, same order: text only
    expect(
      await left.evaluate((prefix) => document.body.innerText.includes(prefix), MOCK_PREFIX),
    ).toBe(false);
    expect(errors).toEqual([]);
  });
}
