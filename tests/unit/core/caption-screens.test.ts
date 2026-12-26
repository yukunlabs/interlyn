// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { captionScreens, screenAt, translationFor } from '../../../src/core/caption-screens';
import type { CaptionSentence } from '../../../src/core/captions';

const sentence = (text: string, start: number, every = 300): CaptionSentence => {
  const words = text
    .split(' ')
    .map((word, i) => ({ text: word, start: start + i * every, end: start + (i + 1) * every }));
  return { text, start, end: words[words.length - 1]!.end, words };
};
const many = (count: number, prefix = 'w') =>
  Array.from({ length: count }, (_, i) => `${prefix}${i}`).join(' ');

describe('what the subtitles show', () => {
  it('shows a sentence while it is spoken and a little longer, never over the next one', () => {
    const screens = captionScreens([
      sentence('Hello there.', 1_000),
      sentence('Next one.', 2_000),
      sentence('Much later.', 20_000),
    ]);
    expect(screenAt(screens, 999)).toBeNull();
    expect(screenAt(screens, 1_500)?.text).toBe('Hello there.');
    expect(screenAt(screens, 1_999)?.text).toBe('Hello there.');
    expect(screenAt(screens, 2_000)?.text).toBe('Next one.');
    expect(screenAt(screens, 4_000)?.text).toBe('Next one.');
    expect(screenAt(screens, 5_000)).toBeNull();
    expect(screenAt([], 5_000)).toBeNull();
  });

  it('divides a long sentence without losing a word', () => {
    const long = sentence(`${many(20, 'a')}, ${many(20, 'b')}.`, 0);
    const screens = captionScreens([long]);
    expect(screens.length).toBeGreaterThan(1);
    expect(screens.map((s) => s.text).join(' ')).toBe(long.text);
    expect(screens.every((s) => s.text.split(' ').length <= 18)).toBe(true);
    expect(screens[0]!.shares.at(-1)).toBe(1);
  });
});

describe('the translation of a part', () => {
  const screens = (parts: number) =>
    Array.from({ length: parts }, (_, part) => ({
      sentence: 0,
      part,
      shares: Array.from({ length: parts }, (_, i) => (i + 1) / parts),
      text: '',
      offset: 0,
      start: 0,
      end: 0,
    }));

  it('follows the original at pauses near the same place', () => {
    const first = '\u4e00'.repeat(22) + '\uff0c';
    const second = '\u4e8c'.repeat(22) + '\u3002';
    expect(screens(2).map((s) => translationFor(first + second, s))).toEqual([first, second]);
  });

  it('stays whole when it is short, or has no pause near the same place', () => {
    const short = '\u77ed\uff0c\u53e5\u3002';
    expect(screens(2).map((s) => translationFor(short, s))).toEqual([short, short]);
    const lopsided = `\u4e00\u4e8c\uff0c${'\u4e09'.repeat(50)}\u3002`;
    expect(screens(2).map((s) => translationFor(lopsided, s))).toEqual([lopsided, lopsided]);
  });

  it('divides where it can when only some of the pauses match, and shows every part', () => {
    // One pause, near the second of the original's two: the first part stays for two screens.
    const start = '\u4e00'.repeat(27) + '\uff0c';
    const end = '\u4e8c'.repeat(13) + '\u3002';
    expect(screens(3).map((s) => translationFor(start + end, s))).toEqual([start, start, end]);
  });

  it('leaves no scrap of a few characters on its own', () => {
    const text = `${'\u4e00'.repeat(14)}\u3002\u597d\u7684\u3002`;
    expect(screens(2).map((s) => translationFor(text, s))).toEqual([text, text]);
  });

  it('does not take the comma of a number for a pause', () => {
    const text = 'Wir haben in diesem Jahr genau 1,200 Brote am Tag gebacken und verkauft';
    expect(screens(2).map((s) => translationFor(text, s))).toEqual([text, text]);
  });
});
