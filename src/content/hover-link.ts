/**
 * Hover linking: the sentence under the pointer and the matching sentence of the
 * other language are highlighted together — in the same page (inline mode), or across the two
 * tabs of a split view (via the background).
 *
 * Highlights use the CSS Custom Highlight API (`CSS.highlights` + `::highlight()`): ranges are
 * painted without touching the DOM, so framework-owned pages are never modified. Sentences are
 * paired by length (Gale & Church, src/core/sentences.ts), so when the model merged two sentences
 * into one, hovering either highlights both and the merged one — not the whole paragraph.
 */

import { alignSentences, beadOf, sentenceSpans, spanIndexAt, type Span } from '../core/sentences';
import { HOVER_HIGHLIGHT } from '../shared/inline-style';
import type { HoverPoint } from '../shared/types';
import type { ContentRoot, Side, TextLocations } from './page-view';

const other = (side: Side): Side => (side === 'source' ? 'translation' : 'source');

export interface HoverLinkDeps {
  doc: Document;
  observeRoots?: TextLocations['observeRoots'];
  locate: TextLocations['locate'];
  textNodes: TextLocations['textNodes'];
  /** Inline mode: the other side is in this page too. */
  linkLocally: boolean;
  /** Segmenter languages for each side (the page's, the translation's). */
  languages: () => { source: string; target: string };
  /** Split view: tell the other tab what the pointer is over (null: nothing). */
  onLocalHover?(point: HoverPoint | null): void;
  revealRemote?(range: Range): void;
  hitTest?(node: Node, x: number, y: number): boolean;
}

export interface HoverLink {
  start(): void;
  stop(): void;
  /** Split view: the pointer moved in the other tab; highlight our `side` of that point. */
  showRemote(point: HoverPoint | null, side: Side): void;
}

interface Located {
  nodes: Text[];
  text: string;
  starts: number[];
}

function joinNodes(nodes: Text[]): Located {
  const starts: number[] = [];
  let text = '';
  for (const node of nodes) {
    starts.push(text.length);
    text += node.data;
  }
  return { nodes, text, starts };
}

/** (node, offset) for a position in the joined text. */
function pointAt(located: Located, offset: number): [Text, number] | null {
  const { nodes, starts } = located;
  for (let i = nodes.length - 1; i >= 0; i--) {
    if (offset >= starts[i]!) return [nodes[i]!, Math.min(offset - starts[i]!, nodes[i]!.length)];
  }
  return null;
}

/** One range from sentence `from` to sentence `to` (exclusive); null spans = the whole segment. */
function rangeFor(
  located: Located,
  spans: readonly Span[] | null,
  from = 0,
  to = spans?.length ?? 0,
): Range | null {
  if (located.nodes.length === 0) return null;
  const whole = !spans || spans.length === 0 || to <= from;
  const start = whole ? 0 : spans[from]![0];
  const end = whole ? located.text.length : spans[to - 1]![1];
  const a = pointAt(located, start);
  const b = pointAt(located, end);
  if (!a || !b) return null;
  const range = a[0].ownerDocument.createRange();
  range.setStart(a[0], a[1]);
  range.setEnd(b[0], b[1]);
  return range;
}

const lengthsOf = (spans: readonly Span[]) => spans.map(([start, end]) => end - start);

/**
 * The sentences on each side that go with sentence `index` of `side`: [from, to) on that side
 * and on the other one; null when they can't be paired (then: the whole segment).
 */
function pair(
  side: Side,
  index: number,
  lengths: { here: number[]; there: number[] },
): { here: [number, number]; there: [number, number] } | null {
  const [source, target] =
    side === 'source' ? [lengths.here, lengths.there] : [lengths.there, lengths.here];
  const bead = beadOf(
    alignSentences(source, target),
    side === 'source' ? 'source' : 'target',
    index,
  );
  if (!bead) return null;
  return side === 'source'
    ? { here: bead.source, there: bead.target }
    : { here: bead.target, there: bead.source };
}

function caretAt(
  doc: Document,
  x: number,
  y: number,
  roots?: Set<ShadowRoot>,
): { node: Node; offset: number } | null {
  const position = doc.caretPositionFromPoint?.(
    x,
    y,
    roots?.size ? { shadowRoots: [...roots] } : undefined,
  );
  if (position) return { node: position.offsetNode, offset: position.offset };
  const range = doc.caretRangeFromPoint?.(x, y);
  return range ? { node: range.startContainer, offset: range.startOffset } : null;
}

