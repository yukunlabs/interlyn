// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { captionSentences, parseCaptions } from '../../../src/core/captions';

/** Captions as the player receives them when YouTube wrote them itself: a time for every word. */
const automatic = (
  lines: Array<{ at: number; words: string; every?: number; speaker?: boolean; lasts?: number }>,
) =>
  JSON.stringify({
    events: [
      { tStartMs: 0, dDurationMs: 60_000, id: 1 },
      ...lines.flatMap(({ at, words, every = 300, speaker, lasts }) => [
        {
          tStartMs: at,
          dDurationMs: lasts ?? 5_000,
          segs: words.split(' ').map((word, i) => ({
            utf8: i === 0 ? word : ` ${word}`,
            ...(i > 0 ? { tOffsetMs: i * every } : {}),
            ...(speaker && i === 0 ? { isSpeakerChange: 1 } : {}),
          })),
        },
        { tStartMs: at + 10, dDurationMs: 1_000, aAppend: 1, segs: [{ utf8: '\n' }] },
      ]),
    ],
  });

/** Captions a person wrote: whole lines, no times inside them. */
const written = (lines: Array<[at: number, lasts: number, text: string]>) =>
  JSON.stringify({
    events: lines.map(([tStartMs, dDurationMs, utf8]) => ({
      tStartMs,
      dDurationMs,
      segs: [{ utf8 }],
    })),
  });

const sentences = (json: string, lang = 'en') => captionSentences(parseCaptions(json)!, lang);
const texts = (json: string, lang = 'en') => sentences(json, lang).map((s) => s.text);

describe('captions to sentences', () => {
  it('joins fragments into whole sentences with the time of their words', () => {
    const result = sentences(
      automatic([
        { at: 1_000, words: 'The bakery opens at six' },
        { at: 2_500, words: 'every morning. Bread sells' },
        { at: 3_700, words: 'out by nine.' },
      ]),
    );
    expect(result.map((s) => [s.text, s.start])).toEqual([
      ['The bakery opens at six every morning.', 1_000],
      ['Bread sells out by nine.', 3_100],
    ]);
  });

  it('does not end a sentence after an abbreviation', () => {
    expect(texts(automatic([{ at: 0, words: 'We asked Dr. Lee about it. She agreed.' }]))).toEqual([
      'We asked Dr. Lee about it.',
      'She agreed.',
    ]);
  });

  it('never lets a sentence last into the next one, although captions overlap', () => {
    const result = sentences(
      automatic([
        { at: 0, words: 'One two three.', lasts: 9_000 },
        { at: 1_000, words: 'Four five six.', lasts: 9_000 },
      ]),
    );
    expect(result).toHaveLength(2);
    expect(result[0]!.end).toBeLessThanOrEqual(result[1]!.start);
  });

  it('gives the words of a written caption times inside it, in order', () => {
    const words = parseCaptions(
      written([
        [1_000, 2_000, 'First we open\nthe garden gate'],
        [3_000, 1_000, 'and walk in'],
      ]),
    )!;
    expect(words.map((w) => w.text).join(' ')).toBe('First we open the garden gate and walk in');
    expect(words[0]!.start).toBe(1_000);
    expect(words.slice(0, 6).every((w) => w.start >= 1_000 && w.end <= 3_000)).toBe(true);
    expect(words[6]!.start).toBe(3_000);
    expect(words.every((w, i) => i === 0 || w.start >= words[i - 1]!.start)).toBe(true);
  });

  it('splits captions without punctuation at pauses', () => {
    const line = 'we plant the seeds in spring and wait for rain';
    const json = automatic(
      Array.from({ length: 12 }, (_, i) => ({ at: i * 4_000, words: line, every: 250 })),
    );
    const result = sentences(json);
    expect(result.length).toBeGreaterThan(5);
    for (const sentence of result) {
      expect(sentence.words.length).toBeLessThanOrEqual(24);
      // Every pause is between two lines, so every sentence starts with a line.
      expect(sentence.text.startsWith('we plant')).toBe(true);
    }
    expect(result.flatMap((s) => s.words)).toHaveLength(12 * 10);
  });

  it('keeps a long sentence whole when the captions have punctuation', () => {
    const long = `${Array.from({ length: 50 }, (_, i) => `word${i}`).join(' ')}.`;
    expect(texts(automatic([{ at: 0, words: long }]))).toEqual([long]);
  });

  it('leaves out sound labels and ends the sentence there', () => {
    expect(
      texts(
        automatic([
          { at: 0, words: 'welcome back' },
          { at: 1_000, words: '[Music]' },
          { at: 2_000, words: 'today we bake' },
        ]),
      ),
    ).toEqual(['welcome back', 'today we bake']);
    expect(texts(written([[0, 1_000, '[door closes]\nWho is there?']]))).toEqual(['Who is there?']);
  });

  it('never joins two speakers', () => {
    expect(
      texts(
        automatic([
          { at: 0, words: 'so you started in' },
          { at: 1_300, words: '>> in a garage', speaker: true },
        ]),
      ),
    ).toEqual(['so you started in', 'in a garage']);
  });

  it('joins languages without spaces between words', () => {
    const zh = '\u4eca\u5929\u5929\u6c14\u5f88\u597d\u3002';
    expect(texts(written([[0, 1_000, `${zh.slice(0, 3)}\n${zh.slice(3)}`]]), 'zh')).toEqual([zh]);
  });

  it('refuses what is not captions', () => {
    expect(parseCaptions('')).toBeNull();
    expect(parseCaptions('<html>')).toBeNull();
    expect(parseCaptions('{"events": 3}')).toBeNull();
    expect(parseCaptions('{"events": []}')).toBeNull();
    expect(
      parseCaptions('{"events":[{"tStartMs":"x","segs":[{"utf8":"a"}]},null,{"segs":7}]}'),
    ).toBeNull();
  });
});
