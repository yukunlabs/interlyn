import { expect, test } from './extension';
import { countTranslations, openFixture, saveSettings, toggle, translate } from './page-helpers';

test.describe('dynamic content', () => {
  test('a mounted shadow root translates later paragraphs and restores its own styles', async ({
    context,
    extensionId,
  }) => {
    const page = await openFixture(context, 'discussion.html');
    await page.evaluate(() => {
      const host = document.createElement('article');
      host.id = 'discussion';
      const root = host.attachShadow({ mode: 'open' });
      root.adoptedStyleSheets = [new CSSStyleSheet()];
      const intro = document.createElement('p');
      intro.textContent = 'A discussion about how migrating birds find their way across oceans.';
      root.append(intro);
      document.body.prepend(host);
    });
    const root = page.locator('#discussion');
    const { ext, tabId } = await translate(context, extensionId, page);
    await expect(root.locator('interlyn-tr')).toHaveCount(1);
    await root.evaluate((host) => {
      const reply = document.createElement('p');
      reply.textContent = 'A new observation explains how the birds return to the same island.';
      host.shadowRoot!.append(reply);
    });
    const translation = root.locator('p').last().locator('interlyn-tr');
    await expect(translation).toContainText('new observation');
    await expect(translation).toHaveCSS('display', 'block');
    await saveSettings(ext, { engine: 'mock', learningMode: true });
    await expect(translation).toHaveCSS('filter', 'blur(5px)');
    await toggle(ext, tabId);
    await expect(root.locator('interlyn-tr')).toHaveCount(0);
    expect(await root.evaluate((host) => host.shadowRoot!.adoptedStyleSheets.length)).toBe(1);
  });

  test('a late shadow host joins on focus and releases translations when removed', async ({
    context,
    extensionId,
  }) => {
    const page = await openFixture(context, 'discussion.html');
    await page.evaluate(() => {
      const host = document.createElement('section');
      host.id = 'reply';
      document.body.prepend(host);
    });
    const { ext, tabId } = await translate(context, extensionId, page);
    await expect(page.locator('#framework-text > interlyn-tr')).toHaveCount(1);
    const host = page.locator('#reply');
    await host.evaluate((element) => {
      const shadow = element.attachShadow({ mode: 'open' });
      const details = document.createElement('p');
      details.tabIndex = 0;
      details.textContent = 'The author included the original field notes.';
      shadow.append('The reader has opened an expanded reply.', details);
    });
    await host.locator('p').focus();
    await expect(host.locator('interlyn-tr')).toHaveCount(2);
    await host.evaluate((element) => {
      const shadow = element.shadowRoot!;
      shadow.insertBefore(
        document.createTextNode(' It now includes a second sentence.'),
        shadow.firstChild!.nextSibling,
      );
    });
    await expect(host.locator('interlyn-tr').first()).toContainText('second sentence');
    const detached = await host.evaluateHandle((element) => {
      element.remove();
      return element.shadowRoot!;
    });
    await expect
      .poll(() =>
        detached.evaluate((shadow) => [
          shadow.querySelectorAll('interlyn-tr').length,
          shadow.adoptedStyleSheets.length,
        ]),
      )
      .toEqual([0, 0]);
    await toggle(ext, tabId);
  });

  test('same-origin frames follow the session through nested mounts, navigation and restore', async ({
    context,
    extensionId,
  }) => {
    const page = await openFixture(context, 'discussion.html');
    await page.evaluate(() => {
      const frame = document.createElement('iframe');
      frame.id = 'discussion';
      frame.src = '/discussion.html?embedded';
      document.body.prepend(frame);
    });
    const frame = page.frameLocator('#discussion');
    const paragraph = frame.locator('#feed .item');
    const source = 'Agents need memory to carry context from one session to the next.';
    await expect(paragraph).toHaveText(source);
    const { ext, tabId } = await translate(context, extensionId, page, {
      engine: 'mock',
      learningMode: true,
    });
    await expect(paragraph.locator('interlyn-tr')).toContainText(source);
    await expect(paragraph.locator('interlyn-tr')).toHaveCSS('display', 'block');
    await expect(paragraph.locator('interlyn-tr')).toHaveCSS('filter', 'blur(5px)');
    await frame.locator('body').evaluate((body) => {
      const host = body.ownerDocument.createElement('section');
      const nested = body.ownerDocument.createElement('iframe');
      nested.src = '/article.html?nested';
      host.attachShadow({ mode: 'open' }).append(nested);
      body.prepend(host);
    });
    await expect(frame.frameLocator('iframe').locator('h1 > interlyn-tr')).toContainText(
      'components of agent memory',
    );
    // Navigate through an opaque origin, then back to readable content.
    await page.locator('#discussion').evaluate((el) => {
      el.setAttribute('sandbox', '');
      (el as HTMLIFrameElement).src = '/long-article.html?opaque';
    });
    await expect(frame.locator('#p1')).toContainText('Paragraph 1');
    expect(
      await page
        .locator('#discussion')
        .evaluate((el) => (el as HTMLIFrameElement).contentDocument === null),
    ).toBe(true);
    expect(await frame.locator('interlyn-tr').count()).toBe(0);
    await page.locator('#discussion').evaluate((el) => {
      el.removeAttribute('sandbox');
      (el as HTMLIFrameElement).src = '/discussion.html?replacement';
    });
    await expect(paragraph.locator('interlyn-tr')).toContainText(source);
    await toggle(ext, tabId);
    await expect(paragraph).toHaveText(source);
    expect(
      await frame.locator('html').evaluate((el) => el.ownerDocument.adoptedStyleSheets.length),
    ).toBe(0);
  });

  test('content added later is translated automatically', async ({ context, extensionId }) => {
    const page = await openFixture(context, 'discussion.html');
    await translate(context, extensionId, page);
    await expect.poll(() => page.locator('#feed p.item > interlyn-tr').count()).toBe(1);

    await page.click('#more'); // "infinite scroll"
    await expect.poll(() => page.locator('#feed p.item > interlyn-tr').count()).toBe(4);
    await expect(page.locator('#feed p.item').nth(3).locator('interlyn-tr')).toContainText(
      'Loaded item number 3',
    );
  });

  test('a translation wiped by a framework re-render comes back without a new request', async ({
    context,
    extensionId,
  }) => {
    const page = await openFixture(context, 'discussion.html');
    await translate(context, extensionId, page);
    const target = page.locator('#framework-text > interlyn-tr');
    await expect(target).toHaveCount(1);

    await page.evaluate(() => (window as unknown as { rerender: () => void }).rerender());
    await expect(target).toHaveCount(0); // gone right after the re-render…
    await expect(target).toHaveCount(1); // …and restored from the results table
    await expect(target).toContainText('This paragraph is owned by a framework');
  });

  test('changed text gets a fresh translation, the stale one is removed', async ({
    context,
    extensionId,
  }) => {
    const page = await openFixture(context, 'discussion.html');
    await translate(context, extensionId, page);
    const target = page.locator('#framework-text > interlyn-tr');
    await expect(target).toContainText('owned by a framework');

    await page.evaluate(() => (window as unknown as { changeText: () => void }).changeText());
    await expect(target).toContainText('brand new text');
    await expect(target).toHaveCount(1);
  });

  test('restoring stops watching: later content is left alone', async ({
    context,
    extensionId,
  }) => {
    const page = await openFixture(context, 'discussion.html');
    const { ext, tabId } = await translate(context, extensionId, page);
    await expect.poll(() => countTranslations(page)).toBeGreaterThan(0);
    await toggle(ext, tabId);
    await expect.poll(() => countTranslations(page)).toBe(0);

    await page.click('#more');
    await page.waitForTimeout(800); // longer than the 300 ms mutation debounce
    expect(await countTranslations(page)).toBe(0);
  });
});

test.describe('viewport first', () => {
  test('only paragraphs within about one screen of the viewport are translated', async ({
    context,
    extensionId,
  }) => {
    const page = await openFixture(context, 'long-article.html');
    await page.setViewportSize({ width: 1000, height: 800 });
    await translate(context, extensionId, page);
    await expect.poll(() => countTranslations(page)).toBeGreaterThan(0);
    await page.waitForTimeout(500);

    // Paragraphs are 100px apart; viewport 800px + one screen of margin below ≈ 16 paragraphs.
    const translatedIds = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('p:has(> interlyn-tr)')].map((p) => Number(p.id.slice(1))),
      );
    let ids = await translatedIds();
    expect(Math.min(...ids)).toBe(1);
    expect(Math.max(...ids)).toBeLessThanOrEqual(24);
    expect(ids.length).toBeLessThan(30);

    // Jump to the middle: paragraphs around it get translated, the far end still does not.
    await page.evaluate(() => document.getElementById('p60')?.scrollIntoView());
    await expect.poll(async () => (await translatedIds()).includes(60)).toBe(true);
    await page.waitForTimeout(300);
    ids = await translatedIds();
    expect(ids).not.toContain(120);
    expect(ids).not.toContain(40); // was never within a screen of the viewport
  });
});