export function createHoverLink(deps: HoverLinkDeps): HoverLink {
  const { doc } = deps;
  const win = doc.defaultView;
  const shadows = new Map<Document, Set<ShadowRoot>>();
  let paintedIn: Document | undefined;
  let stopObserving: (() => void) | undefined;
  let lastLocal: { key: string; node: Node; text: string } | undefined;
  let frame: number | null = null;
  let pointer: { doc: Document; x: number; y: number } | null = null;

  const paint = (ranges: Array<Range | null>) => {
    const present = ranges.filter((r): r is Range => r !== null && !r.collapsed);
    const owner = present[0]?.startContainer.ownerDocument ?? undefined;
    if (paintedIn && paintedIn !== owner)
      paintedIn.defaultView?.CSS.highlights?.delete(HOVER_HIGHLIGHT);
    paintedIn = owner;
    const view = owner?.defaultView;
    if (view?.CSS.highlights && view.Highlight)
      view.CSS.highlights.set(HOVER_HIGHLIGHT, new view.Highlight(...present));
  };

  const clear = () => {
    if (!lastLocal && !paintedIn) return;
    paint([]);
    if (lastLocal) deps.onLocalHover?.(null);
    lastLocal = undefined;
  };

  const sentencesOf = (segmentId: string, side: Side, fallbackId?: string) => {
    const primary = deps.textNodes(segmentId, side);
    const located = joinNodes(
      !primary.length && fallbackId ? deps.textNodes(fallbackId, side) : primary,
    );
    const langs = deps.languages();
    const lang = side === 'source' ? langs.source : langs.target;
    return { located, spans: sentenceSpans(located.text, lang && lang !== 'und' ? lang : 'en') };
  };

  const update = () => {
    frame = null;
    if (!pointer) return clear();
    const caret = caretAt(pointer.doc, pointer.x, pointer.y, shadows.get(pointer.doc));
    if (!caret || caret.node.nodeType !== Node.TEXT_NODE) return clear();
    if (deps.hitTest && !deps.hitTest(caret.node, pointer.x, pointer.y)) return clear();
    const where = deps.locate(caret.node);
    if (!where) return clear();
    const here = sentencesOf(where.segmentId, where.side);
    const index = here.located.nodes.indexOf(caret.node as Text);
    if (index < 0) return clear();
    const sentence = spanIndexAt(here.spans, here.located.starts[index]! + caret.offset);
    const key = `${where.segmentId}|${where.side}|${sentence}`;
    // A virtualized page can recreate or edit this sentence while the pointer stays over it.
    if (
      lastLocal?.key === key &&
      lastLocal.node === caret.node &&
      lastLocal.text === here.located.text
    )
      return;
    lastLocal = { key, node: caret.node, text: here.located.text };

    const ranges: Array<Range | null> = [];
    if (deps.linkLocally) {
      const there = sentencesOf(where.segmentId, other(where.side));
      const paired =
        sentence === null
          ? null
          : pair(where.side, sentence, {
              here: lengthsOf(here.spans),
              there: lengthsOf(there.spans),
            });
      ranges.push(
        paired ? rangeFor(here.located, here.spans, ...paired.here) : rangeFor(here.located, null),
        paired
          ? rangeFor(there.located, there.spans, ...paired.there)
          : rangeFor(there.located, null),
      );
    } else {
      ranges.push(
        sentence === null
          ? rangeFor(here.located, null)
          : rangeFor(here.located, here.spans, sentence, sentence + 1),
      );
    }
    paint(ranges);
    deps.onLocalHover?.({
      segmentId: where.segmentId,
      ...(where.fallbackId ? { fallbackId: where.fallbackId } : {}),
      sentence,
      lengths: lengthsOf(here.spans),
    });
  };

  const onMove = (event: MouseEvent) => {
    pointer = { doc: event.currentTarget as Document, x: event.clientX, y: event.clientY };
    if (frame === null && win) frame = win.requestAnimationFrame(update);
  };
  const onLeave = (event: MouseEvent) => {
    if (event.relatedTarget === null) {
      pointer = null;
      clear();
    }
  };

  const addRoot = (root: ContentRoot) => {
    const owner = root.ownerDocument ?? root;
    let seen = shadows.get(owner);
    if (!seen) {
      shadows.set(owner, (seen = new Set()));
      owner.addEventListener('mousemove', onMove, { passive: true });
      owner.addEventListener('mouseout', onLeave, { passive: true });
    }
    if (root.nodeType === Node.DOCUMENT_FRAGMENT_NODE) seen.add(root as ShadowRoot);
  };
  const removeRoot = (root: ContentRoot) => {
    const owner = root.ownerDocument ?? root;
    if (root.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
      shadows.get(owner)?.delete(root as ShadowRoot);
      return;
    }
    owner.removeEventListener('mousemove', onMove);
    owner.removeEventListener('mouseout', onLeave);
    shadows.delete(owner);
    if (pointer?.doc === owner) pointer = null;
    if (paintedIn === owner) paint([]);
  };
  return {
    start() {
      if (deps.observeRoots) stopObserving = deps.observeRoots(addRoot, removeRoot);
      else addRoot(doc);
    },
    stop() {
      if (stopObserving) stopObserving();
      else removeRoot(doc);
      if (frame !== null) win?.cancelAnimationFrame(frame);
      frame = null;
      pointer = null;
      lastLocal = undefined;
      paint([]);
    },
    showRemote(point, side) {
      lastLocal = undefined;
      if (!point) {
        paint([]);
        return;
      }
      const there = sentencesOf(point.segmentId, side, point.fallbackId);
      // The point comes from the other side: pair its sentence with ours by length.
      const paired =
        point.sentence === null
          ? null
          : pair(other(side), point.sentence, {
              here: point.lengths,
              there: lengthsOf(there.spans),
            });
      const range = paired
        ? rangeFor(there.located, there.spans, ...paired.there)
        : rangeFor(there.located, null);
      paint([range]);
      if (range && !range.collapsed) deps.revealRemote?.(range);
    },
  };
}
