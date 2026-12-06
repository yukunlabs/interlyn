import { describe, expect, it } from 'vitest';

import chineseSentences from './fixtures/chinese-sentences.json';

import { alignSentences, beadOf, sentenceSpans, spanIndexAt } from '../../../src/core/sentences';

const pieces = (text: string, lang: string) =>
  sentenceSpans(text, lang).map(([s, e]) => text.slice(s, e));

// Corresponding passages include abbreviations, closing quotes and quoted speech.
const EN =
  'On the second day, the agent noted (wrongly) that the shop was by the river. Leaving the shop, it said, “Mt Hood is to the north,” and wrote in its log: “Mt Hood FOUND.” But Mt. Hood was not to the north. Two steps later, the agent crossed the bridge and ended up back on the road it had just walked (Figure 3). Its map tool did not show the bridge, so the agent decided, “I went too far east,” and that its first guess had been right. It had not.';
const ZH = chineseSentences.quotedPassage.join('');

describe('sentences', () => {
  it('splits English and Chinese into trimmed sentences', () => {
    expect(pieces('  Agents forget. Memory helps!  Does it scale? ', 'en')).toEqual([
      'Agents forget.',
      'Memory helps!',
      'Does it scale?',
    ]);
    const examples = chineseSentences.questionsAndExclamations;
    expect(pieces(examples.join(''), 'zh')).toEqual(examples);
  });

  it('keeps abbreviations and closing quotes inside their sentence', () => {
    expect(pieces(EN, 'en')).toEqual([
      'On the second day, the agent noted (wrongly) that the shop was by the river.',
      'Leaving the shop, it said, “Mt Hood is to the north,” and wrote in its log: “Mt Hood FOUND.”',
      'But Mt. Hood was not to the north.',
      'Two steps later, the agent crossed the bridge and ended up back on the road it had just walked (Figure 3).',
      'Its map tool did not show the bridge, so the agent decided, “I went too far east,” and that its first guess had been right.',
      'It had not.',
    ]);
    expect(pieces(ZH, 'zh')).toEqual(chineseSentences.quotedPassage);
    expect(pieces('See e.g. the docs. Then run it.', 'en')).toEqual([
      'See e.g. the docs.',
      'Then run it.',
    ]);
  });

  it('pairs sentences by length, also when the model merged two into one', () => {
    const lengths = (text: string, lang: string) =>
      sentenceSpans(text, lang).map(([s, e]) => e - s);
    const beads = alignSentences(lengths(EN, 'en'), lengths(ZH, 'zh'));
    // Hovering the fourth English sentence highlights the fourth Chinese sentence.
    expect(beadOf(beads, 'source', 3)).toEqual({ source: [3, 4], target: [3, 4] });

    // Three English sentences, the last two merged into one Chinese sentence.
    const merged = alignSentences([60, 30, 34], [28, 30]);
    expect(merged).toEqual([
      { source: [0, 1], target: [0, 1] },
      { source: [1, 3], target: [1, 2] },
    ]);
    expect(beadOf(merged, 'source', 2)).toEqual({ source: [1, 3], target: [1, 2] });
    expect(alignSentences([], [3])).toEqual([]);
  });

  it('finds the sentence under an offset', () => {
    const spans = sentenceSpans('One two. Three four.', 'en');
    expect(spanIndexAt(spans, 0)).toBe(0);
    expect(spanIndexAt(spans, 8)).toBe(1); // the space between counts as the next sentence
    expect(spanIndexAt(spans, 99)).toBe(1);
    expect(spanIndexAt([], 3)).toBeNull();
  });
});
