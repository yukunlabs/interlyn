/**
 * Identify dictionary-sized selections and keep the sentence where the reader found a word.
 */

import { sentenceSpans } from './sentences';

/** A word or a short phrase (≤ 4 words, Latin letters): dictionary; anything else: translation. */
export function isLookupCandidate(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > 40) return false;
  if (!/^[A-Za-z](?:[A-Za-z'’\- ]*[A-Za-z])?$/.test(trimmed)) return false;
  return trimmed.split(/\s+/).length <= 4;
}

/** The sentence of `context` that contains `text` (case-insensitive), else the context's start. */
export function sentenceWith(context: string, text: string): string {
  const lower = context.toLowerCase();
  const at = lower.indexOf(text.trim().toLowerCase());
  const spans = sentenceSpans(context, 'en');
  const span = spans.find(([start, end]) => at >= start && at < end) ?? spans[0];
  return span ? context.slice(span[0], span[1]).slice(0, 500) : context.slice(0, 500);
}
