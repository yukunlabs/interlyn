/**
 * Watches the page for new or changed content: infinite scroll, expanded
 * comments, SPA re-renders that wipe our translations. Mutations are batched (~300 ms) and our
 * own insertions are filtered out. (In the split view, our own `Text.data` writes do come back as
 * characterData records; the session's revalidation recognises them and leaves them be.)
 */

import { TRANSLATION_TAG } from '../shared/inline-style';

const DEBOUNCE_MS = 300;

export interface DomChanges {
  /** Nodes the page added (ours excluded). */
  added: Node[];
  /** Nodes whose content the page changed (childList/characterData targets). */
  touched: Node[];
  /** The page removed at least one of our translation nodes. */
  ownRemoved: boolean;
}

const isOwn = (node: Node) =>
  node.nodeType === Node.ELEMENT_NODE && (node as Element).localName === TRANSLATION_TAG;

function insideOwn(node: Node): boolean {
  for (let current: Node | null = node; current; current = current.parentNode) {
    if (isOwn(current)) return true;
  }
  return false;
}

export interface DomWatcher {
  start(): void;
  /** Deliver pending page edits before committing an asynchronous translation result. */
  flush(): void;
  stop(): void;
}

export function createDomWatcher(options: {
  root: Node;
  onChange: (changes: DomChanges) => void;
  debounceMs?: number;
  MutationObserverImpl?: typeof MutationObserver;
}): DomWatcher {
  const Impl = options.MutationObserverImpl ?? MutationObserver;
  let added = new Set<Node>();
  let touched = new Set<Node>();
  let ownRemoved = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const flush = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    collect(observer.takeRecords());
    if (!added.size && !touched.size && !ownRemoved) return;
    const changes: DomChanges = { added: [...added], touched: [...touched], ownRemoved };
    added = new Set();
    touched = new Set();
    ownRemoved = false;
    options.onChange(changes);
  };

  const collect = (records: MutationRecord[]) => {
    let relevant = false;
    for (const record of records) {
      if (insideOwn(record.target)) continue; // edits inside our own output
      if (record.type === 'characterData') {
        touched.add(record.target);
        relevant = true;
        continue;
      }
      const pageAdded = [...record.addedNodes].filter((n) => !isOwn(n));
      const pageRemoved = [...record.removedNodes].filter((n) => !isOwn(n));
      if ([...record.removedNodes].some(isOwn)) {
        ownRemoved = true;
        relevant = true;
      }
      if (pageAdded.length === 0 && pageRemoved.length === 0) continue;
      for (const node of pageAdded) added.add(node);
      touched.add(record.target);
      relevant = true;
    }
    return relevant;
  };
  const observer = new Impl((records) => {
    if (collect(records) && timer === undefined) {
      timer = setTimeout(flush, options.debounceMs ?? DEBOUNCE_MS);
    }
  });

  return {
    start() {
      observer.observe(options.root, { childList: true, subtree: true, characterData: true });
    },
    flush,
    stop() {
      observer.disconnect();
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      added = new Set();
      touched = new Set();
      ownRemoved = false;
    },
  };
}
