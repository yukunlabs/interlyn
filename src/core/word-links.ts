/** Which words of a sentence became which words of its translation. */

import type { Span } from './sentences';

export type WordPair = readonly [source: string, target: string];
export interface WordLink {
  source: Span;
  target: Span;
}

const WORDY = /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}]/u;
/** "art" is not a word of "start". Scripts without spaces have no such edges. */
const cutsWord = (text: string, at: number) =>
  WORDY.test(text[at - 1] ?? '') && WORDY.test(text[at] ?? '');

/**
 * Where a part is: the first place after `from` that is not taken, else any such place, else
 * one that is taken as a whole (several words can become one).
 */
function find(text: string, part: string, from: number, taken: readonly Span[]): Span | null {
  const places: Span[] = [];
  for (let at = text.indexOf(part); at >= 0; at = text.indexOf(part, at + 1)) {
    const end = at + part.length;
    if (!cutsWord(text, at) && !cutsWord(text, end)) places.push([at, end]);
  }
  const free = places.filter(([a, b]) => taken.every(([c, d]) => b <= c || a >= d));
  return (
    free.find(([start]) => start >= from) ??
    free[0] ??
    places.find(([a, b]) => taken.some(([c, d]) => a === c && b === d)) ??
    null
  );
}

/** Finds the pairs a model named in both texts; what is not there is left out. */
export function resolveLinks(
  source: string,
  translation: string,
  pairs: readonly WordPair[],
): WordLink[] {
  const links: WordLink[] = [];
  let from = 0;
  for (const [a, b] of pairs) {
    const [here, there] = [a.trim(), b.trim()];
    if (!here || !there) continue;
    const at = find(
      source,
      here,
      from,
      links.map((link) => link.source),
    );
    const to = find(
      translation,
      there,
      0,
      links.map((link) => link.target),
    );
    if (!at || !to) continue;
    links.push({ source: at, target: to });
    from = at[1];
  }
  return links;
}

const overlaps = ([a, b]: Span, [c, d]: Span) => a < d && b > c;

/** The links with both ends on screen, counted from where each shown text starts. */
export function linksWithin(links: readonly WordLink[], source: Span, target: Span): WordLink[] {
  const clip = ([a, b]: Span, [from, to]: Span): Span => [
    Math.max(a, from) - from,
    Math.min(b, to) - from,
  ];
  return links
    .filter((link) => overlaps(link.source, source) && overlaps(link.target, target))
    .map((link) => ({ source: clip(link.source, source), target: clip(link.target, target) }));
}

/** Everything that goes with a place in either text, on both sides; null without a link. */
export function linkedTo(
  links: readonly WordLink[],
  side: 'source' | 'target',
  place: Span,
): { source: Span[]; target: Span[] } | null {
  const other = side === 'source' ? 'target' : 'source';
  const direct = links.filter((link) => overlaps(link[side], place));
  if (direct.length === 0) return null;
  // Words that became one expression together are shown together.
  const all = links.filter((link) => direct.some((one) => overlaps(one[other], link[other])));
  return { source: all.map((link) => link.source), target: all.map((link) => link.target) };
}
