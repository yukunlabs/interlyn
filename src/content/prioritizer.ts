/**
 * Viewport-first scheduling: a segment is requested only once its
 * box comes within one screen of the viewport. Each id is reported at most once.
 */

/** One viewport of margin above and below, of the page and of every scrolling area in it. */
const VIEWPORT_MARGIN = '100% 0px 100% 0px';

export interface Prioritizer {
  observe(id: string, box: Element): void;
  unobserve(id: string): void;
  disconnect(): void;
}

export function createPrioritizer(options: {
  onVisible: (ids: string[]) => void;
  IntersectionObserverImpl?: typeof IntersectionObserver;
  rootMargin?: string;
}): Prioritizer {
  const Impl = options.IntersectionObserverImpl ?? IntersectionObserver;
  const margin = options.rootMargin ?? VIEWPORT_MARGIN;
  const idsByBox = new Map<Element, Set<string>>();
  const boxById = new Map<string, Element>();

  const observer = new Impl(
    (entries) => {
      const visible: string[] = [];
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const ids = idsByBox.get(entry.target);
        if (!ids) continue;
        visible.push(...ids);
        // Report once: the session renders from its results table after that.
        for (const id of ids) boxById.delete(id);
        idsByBox.delete(entry.target);
        observer.unobserve(entry.target);
      }
      if (visible.length > 0) options.onVisible(visible);
    },
    // `scrollMargin` (Chrome 120) reaches ahead in the page and in every scrolling element in it;
    // `rootMargin` only in the page. Together they would multiply, and translate screens too many.
    'scrollMargin' in Impl.prototype ? { scrollMargin: margin } : { rootMargin: margin },
  );

  const unobserve = (id: string) => {
    const box = boxById.get(id);
    if (!box) return;
    boxById.delete(id);
    const ids = idsByBox.get(box);
    ids?.delete(id);
    if (ids && ids.size === 0) {
      idsByBox.delete(box);
      observer.unobserve(box);
    }
  };

  return {
    observe(id, box) {
      unobserve(id);
      boxById.set(id, box);
      const ids = idsByBox.get(box);
      if (ids) {
        ids.add(id);
      } else {
        idsByBox.set(box, new Set([id]));
        observer.observe(box);
      }
    },
    unobserve,
    disconnect() {
      observer.disconnect();
      idsByBox.clear();
      boxById.clear();
    },
  };
}
