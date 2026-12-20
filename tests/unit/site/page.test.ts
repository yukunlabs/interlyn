import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { PAGES, renderPage, SITE_SHOTS, STYLES, TEXTS, type Facts } from '../../../site/page';
import { ENGINES } from '../../../src/shared/types';
import { loadHtml } from '../helpers/dom';

const facts: Facts = {
  repository: 'https://github.com/someone/reader',
  release: {
    version: '1.2.3',
    date: '2027-02-03',
    intro: 'Reads <b> & `code`.',
    groups: [{ title: 'Reading', items: ['**Faster**, see [notes](https://example.com/n).'] }],
  },
  shortcuts: [
    { command: 'toggle-translation', keys: ['Alt', 'T'] },
    { command: 'toggle-split', keys: ['Ctrl', 'Shift', 'Y'] },
    { command: 'toggle-learning', keys: ['Alt', 'L'] },
  ],
  shots: Object.fromEntries(
    SITE_SHOTS.map((name) => [name, { width: 640, height: 400 }]),
  ) as Facts['shots'],
};

/** The shape of a text file: its keys, with the values left out. */
const shape = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(shape);
  if (typeof value !== 'object' || value === null) return typeof value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, inner]) => [key, shape(inner)]),
  );
};

it('has the same texts in both languages', () => {
  expect(shape(TEXTS.zh)).toEqual(shape(TEXTS.en));
});

describe.each(PAGES)('the page in $lang', ({ lang, path }) => {
  const html = renderPage(lang, facts);
  const page = loadHtml(html);
  const links = [...page.querySelectorAll('a')].map((a) => a.getAttribute('href') ?? '');

  it('offers the ZIP that the release workflow publishes', () => {
    expect(links).toContain(
      'https://github.com/someone/reader/releases/download/v1.2.3/interlyn-1.2.3-chrome.zip',
    );
    expect(page.querySelector('.hero')?.textContent).toContain('1.2.3');
  });

  it('shows what the code says: languages, engines and shortcuts', () => {
    expect(page.querySelectorAll('.languages li')).toHaveLength(12);
    const engines = [...page.querySelectorAll('[data-engine]')].map((el) =>
      el.getAttribute('data-engine'),
    );
    expect(engines).toEqual(ENGINES.filter((engine) => engine !== 'mock'));
    const keys = [...page.querySelectorAll('.shortcuts dt')].map((el) =>
      [...el.querySelectorAll('kbd')].map((kbd) => kbd.textContent),
    );
    expect(keys).toEqual([
      ['Alt', 'T'],
      ['Ctrl', 'Shift', 'Y'],
      ['Alt', 'L'],
    ]);
  });

  it('refuses an engine or a shortcut that has no text yet', () => {
    const unknown = { ...facts, shortcuts: [{ command: 'toggle-new', keys: ['Alt', 'N'] }] };
    expect(() => renderPage(lang, unknown)).toThrow('toggle-new');
  });

  it('shows every picture in light and dark, with its size and a description', () => {
    const images = [...page.querySelectorAll('img[src*="images/"]')];
    const shown = images.map(
      (img) => /images\/(.+)-light\.png$/.exec(img.getAttribute('src')!)?.[1],
    );
    const shared = page.querySelector('meta[property="og:image"]')?.getAttribute('content');
    expect(shared).toBe('https://someone.github.io/reader/images/side-by-side-light.png');
    expect([...shown, 'side-by-side'].sort()).toEqual([...SITE_SHOTS].sort());
    for (const img of images) {
      expect(img.getAttribute('alt')).toBeTruthy();
      expect(img.getAttribute('width')).toBe('640');
      expect(img.parentElement?.querySelector('source')?.getAttribute('srcset')).toBe(
        img.getAttribute('src')!.replace('-light', '-dark'),
      );
    }
  });

  it('loads nothing from other servers and runs no script', () => {
    expect(page.querySelectorAll('script, iframe, style, [style]')).toHaveLength(0);
    const loaded = [
      ...page.querySelectorAll('img, source, link[rel~="stylesheet"], link[rel="icon"]'),
    ].map((el) => el.getAttribute('src') ?? el.getAttribute('srcset') ?? el.getAttribute('href')!);
    expect(loaded.length).toBeGreaterThan(0);
    for (const url of loaded)
      expect(url).toMatch(path === '' ? /^[a-z][^:]*$/ : /^\.\.\/[a-z][^:]*$/);
    expect(
      page.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content'),
    ).toContain("default-src 'none'");
  });

  it('moves only for visitors who have not turned motion off', () => {
    const sheets = [...page.querySelectorAll('link[rel="stylesheet"]')];
    expect(sheets.map((link) => link.getAttribute('href')!.split('/').at(-1))).toEqual([...STYLES]);
    const motion = sheets.find((link) => link.getAttribute('href')!.endsWith('motion.css'));
    expect(motion?.getAttribute('media')).toContain('(prefers-reduced-motion: no-preference)');
    const still = readFileSync(resolve(import.meta.dirname, '../../../site/style.css'), 'utf8');
    expect(still).not.toMatch(/animation|@keyframes|view-timeline/);
  });

  it('shows both views with the keys that open them', () => {
    const keys = (view: string) =>
      [...page.querySelectorAll(`.caption.${view} kbd`)].map((kbd) => kbd.textContent);
    expect(keys('inline')).toEqual(['Alt', 'T']);
    expect(keys('split')).toEqual(['Ctrl', 'Shift', 'Y']);
    const withoutKeys = loadHtml(renderPage(lang, { ...facts, shortcuts: [] }));
    expect(withoutKeys.querySelectorAll('.caption')).toHaveLength(3);
    expect(withoutKeys.querySelectorAll('.caption kbd')).toHaveLength(0);
  });

  it('points to itself and to the other language', () => {
    expect(page.documentElement.getAttribute('lang')).toBe(lang === 'zh' ? 'zh-CN' : 'en');
    expect(page.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(
      `https://someone.github.io/reader/${path}`,
    );
    expect(page.querySelectorAll('link[rel="alternate"][hreflang]')).toHaveLength(3);
    expect(links).toContain(lang === 'zh' ? '../' : 'zh/');
  });

  it('leaves no placeholder behind', () => {
    expect(html).not.toMatch(/\{[a-z]+\}|undefined|\[object/i);
  });
});

it('shows the changelog as text, with its simple formatting', () => {
  const news = loadHtml(renderPage('en', facts)).querySelector('.news')!;
  expect(news.textContent).toContain('Reads <b> & code.');
  expect(news.querySelector('code')?.textContent).toBe('code');
  expect(news.querySelector('li strong')?.textContent).toBe('Faster');
  expect(news.querySelector('li a')?.getAttribute('href')).toBe('https://example.com/n');
});
