// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { atTime } from '../../../src/background/selection-service';
import { buildLookupPrompt, createLookupStream } from '../../../src/core/prompt/lookup';
import { wordSpans } from '../../../src/core/word-spans';
import { isContentRequest, isSelectionAsk } from '../../../src/shared/messages/guards';

const words = (text: string, lang = 'en') =>
  wordSpans(text, lang).map(([start, end]) => text.slice(start, end));

describe('words of a subtitle', () => {
  it('finds them without punctuation, hyphens and apostrophes included', () => {
    expect(words("It's a follow-up, isn't it?")).toEqual(["It's", 'a', 'follow-up', "isn't", 'it']);
    expect(words('one - two')).toEqual(['one', 'two']);
    expect(words('')).toEqual([]);
  });

  it('finds them in a language without spaces', () => {
    expect(words('\u6771\u4eac\u306b\u884c\u304f', 'ja').length).toBeGreaterThan(1);
  });
});

describe('looking up a word of a subtitle', () => {
  const input = { text: 'oven', context: 'The oven is hot.', title: 'A film' };

  it('asks which part of the translation is the word, only when there is one', () => {
    const page = buildLookupPrompt(input);
    expect(page.system + page.user).not.toMatch(/match|captions|Subtitle/);
    const subtitle = buildLookupPrompt({ ...input, translation: 'Der Ofen ist heiss.' });
    expect(subtitle.system).toContain('{"match"');
    expect(subtitle.system).toContain('misheard');
    expect(subtitle.user).toContain('Der Ofen ist heiss.');
  });

  it('passes the part on, and keeps it out of the entry that is saved', () => {
    const stream = createLookupStream();
    stream.push('{"headword": "oven"}\n{"match": "Ofen"}\n');
    expect(stream.draft.match).toBe('Ofen');
    stream.push('{"inContext": "Where bread is baked."}\n');
    expect(stream.end()).toEqual(expect.not.objectContaining({ match: 'Ofen' }));
  });

  it('accepts only sensible messages', () => {
    const ask = { type: 'lookup', text: 'oven', context: '' };
    expect(isSelectionAsk({ ...ask, translation: 'Ofen' })).toBe(true);
    expect(isSelectionAsk({ ...ask, translation: 5 })).toBe(false);
    const add = { type: 'vocab/add', entry: { headword: 'oven' }, sentence: '' };
    expect(isContentRequest({ ...add, at: 12 })).toBe(true);
    expect(isContentRequest({ ...add, at: -1 })).toBe(false);
    expect(isContentRequest({ ...add, at: '12' })).toBe(false);
  });

  it('links to the moment in the video, and leaves other addresses alone', () => {
    expect(atTime('https://www.youtube.com/watch?v=abc&t=5s', 90)).toBe(
      'https://www.youtube.com/watch?v=abc&t=90s',
    );
    expect(atTime('https://example.com/a', 90)).toBe('https://example.com/a');
    expect(atTime('https://www.youtube.com/watch?v=abc', undefined)).toBe(
      'https://www.youtube.com/watch?v=abc',
    );
    expect(atTime('', 90)).toBe('');
  });
});
