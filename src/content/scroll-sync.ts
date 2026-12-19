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
 *
 * Apps such as online documents fill the window and scroll an area inside the page. That area is
 * followed in the same way, as long as it takes up much of the window: menus and code blocks
 * scroll on their own.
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

/** An area inside the page is what the reader reads when it covers this much of the window. */
const MAIN_SHARE = 0.4;

/** What scrolls, in window coordinates. `element` null: the page itself. */
interface Area {
  element: Element | null;
  top: number;
  bottom: number;
  position: number;
  max: number;
}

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

  const page = (): Area => ({
    element: null,
    top: 0,
    bottom: win.innerHeight,
    position: win.scrollY,
    max: scrollable(),
  });
  /** The element as a main area, or null when it is an aside or has nothing to scroll. */
  const mainArea = (element: Element): Area | null => {
    const rect = element.getBoundingClientRect();
    const top = Math.max(0, rect.top);
    const bottom = Math.min(win.innerHeight, rect.bottom);
    const width = Math.min(win.innerWidth, rect.right) - Math.max(0, rect.left);
    const max = element.scrollHeight - element.clientHeight;
    const large =
      width > 0 &&
      bottom > top &&
      width * (bottom - top) >= win.innerWidth * win.innerHeight * MAIN_SHARE;
    return large && max > EDGE_PX
      ? { element, top, bottom, position: element.scrollTop, max }
      : null;
  };
  const parentOf = (element: Element): Element | null =>
    element.parentElement ?? (element.getRootNode() as Partial<ShadowRoot>).host ?? null;
  /** The main area around a segment. */
  const areaAround = (box: Element): Area | null => {
    for (let node = parentOf(box); node; node = parentOf(node)) {
      if (!/auto|scroll|overlay/.test(win.getComputedStyle(node).overflowY)) continue;
      const area = mainArea(node);
      if (area) return area;
    }
    return null;
  };
  /** The area last followed: the only clue at its edges, where no segment is named. */
  let lastArea: Element | null = null;

  /**
   * Whether the area carries the element along: it is inside, and neither it nor anything in
   * between stays put (fixed / sticky). An app's own frame may well be fixed. Cached.
   */
  const carried = new WeakMap<Element, WeakMap<Element, boolean>>();
  const isCarried = (box: Element, area: Element | null): boolean => {
    const key = area ?? win.document.documentElement;
    let known = carried.get(key);
    if (!known) carried.set(key, (known = new WeakMap()));
    let result = known.get(box);
    if (result !== undefined) return result;
    result = area === null;
    for (let node: Element | null = box; node; node = parentOf(node)) {
      if (node === area) {
        result = true;
        break;
      }
      const position = win.getComputedStyle(node).position;
      if (position === 'fixed' || position === 'sticky') {
        result = false;
        break;
      }
    }
    known.set(box, result);
    return result;
  };
  /** Laid out and moving with the area (not hidden, not pinned). */
  const usable = (box: Element, rect: DOMRect, area: Area) =>
    rect.width > 0 && rect.height > 0 && isCarried(box, area.element);

  /** Segments on screen, top to bottom (then left to right), as the reader sees them. */
  const onScreen = (area: Area): Seen[] => {
    const seen: Seen[] = [];
    for (const { id, fallbackId, box } of deps.boxes()) {
      const rect = box.getBoundingClientRect();
      if (rect.bottom <= area.top || rect.top >= area.bottom) continue;
      if (usable(box, rect, area)) seen.push({ id, fallbackId, rect });
    }
    return seen.sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left);
  };

  /** The main area to follow when the other side named no segment that is laid out here. */
  const currentArea = (): Area | null => {
    const known = lastArea?.isConnected ? mainArea(lastArea) : null;
    if (known) return known;
    for (const { box } of deps.boxes()) {
      const rect = box.getBoundingClientRect();
      if (!rect.width || rect.bottom <= 0 || rect.top >= win.innerHeight) continue;
      const area = areaAround(box);
      if (area) return area;
    }
    return null;
  };

  /** What the reader last scrolled. */
  let scrolled: Element | null = null;
  const report = () => {
    frame = null;
    const area = scrolled ? mainArea(scrolled) : page();
    if (!area) return;
    lastArea = area.element;
    const { position, max } = area;
    // At the edges the position says it all (and segment anchors are least reliable there).
    const ratio = position <= EDGE_PX ? 0 : position >= max - EDGE_PX ? 1 : clamp01(position / max);
    const inner = area.element ? { inner: true } : {};
    let anchor: ScrollAnchor = { ids: [], offset: 0, ratio, ...inner };
    const seen = ratio > 0 && ratio < 1 ? onScreen(area) : [];
    const first = seen[0];
    if (first) {
      const visible = seen.slice(0, LIMITS.anchorIds);
      anchor = {
        ids: visible.map((s) => s.id),
        ...(visible.some((s) => s.fallbackId)
          ? { fallbackIds: visible.map((s) => s.fallbackId ?? null) }
          : {}),
        offset: clamp01(
          first.rect.height > 0 ? (area.top - first.rect.top) / first.rect.height : 0,
        ),
        ratio,
        ...inner,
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
  const onScroll = (event: Event) => {
    if (now() > intentUntil) return; // not the reader's scroll (applied from the other side, layout)
    const target = event.target === win.document ? null : (event.target as Element);
    if (target && !mainArea(target)) return;
    scrolled = target;
    if (frame === null) frame = win.requestAnimationFrame(report);
  };

  const intentEvents = ['wheel', 'touchmove', 'keydown', 'pointerdown'] as const;

  return {
    start() {
      // Capturing: apps keep these events to themselves, and an element's scroll does not bubble.
      const options = { passive: true, capture: true };
      for (const type of intentEvents) win.addEventListener(type, onIntent, options);
      win.addEventListener('scroll', onScroll, options);
    },
    stop() {
      for (const type of intentEvents) win.removeEventListener(type, onIntent, true);
      win.removeEventListener('scroll', onScroll, true);
      if (frame !== null) win.cancelAnimationFrame(frame);
      frame = null;
    },
    apply(anchor) {
      intentUntil = 0; // the other side is leading now
      if (frame !== null) win.cancelAnimationFrame(frame); // its position would go straight back
      frame = null;
      let area = anchor.inner ? null : page();
      let top: number | undefined;
      if (anchor.ratio > 0 && anchor.ratio < 1) {
        const byId = new Map<string, Element>();
        for (const { id, fallbackId, box } of deps.boxes()) {
          byId.set(id, box);
          if (fallbackId) byId.set(fallbackId, box);
        }
        // The first of the other side's segments that is laid out and scrolls here too.
        for (let i = 0; i < anchor.ids.length && top === undefined; i++) {
          const fallback = anchor.fallbackIds?.[i];
          const box = byId.get(anchor.ids[i]!) ?? (fallback ? byId.get(fallback) : undefined);
          const around = box && (anchor.inner ? areaAround(box) : area);
          if (!box || !around) continue;
          const rect = box.getBoundingClientRect();
          if (!usable(box, rect, around)) continue;
          area = around;
          // The offset belongs to the first id only; a fallback id is aligned at its top.
          top = area.position + rect.top - area.top + (i === 0 ? anchor.offset * rect.height : 0);
        }
      }
      area ??= currentArea();
      if (!area) return;
      lastArea = area.element;
      last = '';
      top ??= anchor.ratio * area.max;
      (area.element ?? win).scrollTo({
        top: Math.max(0, Math.round(top)),
        behavior: 'instant',
      });
    },
  };
}
