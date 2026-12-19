/**
 * Identify dictionary-sized selections and keep the sentence where the reader found a word.
 */

import { sentenceSpans } from './sentences';

const WORDS = /^\p{Script=Latin}(?:[\p{Script=Latin}'’\- ]*\p{Script=Latin})?$/u;

/** A word or a short phrase (≤ 4 words, Latin letters): dictionary; anything else: translation. */
export function isLookupCandidate(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > 40) return false;
  if (!WORDS.test(trimmed.normalize('NFC'))) return false;
  return trimmed.split(/\s+/).length <= 4;
}

/** The sentence of `context` that contains `text` (case-insensitive), else the context's start. */
export function sentenceWith(context: string, text: string): string {
  const word = text.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // The word on its own first ("art", not "start"), else wherever the letters occur.
  const at = [`(?<![\\p{L}\\p{N}])${word}(?![\\p{L}\\p{N}])`, word]
    .map((pattern) => context.search(new RegExp(pattern, 'iu')))
    .find((index) => index >= 0);
  const spans = sentenceSpans(context, 'en');
  const span =
    spans.find(([start, end]) => at !== undefined && at >= start && at < end) ?? spans[0];
  return span ? context.slice(span[0], span[1]).slice(0, 500) : context.slice(0, 500);
}
