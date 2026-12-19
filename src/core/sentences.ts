/**
 * Sentence spans for hover linking: hovering a sentence highlights the matching
 * sentence of the other language. Uses the built-in `Intl.Segmenter`; pure logic (no DOM).
 *
 * Alignment: the translation prompt asks for one-to-one, same-order sentences, and
 * `alignSentences` (Gale & Church, by length) still pairs them correctly when the model merged
 * or split a sentence: the reader sees the matching group, not the whole paragraph.
 */

import { canonicalLanguage } from './languages';

export type Span = readonly [start: number, end: number];

const HAS_WORD = /[\p{L}\p{N}]/u;
const segmenters = new Map<string, Intl.Segmenter>();

function segmenterFor(lang: string): Intl.Segmenter {
  const tag = canonicalLanguage(lang) || 'und';
  let segmenter = segmenters.get(tag);
  if (!segmenter) {
    segmenter = new Intl.Segmenter(tag, { granularity: 'sentence' });
    segmenters.set(tag, segmenter);
  }
  return segmenter;
}

/** Abbreviations that end with a period but not a sentence ("Mt. Moon", "e.g. this"). */
const ABBREVIATION =
  /(?:^|[\s(])(?:mt|mr|mrs|ms|dr|st|jr|sr|vs|etc|fig|figs|no|vol|inc|ltd|co|corp|approx|e\.g|i\.e|u\.s|[a-z])\.$/i;
/** Keep closing quotation marks and brackets with the sentence they finish. */
const LEADING_CLOSERS = /^[”’"'\u300d\u300f\uff09)\]\u3011\u300b\u3009]+/;

/** Length of the closing quotes / brackets at the start of `piece` that belong to `before`. */
function closersAt(piece: string, before: string): number {
  // A straight quote looks the same on both sides: it closes only what `before` left open.
  const quote = /^["']/.exec(piece)?.[0];
  if (quote && before.split(quote).length % 2 === 1) return 0;
  return LEADING_CLOSERS.exec(piece)?.[0].length ?? 0;
}

/**
 * Sentence spans of `text`, trimmed of surrounding whitespace. Fixes two Intl.Segmenter habits:
 * a period after an abbreviation does not end a sentence, and a closing quote / bracket right
 * after Chinese sentence punctuation stays with that sentence. Pieces without any letter or digit join the one before.
 */
export function sentenceSpans(text: string, lang: string): Span[] {
  const spans: Array<[number, number]> = [];
  for (const { segment, index } of segmenterFor(lang).segment(text)) {
    let start = index + (segment.length - segment.trimStart().length);
    const end = index + segment.trimEnd().length;
    if (end <= start) continue;
    const previous = spans[spans.length - 1];
    // Closing quotes / brackets at the start belong to the previous sentence.
    const closers = previous ? closersAt(text.slice(start, end), text.slice(...previous)) : 0;
    if (closers > 0 && previous) {
      previous[1] = start + closers;
      start += closers;
      while (start < end && /\s/.test(text[start]!)) start++;
      if (start >= end) continue;
    }
    const piece = text.slice(start, end);
    const joins =
      previous &&
      (!HAS_WORD.test(piece) || // stray punctuation
        ABBREVIATION.test(text.slice(previous[0], previous[1])) || // "Mt." | "e.g."
        /^[a-z]/.test(piece)); // a sentence never starts in lower case
    if (joins) previous[1] = end;
    else spans.push([start, end]);
  }
  return spans;
}

/** One alignment unit: source sentences [s0, s1) ↔ translated sentences [t0, t1). */
export interface Bead {
  source: [number, number];
  target: [number, number];
}

/** Above this many sentence pairs (500 × 500) aligning would stall the page: no highlight. */
const MAX_PAIRS = 250_000;

/** Bead shapes and their prior cost (1-1 is by far the most common). */
const SHAPES: Array<[number, number, number]> = [
  [1, 1, 0],
  [1, 2, 2],
  [2, 1, 2],
  [2, 2, 3.5],
  [1, 3, 4],
  [3, 1, 4],
  [1, 0, 6],
  [0, 1, 6],
];

/**
 * Sentence alignment by length (Gale & Church, 1993): the translation of a sentence has a
 * length roughly proportional to it, so a dynamic programme over 1-1, 1-2, 2-1, … beads finds
 * which translated sentences render which source sentences — robust to the model merging or
 * splitting a sentence. Lengths in characters; the ratio is taken from the paragraph itself.
 */
export function alignSentences(source: readonly number[], target: readonly number[]): Bead[] {
  const n = source.length;
  const m = target.length;
  if (n === 0 || m === 0 || n * m > MAX_PAIRS) return [];
  const ratio =
    target.reduce((a, b) => a + b, 0) /
    Math.max(
      1,
      source.reduce((a, b) => a + b, 0),
    );
  const sum = (lengths: readonly number[], from: number, to: number) => {
    let total = 0;
    for (let k = from; k < to; k++) total += lengths[k]!;
    return total;
  };
  const cost: number[][] = Array.from({ length: n + 1 }, () => Array<number>(m + 1).fill(Infinity));
  const step: Array<Array<[number, number] | null>> = Array.from({ length: n + 1 }, () =>
    Array<[number, number] | null>(m + 1).fill(null),
  );
  cost[0]![0] = 0;
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= m; j++) {
      if (i === 0 && j === 0) continue;
      for (const [di, dj, prior] of SHAPES) {
        if (i < di || j < dj) continue;
        const before = cost[i - di]![j - dj]!;
        if (before === Infinity) continue;
        const expected = ratio * sum(source, i - di, i);
        const actual = sum(target, j - dj, j);
        const mismatch = Math.abs(actual - expected) / Math.sqrt(Math.max(1, expected));
        const total = before + prior + mismatch;
        if (total < cost[i]![j]!) {
          cost[i]![j] = total;
          step[i]![j] = [di, dj];
        }
      }
    }
  }
  const beads: Bead[] = [];
  for (let i = n, j = m; i > 0 || j > 0;) {
    const [di, dj] = step[i]![j]!;
    beads.push({ source: [i - di, i], target: [j - dj, j] });
    i -= di;
    j -= dj;
  }
  return beads.reverse();
}

/** The bead holding sentence `index` of one side, or null. */
export function beadOf(
  beads: readonly Bead[],
  side: 'source' | 'target',
  index: number,
): Bead | null {
  return beads.find((b) => index >= b[side][0] && index < b[side][1]) ?? null;
}

/** Index of the span containing `offset` (a gap between sentences counts as the next one). */
export function spanIndexAt(spans: readonly Span[], offset: number): number | null {
  for (let i = 0; i < spans.length; i++) {
    if (offset < spans[i]![1]) return offset >= spans[i]![0] || i > 0 ? i : 0;
  }
  return spans.length > 0 ? spans.length - 1 : null;
}
