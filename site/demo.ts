/**
 * The article in the product page's window: real text with the extension's own styles, so that it
 * changes with them. The pictures of the extension (scripts/take-screenshots.ts) show it too.
 */
import {
  HOVER_HIGHLIGHT,
  INLINE_TRANSLATION_CSS,
  TRANSLATION_TAG,
} from '../src/shared/inline-style';
import { SUBTITLE_FONTS } from '../src/shared/subtitle-fonts';
import article from './article.json' with { type: 'json' };
import { each, esc } from './html';

/** A piece of the article and its Simplified Chinese translation. */
export type Pair = readonly [source: string, translation: string];

export const ARTICLE = article as unknown as {
  title: Pair;
  /** Paragraphs as lists of sentences. */
  paragraphs: Pair[][];
  terms: Pair[];
  glossary: { term: string; from: string; to: string };
  /** One sentence in parts; parts with the same number mean the same. */
  subtitle: Record<'source' | 'translation', Array<[text: string, link?: number]>>;
};

/** The title and each paragraph as a whole. */
export const PARAGRAPHS: readonly Pair[] = [
  ARTICLE.title,
  ...ARTICLE.paragraphs.map((sentences): Pair => [
    sentences.map(([source]) => source).join(' '),
    sentences.map(([, translation]) => translation).join(''),
  ]),
];

const blocks = [[ARTICLE.title], ...ARTICLE.paragraphs];
/** Each sentence's number in the article: the same on both sides. */
const firstOf = (block: number) => blocks.slice(0, block).flat().length;

function sentences(block: number, side: 0 | 1): string {
  return blocks[block]!.map(
    (pair, i) => `<span data-s="${firstOf(block) + i}">${esc(pair[side])}</span>`,
  ).join(side === 0 ? ' ' : '');
}

const CURSOR =
  '<svg class="cursor" viewBox="0 0 18 26" aria-hidden="true"><path d="M1.5 1.5v19.2l4.6-4.3 3 7 3.4-1.5-3-6.8h6.4z"/></svg>';

/** The browser window: the article, its translation below each paragraph, and the same beside it. */
export function demoWindow(icon: string): string {
  const all = blocks.map((_, i) => i);
  const block = (i: number, content: string) =>
    `<p${i === 0 ? ' class="title"' : ''}>${content}</p>`;
  return `<div class="window" translate="no">
          <div class="bar"><i></i><i></i><i></i><span>reader.example</span><img src="${icon}" width="24" height="24" alt=""></div>
          <div class="view">
            <div class="pane source" lang="en"><div class="sheet">${each(all, (i) =>
              block(
                i,
                `${sentences(i, 0)}<span class="fold"><span><span class="tr" lang="zh-CN">${sentences(i, 1)}</span></span></span>${i === 3 ? CURSOR : ''}`,
              ),
            )}</div></div>
            <div class="pane translation" lang="zh-CN" aria-hidden="true"><div class="sheet">${each(
              all,
              (i) => block(i, sentences(i, 1)),
            )}</div></div>
          </div>
        </div>`;
}

/** Three paragraphs as learning mode shows them: each translation waits for the pointer. */
export function demoLearning(): string {
  return `<div class="learning" data-interlyn-learning="blur" translate="no" lang="en">${each(
    [2, 3, 4],
    (i) =>
      `<p>${sentences(i, 0)}<span class="tr" lang="zh-CN">${sentences(i, 1)}</span>${i === 3 ? CURSOR : ''}</p>`,
  )}</div>`;
}

/** The subtitles in the film: the original, and its translation below it. */
export function demoSubtitles(): string {
  const line = (side: 'source' | 'translation', between: string) =>
    ARTICLE.subtitle[side]
      .map(([text, link]) => (link ? `<span data-w="${link}">${esc(text)}</span>` : esc(text)))
      .join(between);
  return `<div class="subtitles" translate="no"><p lang="en">${line('source', ' ')}</p><p lang="zh-CN">${line('translation', '')}</p></div>`;
}

/** The extension's styles for a translated page, aimed at the window instead of the whole page. */
export function translationCss(): string {
  const linked = each(
    blocks.flat().map((_, i) => i),
    (i) => `${i ? ',\n' : ''}.window:has([data-s="${i}"]:hover) [data-s="${i}"]`,
  );
  return INLINE_TRANSLATION_CSS.replaceAll(`::highlight(${HOVER_HIGHLIGHT})`, linked)
    .replaceAll(TRANSLATION_TAG, '.tr')
    .replaceAll(':root', '.learning');
}

/** The extension's subtitle font, and the pairs that light up under the pointer. */
function subtitleCss(): string {
  const words = ARTICLE.subtitle.source.flatMap(([, link]) => link ?? []);
  const pointed = each(
    words,
    (n) => `${n === words[0] ? '' : ',\n'}.subtitles:has([data-w="${n}"]:hover) [data-w="${n}"]`,
  );
  return `
.subtitles { font-family: ${SUBTITLE_FONTS.standard.family}; }
${pointed} { background: rgba(255, 196, 0, 0.42); }
`;
}

/** Everything in the demos that comes from the extension: demo.css. */
export const demoCss = () => translationCss() + subtitleCss();
