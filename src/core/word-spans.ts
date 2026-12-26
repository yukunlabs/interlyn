/** Where the words of a text are, for readers who point at one. */

import type { Span } from './sentences';

/** Words with their hyphens ("follow-up" is one), without the punctuation around them. */
export function wordSpans(text: string, lang: string): Span[] {
  const spans: Array<[number, number]> = [];
  const segmenter = new Intl.Segmenter(lang || 'en', { granularity: 'word' });
  for (const { segment, index, isWordLike } of segmenter.segment(text)) {
    if (!isWordLike) continue;
    const previous = spans[spans.length - 1];
    if (previous && text.slice(previous[1], index) === '-') previous[1] = index + segment.length;
    else spans.push([index, index + segment.length]);
  }
  return spans;
}
