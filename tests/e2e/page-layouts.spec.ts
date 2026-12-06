import type { Page } from '@playwright/test';

import { MOCK_PREFIX } from '../../src/background/engines/mock';
import { expect, test } from './extension';
import { countTranslations, openFixture, toggle, translate } from './page-helpers';

/** Exercises common page structures with offline fixtures. */
const PAGES = [
  {
    file: 'agent-memory-article.html',
    content: 'article p',
    topBar: 'header',
    links: true,
    code: false,
  },
  {
    file: 'api-reference.html',
    content: 'main p',
    topBar: 'nav.navigation',
    links: true,
    code: true,
  },
  {
    file: 'repository-readme.html',
    content: 'article.markdown-body p',
    topBar: 'header',
    links: true,
    code: true,
  },
  {
    file: 'encyclopedia.html',
    content: '#mw-content-text p',
    topBar: 'header',
    links: true,
    code: false,
  },
] as const;

const VIEWPORT = { width: 1280, height: 900 };

/** Content paragraphs worth translating that are within one screen of the viewport. */
async function nearViewportParagraphs(page: Page, selector: string) {
  return page.evaluate((sel) => {
    const height = window.innerHeight;
    return [...document.querySelectorAll(sel)].filter((p) => {
      const original = [...p.childNodes].filter(
        (n) => !(n instanceof Element && n.localName === 'interlyn-tr'),
      );
      const text = original
        .map((n) => n.textContent ?? '')
        .join('')
        .trim();
      const r = p.getBoundingClientRect();
      return (
        p.checkVisibility() &&
        text.length >= 60 &&
        r.height > 0 &&
        r.bottom > -height &&
        r.top < 2 * height
      );
    }).length;
  }, selector);
}

async function translatedParagraphs(page: Page, selector: string) {
  return page.locator(`${selector}:has(> interlyn-tr)`).count();
}

