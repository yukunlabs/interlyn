/** What the subtitles show at a time: a sentence, or a part of a long one with its translation. */

import { splitWords, type CaptionSentence } from './captions';
import type { Span } from './sentences';

/** About two lines of subtitles. */
const MAX_SCREEN_WORDS = 18;
/** A translation this short is read at a glance: it stays while the original moves on. */
const SHORT_TRANSLATION = 16;
/** Fewer characters than this would only flash by. */
const MIN_PART = 5;
/** How far, in shares of the sentence, a pause in the translation may be from the original's. */
const TOLERANCE = 0.22;
/** A subtitle stays this long after its last word, unless the next one begins. */
const LINGER_MS = 1_500;

export interface CaptionScreen {
  /** Index of the sentence, and which part of it this is. */
  sentence: number;
  part: number;
  /** Where each part of the sentence ends, as shares of its text (the last is 1). */
  shares: number[];
  text: string;
  /** Where this text starts in that of the sentence. */
  offset: number;
  start: number;
  end: number;
}

export function captionScreens(sentences: readonly CaptionSentence[]): CaptionScreen[] {
  const screens = sentences.flatMap((sentence, index) => {
    const parts = splitWords(sentence.words, MAX_SCREEN_WORDS);
    // The parts of the sentence's own text, which knows where words are joined without a space.
    let from = 0;
    const texts = parts.map((words) => {
      let to = from;
      for (const word of words) to = sentence.text.indexOf(word.text, to) + word.text.length;
      const part = sentence.text.slice(from, to);
      const offset = from + part.length - part.trimStart().length;
      from = to;
      return { text: part.trim(), offset, share: to / sentence.text.length };
    });
    const shares = texts.map(({ share }) => share);
    return parts.map((words, part) => ({
      sentence: index,
      part,
      shares,
      text: texts[part]!.text,
      offset: texts[part]!.offset,
      start: words[0]!.start,
      end: words[words.length - 1]!.end,
    }));
  });
  return screens.map((screen, i) => ({
    ...screen,
    end: Math.min(screen.end + LINGER_MS, screens[i + 1]?.start ?? Infinity),
  }));
}

/** The screen at a time (binary search: this runs many times a second), or null in a silence. */
export function screenAt(screens: readonly CaptionScreen[], time: number): CaptionScreen | null {
  let low = 0;
  let high = screens.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (screens[middle]!.start <= time) low = middle + 1;
    else high = middle;
  }
  const screen = screens[low - 1];
  return screen && time < screen.end ? screen : null;
}

const PAUSE =
  /[\uff0c\u3002\uff01\uff1f\uff1b\uff1a\u2026]["'\u201d\u2019\uff09\u300d\u300f]*|[,.!?;:]["'\u201d\u2019)]*(?=\s)/g;

/**
 * Where to divide a translation: for each place where the original goes on to the next part, the
 * pause that is there too, or null. As many places as possible, then as close as possible.
 */
function cutsFor(translation: string, shares: readonly number[]): Array<number | null> {
  const { length } = translation;
  const pauses = [...translation.matchAll(PAUSE)].map((m) => m.index + m[0].length);
  type Choice = { cuts: Array<number | null>; count: number; distance: number };
  const choose = (part: number, from: number): Choice => {
    if (part >= shares.length - 1) return { cuts: [], count: 0, distance: 0 };
    const rest = choose(part + 1, from);
    let best: Choice = { ...rest, cuts: [null, ...rest.cuts] };
    for (const at of pauses) {
      const distance = Math.abs(at / length - shares[part]!);
      if (at < from + MIN_PART || at > length - MIN_PART || distance > TOLERANCE) continue;
      const after = choose(part + 1, at);
      const option = {
        cuts: [at, ...after.cuts],
        count: after.count + 1,
        distance: after.distance + distance,
      };
      if (
        option.count > best.count ||
        (option.count === best.count && option.distance < best.distance)
      )
        best = option;
    }
    return best;
  };
  return choose(0, 0).cuts;
}

/**
 * The part of a translation to show with a part of its sentence, so that it does not give away
 * what is said later. Languages order things differently: where the translation has no pause
 * near the original's, its part stays on for the next part of the original too.
 */
export function translationSpan(translation: string, screen: CaptionScreen): Span {
  const { shares, part } = screen;
  if (shares.length === 1 || translation.length <= SHORT_TRANSLATION)
    return [0, translation.length];
  const cuts = cutsFor(translation, shares);
  const from = cuts.slice(0, part).findLast((at) => at !== null) ?? 0;
  const to = cuts.slice(part).find((at) => at !== null) ?? translation.length;
  const text = translation.slice(from, to);
  const start = from + text.length - text.trimStart().length;
  return [start, start + text.trim().length];
}

export const translationFor = (translation: string, screen: CaptionScreen): string =>
  translation.slice(...translationSpan(translation, screen));
