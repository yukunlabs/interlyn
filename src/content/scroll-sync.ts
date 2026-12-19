/**
 * Scroll sync between the two tabs of a split view. Translated paragraphs wrap differently and
 * images may load at different times, so positions are exchanged in segment terms:
 * "the viewport top is 30% into segment X". Only the side the reader is actually scrolling
 * (wheel / touch / keys / pointer within the last moment) reports; a position applied from the
 * other side never echoes back.
 *
 * The anchor is the segment the reader *sees* at the top, found by position, not by document
 * order: sites place blocks away from their source order (a share list early in the HTML shown
 * after the article), hide some (menus), and pin others (sticky headers, which don't move with
 * the page and would anchor nothing). At the very top or bottom both sides simply go there too.
 */

import { LIMITS } from '../shared/messages/limits';
import type { ScrollAnchor } from '../shared/types';
import type { ParagraphBox } from './page-view';

/** A scroll counts as the reader's for this long after their last wheel / touch / key / press. */
const INTENT_MS = 700;

export interface ScrollSyncDeps {
  win: Window;
  /** Segments with their layout boxes (any order: the anchor is chosen by position). */
  boxes(): ParagraphBox[];
  send(anchor: ScrollAnchor): void;
  now?: () => number;
}

export interface ScrollSync {
  start(): void;
  stop(): void;
  apply(anchor: ScrollAnchor): void;
}

const clamp01 = (value: number) => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);

/** Within this many pixels of the top / bottom the page counts as being there. */
const EDGE_PX = 2;

interface Seen {
  id: string;
  fallbackId?: string;
  rect: DOMRect;
}

export function createScrollSync(deps: ScrollSyncDeps): ScrollSync {
  const { win } = deps;
  const now = deps.now ?? (() => performance.now());
  let intentUntil = 0;
  let frame: number | null = null;
  let last = '';

  const scrollable = () =>
    Math.max(1, (win.document.scrollingElement?.scrollHeight ?? 0) - win.innerHeight);

  /** Fixed / sticky (itself or an ancestor): stays put while the page scrolls. Cached. */
  const pinned = new WeakMap<Element, boolean>();
  const isPinned = (element: Element): boolean => {
    const known = pinned.get(element);
    if (known !== undefined) return known;
    let result = false;
    for (let node: Element | null = element; node; node = node.parentElement) {
      const position = win.getComputedStyle(node).position;
      if (position === 'fixed' || position === 'sticky') {
        result = true;
        break;
      }
    }
    pinned.set(element, result);
    return result;
  };
  /** Laid out and moving with the page (not hidden, not pinned). */
  const usable = (box: Element, rect: DOMRect) =>
    rect.width > 0 && rect.height > 0 && !isPinned(box);

  /** Segments on screen, top to bottom (then left to right), as the reader sees them. */
  const onScreen = (): Seen[] => {
    const seen: Seen[] = [];
    for (const { id, fallbackId, box } of deps.boxes()) {
      const rect = box.getBoundingClientRect();
      if (rect.bottom <= 0 || rect.top >= win.innerHeight) continue;
      if (usable(box, rect)) seen.push({ id, fallbackId, rect });
    }
    return seen.sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left);
  };

  const report = () => {
    frame = null;
    const max = scrollable();
    // At the edges the position says it all (and segment anchors are least reliable there).
    const ratio =
      win.scrollY <= EDGE_PX ? 0 : win.scrollY >= max - EDGE_PX ? 1 : clamp01(win.scrollY / max);
    let anchor: ScrollAnchor = { ids: [], offset: 0, ratio };
    const seen = ratio > 0 && ratio < 1 ? onScreen() : [];
    const first = seen[0];
    if (first) {
      const visible = seen.slice(0, LIMITS.anchorIds);
      anchor = {
        ids: visible.map((s) => s.id),
        ...(visible.some((s) => s.fallbackId)
          ? { fallbackIds: visible.map((s) => s.fallbackId ?? null) }
          : {}),
        offset: clamp01(first.rect.height > 0 ? -first.rect.top / first.rect.height : 0),
        ratio,
      };
    }
    const key = `${anchor.ids[0] ?? ''}|${anchor.offset.toFixed(3)}|${ratio.toFixed(3)}`;
    if (key === last) return;
    last = key;
    deps.send(anchor);
  };

  const onIntent = () => {
    intentUntil = now() + INTENT_MS;
  };
  const onScroll = () => {
    if (now() > intentUntil) return; // not the reader's scroll (applied from the other side, layout)
    if (frame === null) frame = win.requestAnimationFrame(report);
  };

  const intentEvents = ['wheel', 'touchmove', 'keydown', 'pointerdown'] as const;

  return {
    start() {
      for (const type of intentEvents) win.addEventListener(type, onIntent, { passive: true });
      win.addEventListener('scroll', onScroll, { passive: true });
    },
    stop() {
      for (const type of intentEvents) win.removeEventListener(type, onIntent);
      win.removeEventListener('scroll', onScroll);
      if (frame !== null) win.cancelAnimationFrame(frame);
      frame = null;
    },
    apply(anchor) {
      intentUntil = 0; // the other side is leading now
      if (frame !== null) win.cancelAnimationFrame(frame); // its position would go straight back
      frame = null;
      let top: number;
      if (anchor.ratio <= 0) top = 0;
      else if (anchor.ratio >= 1) top = scrollable();
      else {
        const byId = new Map<string, Element>();
        for (const { id, fallbackId, box } of deps.boxes()) {
          byId.set(id, box);
          if (fallbackId) byId.set(fallbackId, box);
        }
        // The first of the other side's segments that is laid out and scrolls here too.
        let index = -1;
        let rect: DOMRect | null = null;
        for (let i = 0; i < anchor.ids.length && !rect; i++) {
          const fallback = anchor.fallbackIds?.[i];
          const box = byId.get(anchor.ids[i]!) ?? (fallback ? byId.get(fallback) : undefined);
          const candidate = box?.getBoundingClientRect();
          if (box && candidate && usable(box, candidate)) {
            index = i;
            rect = candidate;
          }
        }
        top = rect
          ? // The offset belongs to the first id only; a fallback id is aligned at its top.
            win.scrollY + rect.top + (index === 0 ? anchor.offset * rect.height : 0)
          : anchor.ratio * scrollable();
      }
      last = '';
      win.scrollTo({ top: Math.max(0, Math.round(top)), behavior: 'instant' });
    },
  };
}
