/**
 * The page's language: Chrome's on-device detector (CLD) on the page's visible
 * text, falling back to the page's own `<html lang>` when the detector isn't sure. No network.
 * The detector says just "zh" for both written forms of Chinese; the characters decide.
 */

import { browser } from 'wxt/browser';

import { canonicalLanguage, chineseForm, isChinese, sameLanguage } from '../core/languages';
import { readableText } from './reading-context';

const LANGUAGE_SAMPLE_CHARS = 4_000;

export async function detectTextLanguage(text: string, declared = ''): Promise<string> {
  const sample = text.slice(0, LANGUAGE_SAMPLE_CHARS);
  if (sample.length >= 20) {
    try {
      const result = await browser.i18n.detectLanguage(sample);
      const top = result.languages[0];
      if (result.isReliable && top && top.language !== 'und') {
        if (top.language.toLowerCase() !== 'zh') return top.language;
        return chineseForm(sample) ?? (isChinese(declared) ? declared : 'zh');
      }
    } catch {
      // detector unavailable: use the declaration
    }
  }
  return declared || 'und';
}

export function detectPageLanguage(doc: Document): Promise<string> {
  const root = doc.querySelector('main, article') ?? doc.body;
  return detectTextLanguage(
    root ? readableText(root, LANGUAGE_SAMPLE_CHARS) : '',
    canonicalLanguage(doc.documentElement.lang),
  );
}

/** After this much text whose language could not be told, waiting for more would not help. */
const UNDECIDED_CHARS = 1_000;

/**
 * The language of a file read page by page, known as early as possible. A cover does not decide
 * it: one with too little text says nothing, and one in the target language may introduce a text
 * in another. Null: the file has no text.
 */
export function createPagedLanguage(
  targetLang: string,
  detect: (sample: string) => Promise<string> = detectTextLanguage,
) {
  const { promise, resolve } = Promise.withResolvers<string | null>();
  let found: string | null = null;
  let undecided = 0;
  let detection = Promise.resolve();
  let settled = false;
  const settle = () => {
    settled = true;
    resolve(found);
  };
  return {
    language: promise,
    get settled() {
      return settled;
    },
    add(text: string) {
      detection = detection.then(async () => {
        if (settled) return;
        const sample = text.slice(0, LANGUAGE_SAMPLE_CHARS);
        const language = await detect(sample);
        if (language === 'und') {
          found ??= language;
          undecided += sample.length;
          if (found === 'und' && undecided >= UNDECIDED_CHARS) settle();
          return;
        }
        found = language;
        if (!sameLanguage(language, targetLang)) settle();
      });
    },
    /** The file has been read to its end. */
    end() {
      void detection.then(settle);
    },
  };
}
