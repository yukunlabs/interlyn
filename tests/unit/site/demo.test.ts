import { expect, it } from 'vitest';

import {
  ARTICLE,
  demoCss,
  demoSubtitles,
  demoWindow,
  PARAGRAPHS,
  translationCss,
} from '../../../site/demo';
import { HOVER_HIGHLIGHT_CSS, INLINE_TRANSLATION_CSS } from '../../../src/shared/inline-style';
import { loadHtml } from '../helpers/dom';

const sentences = [ARTICLE.title, ...ARTICLE.paragraphs.flat()];
const demo = loadHtml(demoWindow('icon.svg'));
const idsIn = (selector: string) =>
  [...demo.querySelectorAll(`${selector} [data-s]`)].map((el) => [
    el.getAttribute('data-s'),
    el.textContent,
  ]);

it('joins sentences the way each language does', () => {
  expect(PARAGRAPHS[0]).toEqual(ARTICLE.title);
  const [first, second] = ARTICLE.paragraphs[1]!;
  expect(PARAGRAPHS[2]).toEqual([`${first![0]} ${second![0]}`, `${first![1]}${second![1]}`]);
});

it('shows the whole article inline and side by side, with each sentence linked', () => {
  const numbered = (side: 0 | 1) => sentences.map((pair, i) => [String(i), pair[side]]);
  expect(idsIn('.translation')).toEqual(numbered(1));
  expect(idsIn('.source .tr')).toEqual(numbered(1));
  expect(idsIn('.source').filter(([, text]) => /^[A-Z]/.test(text!))).toEqual(numbered(0));
});

it('is left alone by translators, Interlyn included', () => {
  expect(demo.querySelector('.window')?.getAttribute('translate')).toBe('no');
  expect(demo.querySelector('interlyn-tr')).toBeNull();
});

it("wears the extension's own styles", () => {
  const css = translationCss();
  expect(demoCss()).toContain(css);
  expect(css).toContain('filter: blur(5px)');
  expect(css).toContain(/background-color: [^;]+;/.exec(HOVER_HIGHLIGHT_CSS)![0]);
  // Every rule of the extension is still there, aimed at the demo instead of the visitor's page.
  expect(css.match(/\{/g)!.length).toBe(INLINE_TRANSLATION_CSS.match(/\{/g)!.length);
  expect(css).not.toMatch(/interlyn-tr|:root|::highlight/);
  for (let i = 0; i < sentences.length; i++) expect(css).toContain(`[data-s="${i}"]:hover`);
});

it('links every marked word of the subtitles to one on the other line', () => {
  const subtitles = loadHtml(demoSubtitles());
  const marked = (lang: string) =>
    [...subtitles.querySelectorAll(`[lang="${lang}"] [data-w]`)].map((el) =>
      el.getAttribute('data-w'),
    );
  expect(marked('en')).toEqual(['1', '2', '3', '4', '5']);
  expect(marked('zh-CN').sort()).toEqual(marked('en'));
  expect(subtitles.querySelector('.subtitles')?.getAttribute('translate')).toBe('no');
  for (const word of marked('en')) expect(demoCss()).toContain(`[data-w="${word}"]:hover`);
});

it('names only terms that the article really translates the same way each time', () => {
  expect(ARTICLE.terms.length).toBeGreaterThan(0);
  for (const [term, translation] of ARTICLE.terms) {
    const uses = sentences.filter(([source]) => new RegExp(`\\b${term}\\b`, 'i').test(source));
    expect(uses.length, term).toBeGreaterThan(0);
    for (const [, translated] of uses) expect(translated).toContain(translation);
  }
  const { term, from, to } = ARTICLE.glossary;
  const use = sentences.find(([source]) => new RegExp(`\\b${term}\\b`).test(source))!;
  expect(use[1]).toContain(from);
  expect(to).not.toBe(from);
});
