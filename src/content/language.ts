/**
 * The page's language: Chrome's on-device detector (CLD) on the page's visible
 * text, falling back to the page's own `<html lang>` when the detector isn't sure. No network.
 * The detector says just "zh" for both written forms of Chinese; the characters decide.
 */

import { browser } from 'wxt/browser';

import { canonicalLanguage, chineseForm, isChinese } from '../core/languages';
import { readableText } from './reading-context';

export const LANGUAGE_SAMPLE_CHARS = 4_000;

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
