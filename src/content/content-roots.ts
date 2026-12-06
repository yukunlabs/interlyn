import { isSkipped } from './classifier';
import { createDomWatcher, type DomChanges, type DomWatcher } from './observer';
import type { ContentRoot } from './page-view';

export function containsInRoot(root: ContentRoot, node: Node): boolean {
  return (
    node.isConnected &&
    (root.nodeType === Node.ELEMENT_NODE ? root.contains(node) : node.getRootNode() === root)
  );
}

/** One top-level translation job can own many independently changing DOM trees. */
export function watchContentRoots(options: {
  root: Document | Element;
  mount(root: ContentRoot): void;
  unmount(root: ContentRoot): void;
  change(root: ContentRoot, changes: DomChanges): void;
  MutationObserverImpl?: typeof MutationObserver;
  debounceMs?: number;
}): Pick<DomWatcher, 'flush' | 'stop'> {
  type Owner = { parent: ContentRoot; host: Element };
  const roots = new Map<
    ContentRoot,
    { watcher: DomWatcher; owner?: Owner; activity: EventListener }
  >();
  const frames = new Map<HTMLIFrameElement, { parent: ContentRoot; load: () => void }>();

  function frameDocument(frame: HTMLIFrameElement) {
    try {
      return frame.contentDocument;
    } catch {
      return null; // inaccessible or navigating
    }
  }

  function release(root: ContentRoot) {
    const { watcher, activity } = roots.get(root)!;
    watcher.stop();
    root.removeEventListener('pointerover', activity, true);
    root.removeEventListener('focusin', activity, true);
    roots.delete(root);
    options.unmount(root);
  }

  function prune() {
    // A navigated-away document's nodes can still report isConnected. Check its actual frame,
    // and the chain of parent roots too. Parents are registered before their descendants.
    for (const [root, { owner }] of roots) {
      if (!owner) continue;
      if (
        !roots.has(owner.parent) ||
        !containsInRoot(owner.parent, owner.host) ||
        (root.nodeType === Node.DOCUMENT_NODE &&
          frameDocument(owner.host as HTMLIFrameElement) !== root)
      )
        release(root);
    }
    for (const [frame, { parent, load }] of frames) {
      if (roots.has(parent) && containsInRoot(parent, frame)) continue;
      frame.removeEventListener('load', load);
      frames.delete(frame);
    }
  }

  function visitHost(parent: ContentRoot, element: Element) {
    const shadow = element.shadowRoot;
    const frame = element.localName === 'iframe' ? (element as HTMLIFrameElement) : null;
    if ((!shadow || roots.has(shadow)) && (!frame || frames.has(frame))) return;
    for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
      if (isSkipped(ancestor, ancestor === frame)) return;
      if (ancestor === parent) break;
    }
    if (shadow) attach(shadow, { parent, host: element });
    if (!frame) return;
    const load = () => {
      prune();
      if (!frames.has(frame)) return;
      const child = frameDocument(frame);
      if (child && !roots.has(child)) attach(child, { parent, host: frame });
    };
    frames.set(frame, { parent, load });
    frame.addEventListener('load', load);
    load();
  }

  function scan(parent: ContentRoot, subtree: ContentRoot) {
    if (subtree.nodeType === Node.ELEMENT_NODE) visitHost(parent, subtree as Element);
    for (const element of subtree.querySelectorAll('*')) visitHost(parent, element);
  }

  function attach(root: ContentRoot, owner?: Owner) {
    const watcher = createDomWatcher({
      root,
      debounceMs: options.debounceMs,
      MutationObserverImpl: options.MutationObserverImpl,
      onChange(changes) {
        prune();
        if (!roots.has(root)) return;
        for (const node of changes.added) {
          if (node.nodeType === Node.ELEMENT_NODE && containsInRoot(root, node))
            scan(root, node as Element);
        }
        for (const node of changes.touched) {
          if (node.nodeType === Node.ELEMENT_NODE && containsInRoot(root, node))
            visitHost(root, node as Element);
        }
        options.change(root, changes);
      },
    });
    // attachShadow itself emits no mutation. A host that upgrades without changing the page's
    // DOM is discovered when the reader enters it, including keyboard navigation.
    const activity = (event: Event) => {
      for (const item of event.composedPath()) {
        const element = item as Element;
        if (element.nodeType === Node.ELEMENT_NODE && containsInRoot(root, element))
          visitHost(root, element);
      }
    };
    roots.set(root, { watcher, owner, activity });
    root.addEventListener('pointerover', activity, { capture: true, passive: true });
    root.addEventListener('focusin', activity, true);
    watcher.start();
    options.mount(root);
    scan(root, root);
  }

  attach(options.root);
  return {
    flush() {
      for (const { watcher } of roots.values()) watcher.flush();
    },
    stop() {
      for (const [frame, { load }] of frames) frame.removeEventListener('load', load);
      frames.clear();
      for (const root of [...roots.keys()].reverse()) release(root);
    },
  };
}
