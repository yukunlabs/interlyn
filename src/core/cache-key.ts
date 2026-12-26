/**
 * Translation and document cache keys.
 *
 * A segment translation depends on its source, the target language, style, engine + model, the
 * first-mention setting and the glossary terms it actually contains — only those terms, so editing
 * one term invalidates just the segments that use it.
 */

import type { Medium } from '../shared/types';
import type { GlossaryTerm } from './glossary';
import { cyrb53 } from './segment-id';

const hash = (text: string) => cyrb53(text).toString(16).padStart(14, '0');

export function translationKey(input: {
  source: string;
  targetLang: string;
  style: string;
  /** Engine + model identity, e.g. "anthropic:claude-haiku-5-5". */
  engine: string;
  firstMention: boolean;
  /** Glossary terms that occur in this segment. */
  terms: readonly GlossaryTerm[];
  /** The same sentence reads differently in a page and in a video. */
  medium?: Medium;
}): string {
  const terms = input.terms
    .map((t) => `${t.source.toLowerCase()}=${t.target}${t.note ? `\u0002${t.note}` : ''}`)
    .sort()
    .join('\u0001');
  return [
    input.medium === 'captions' ? 'c1' : 't1',
    hash(input.source),
    input.targetLang,
    input.style,
    input.engine,
    input.firstMention ? 'fm' : '-',
    hash(terms),
  ].join(':');
}

/** Which words of a sentence became which words of this translation of it. */
export function linksKey(input: { source: string; translation: string; engine: string }): string {
  return ['l1', hash(input.source), hash(input.translation), input.engine].join(':');
}

/** Pass-1 brief of a document for one engine + model, in one target language (its terms are). */
export function briefKey(input: {
  title: string;
  mainText: string;
  engine: string;
  targetLang: string;
  medium?: Medium;
}): string {
  const version = input.medium === 'captions' ? 'cb1' : 'b2';
  return [version, input.engine, input.targetLang, hash(`${input.title}\n${input.mainText}`)].join(
    ':',
  );
}