for (const site of PAGES) {
  test.describe(site.file, () => {
    test('translates content in place, keeps links/code, leaves the top bar alone, restores exactly', async ({
      context,
      extensionId,
    }) => {
      const page = await openFixture(context, site.file);
      await page.setViewportSize(VIEWPORT);
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));

      const bodyBefore = await page.evaluate(() =>
        new XMLSerializer().serializeToString(document.body),
      );
      const topBarBefore = await page.locator(site.topBar).first().boundingBox();
      const eligible = await nearViewportParagraphs(page, site.content);
      expect(eligible).toBeGreaterThan(0);

      const { ext, tabId } = await translate(context, extensionId, page);
      await expect.poll(() => translatedParagraphs(page, site.content)).toBeGreaterThan(0);
      await page.waitForTimeout(500); // let the remaining batches land

      // Every eligible paragraph near the viewport got a translation (a few may be withheld by
      // the layout guard or filters, never most of them).
      const translated = await translatedParagraphs(page, site.content);
      expect(translated).toBeGreaterThanOrEqual(Math.ceil(eligible * 0.8));

      // Translations are well-formed (no plain-text fallback) and look like the mock output.
      expect(await page.locator('interlyn-tr[data-interlyn-fallback]').count()).toBe(0);
      const sample = page.locator(`${site.content} > interlyn-tr`).first();
      await expect(sample).toContainText(MOCK_PREFIX);

      // Links inside translations keep their target; inline code is copied verbatim.
      const linkCheck = await page.evaluate((sel) => {
        for (const p of document.querySelectorAll(sel)) {
          const tr = [...p.children].find((c) => c.localName === 'interlyn-tr');
          const original = [
            ...p.querySelectorAll(':scope > a[href], :scope > :not(interlyn-tr) a[href]'),
          ];
          const copied = tr ? [...tr.querySelectorAll('a[href]')] : [];
          if (original.length > 0 && copied.length > 0) {
            return {
              ok: copied.every(
                (a, i) => a.getAttribute('href') === original[i]?.getAttribute('href'),
              ),
            };
          }
        }
        return { ok: null };
      }, site.content);
      // Pages declared to have linked/code paragraphs near the top must exercise these checks.
      if (site.links) expect(linkCheck.ok).toBe(true);
      else if (linkCheck.ok !== null) expect(linkCheck.ok).toBe(true);

      const codeCheck = await page.evaluate((sel) => {
        for (const p of document.querySelectorAll(sel)) {
          const tr = [...p.children].find((c) => c.localName === 'interlyn-tr');
          const originalCode = [...p.querySelectorAll('code')].filter(
            (c) => !c.closest('interlyn-tr'),
          );
          if (!tr || originalCode.length === 0) continue;
          const copied = [...tr.querySelectorAll('code')].map((c) => c.textContent);
          return (
            copied.length > 0 && copied.every((text, i) => text === originalCode[i]?.textContent)
          );
        }
        return null;
      }, site.content);
      if (site.code) expect(codeCheck).toBe(true);
      else if (codeCheck !== null) expect(codeCheck).toBe(true);

      // Original links are still clickable: none of them is covered by one of our nodes.
      const covered = await page.evaluate((sel) => {
        const links = [...document.querySelectorAll(`${sel} a[href]`)]
          .filter((a) => !a.closest('interlyn-tr'))
          .filter((a) => {
            const r = a.getBoundingClientRect();
            return r.width > 0 && r.top >= 0 && r.bottom <= window.innerHeight;
          })
          .slice(0, 20);
        return links.filter((a) => {
          const r = a.getBoundingClientRect();
          const hit = document.elementFromPoint(
            r.left + Math.min(4, r.width / 2),
            r.top + r.height / 2,
          );
          return (
            hit !== null && hit !== a && !a.contains(hit) && hit.closest('interlyn-tr') !== null
          );
        }).length;
      }, site.content);
      expect(covered).toBe(0);

      // The top navigation bar keeps its size.
      const topBarAfter = await page.locator(site.topBar).first().boundingBox();
      expect(
        Math.abs((topBarAfter?.height ?? 0) - (topBarBefore?.height ?? 0)),
      ).toBeLessThanOrEqual(2);

      expect(errors).toEqual([]);

      // Restore: the DOM is exactly what it was.
      expect(await toggle(ext, tabId)).toEqual({ ok: true, translating: false });
      await expect.poll(() => countTranslations(page)).toBe(0);
      expect(await page.evaluate(() => new XMLSerializer().serializeToString(document.body))).toBe(
        bodyBefore,
      );
    });
  });
}

test('expanding a documentation example reveals its translation', async ({
  context,
  extensionId,
}) => {
  const page = await openFixture(context, 'api-reference.html');
  await translate(context, extensionId, page);
  await page.locator('summary').click();
  await expect(page.locator('details p > interlyn-tr')).toContainText(MOCK_PREFIX);
});

test('short texts (headings, buttons, nav links) are translated on the same line', async ({
  context,
  extensionId,
}) => {
  const page = await openFixture(context, 'component-guide.html');
  await page.setViewportSize(VIEWPORT);
  await translate(context, extensionId, page);
  const h1 = page.locator('h1 > interlyn-tr');
  await expect(h1).toHaveCount(1);
  await expect(h1).toHaveAttribute('data-interlyn-layout', 'inline');
  const layouts = await page.evaluate(() => {
    const counts = { shortInline: 0, shortBlock: 0 };
    for (const tr of document.querySelectorAll('interlyn-tr')) {
      const text = tr.parentElement?.textContent ?? '';
      if (text.length - (tr.textContent?.length ?? 0) < 40) {
        if (tr.getAttribute('data-interlyn-layout') === 'inline') counts.shortInline += 1;
        else counts.shortBlock += 1;
      }
    }
    return counts;
  });
  expect(layouts.shortInline).toBeGreaterThan(5);
  expect(layouts.shortBlock).toBe(0);
});
