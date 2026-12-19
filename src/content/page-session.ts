/**
 * One translation session discovers visible paragraphs, requests translations in batches and
 * tracks page edits. Renderers apply and restore each result.
 *
 * The session supports three display modes.
 * - `inline`: translations inserted below / after the original (renderer-inline.ts);
 * - `replace`: right tab of a split — the page's own text nodes receive the translation
 *   (renderer-replace.ts);
 * - `source`: left tab of a split — nothing is translated or requested; segments are extracted
 *   with shared paragraph references so scroll positions and hovered sentences can be matched.
 */

import { sourceKey, createSegmentIdAllocator } from '../core/segment-id';
import { DEFAULT_TARGET } from '../core/languages';
import { LIMITS } from '../shared/messages/limits';
import type { C2B } from '../shared/messages/types';
import { TRANSLATION_TAG } from '../shared/inline-style';
import type {
  DocPayload,
  PageMode,
  SegmentErrorCode,
  SegmentPayload,
  Style,
} from '../shared/types';
import { randomId } from '../shared/random-id';
import { isSkipped, type GetDisplay } from './classifier';
import { containsInRoot, watchContentRoots } from './content-roots';
import { collectDocInfo } from './doc-info';
import {
  anchorBox,
  anchorChildNodes,
  anchorNode,
  extractSegments,
  serializeNodes,
  type ExtractedSegment,
} from './extractor';
import type { DomChanges } from './observer';
import type {
  ContentRoot,
  ParagraphBox,
  SessionLanguages,
  Side,
  TextLocations,
  TranslationServices,
  TranslationSession,
} from './page-view';
import { ParagraphReferences } from './paragraph-references';
import { readableAt } from './reading-context';
import { createPrioritizer, type Prioritizer } from './prioritizer';
import {
  type GetStyle,
  removeAllTranslations,
  removeTranslation,
  renderBatch,
  type Rendered,
  renderFailure,
} from './renderer-inline';
import {
  applyReplacement,
  replacementState,
  restoreReplacement,
  type Replaced,
} from './renderer-replace';
import { mountContentStyle } from './renderer-theme';

type EntryState = 'waiting' | 'queued' | 'requested' | 'rendered' | 'skipped' | 'failed';

/** What is currently on the page for a segment. */
type Shown = { kind: 'inline'; rendered: Rendered } | { kind: 'replace'; replaced: Replaced };

interface Entry {
  segment: ExtractedSegment;
  root: ContentRoot;
  state: EntryState;
  shown?: Shown;
}

/** Why a segment has no translation (shown in the retry tooltip). */
const FAILURE_TEXT: Record<SegmentErrorCode, string> = {
  invalid_output: 'The model returned an invalid format',
  missing_segment: 'The model omitted this paragraph',
  engine_error: 'The translation service returned an error',
  stopped: 'Translation stopped',
  aborted: 'Translation canceled',
  job_not_found: 'This translation session has ended',
};

/** Collect visible segments for this long before sending one request. */
const BATCH_DELAY_MS = 40;
/** Keep one request's total source text below this many characters. */
const MAX_REQUEST_CHARS = 12_000;
/** Results arriving within this window are rendered as one batch (one layout pass). */
const RENDER_DELAY_MS = 16;
/** Without any text by then, the reader is told. The page may still be loading its content. */
const EMPTY_AFTER_MS = 2_000;

export interface PageSessionDeps extends TranslationServices {
  document: Document;
  /** A reader may expose just its reading surface inside the document. */
  root?: Element;
  /** A document-native paragraph reference, e.g. a PDF page and paragraph number. */
  reference?(segment: ExtractedSegment): string | undefined;
  /** The reading surface that can grow or scroll as its translations appear. */
  layoutBoundary?: (element: Element) => boolean;
  newJobId?: () => string;
  getDisplay?: GetDisplay;
  getStyle?: GetStyle;
  IntersectionObserverImpl?: typeof IntersectionObserver;
  MutationObserverImpl?: typeof MutationObserver;
  debounceMs?: number;
  batchDelayMs?: number;
  /** Supplies document context for the translation brief. */
  collectDocInfo?: (doc: Document, fallbackTexts: () => string[]) => Omit<DocPayload, 'lang'>;
}

export interface PageSession extends TranslationSession, TextLocations {
  boxes(): ParagraphBox[];
  /** Debug/test introspection: segment counts by state. */
  stats(): Record<EntryState, number>;
}

/** Text nodes under `nodes`, skipping our own translations and non-content elements. */
function textNodesUnder(nodes: readonly Node[]): Text[] {
  const out: Text[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out.push(node as Text);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as Element;
    if (element.localName === TRANSLATION_TAG || isSkipped(element)) return;
    element.childNodes.forEach(walk);
  };
  nodes.forEach(walk);
  return out;
}

function isInsideSkipped(element: Element, root: ContentRoot): boolean {
  for (let current: Element | null = element; current; current = current.parentElement) {
    if (isSkipped(current)) return true;
    if (current === root) break;
  }
  return false;
}

export function createPageSession(deps: PageSessionDeps): PageSession {
  const doc = deps.document;
  const newJobId = deps.newJobId ?? randomId;

  let mode: PageMode | null = null;
  let languages: SessionLanguages = { source: '', target: DEFAULT_TARGET };
  let job: { jobId: string; style: Style } | null = null;
  let ids = createSegmentIdAllocator();
  const entries = new Map<string, Entry>();
  const references = new ParagraphReferences();
  /** Every anchor node (element, or each node of a run) → segment id. */
  const owners = new Map<Node, string>();
  /** Inline translation elements → segment id (a run's translation is outside its anchor). */
  const renderedOwners = new Map<Element, string>();
  /**
   * Translations by content key for this session: put back what a framework re-render wiped,
   * reuse for repeated texts. Cleared on start — across sessions the background's persistent
   * cache answers, and it knows when a glossary change makes a translation stale.
   */
  const translations = new Map<string, string>();
  let queue: string[] = [];
  let batchTimer: ReturnType<typeof setTimeout> | undefined;
  let prioritizer: Prioritizer | null = null;
  let watcher: ReturnType<typeof watchContentRoots> | null = null;
  const scopes = new Map<ContentRoot, { entries: Set<Entry>; removeStyle?: () => void }>();
  const rootListeners = new Set<{
    added: (root: ContentRoot) => void;
    removed: (root: ContentRoot) => void;
  }>();
  let ordered: ParagraphBox[] | null = null;
  let emptyTimer: ReturnType<typeof setTimeout> | undefined;
  let toldEmpty = false;

  /** Reuse the document brief input when announcing the job after a reconnect. */
  let docInfo: DocPayload | null = null;
  const jobStartMessage = (current: { jobId: string; style: Style }): C2B => {
    docInfo ??= {
      ...(deps.collectDocInfo ?? collectDocInfo)(doc, () =>
        [...entries.values()]
          .filter(
            ({ segment }) => segment.kind === 'block' && readableAt(anchorNode(segment.anchor)),
          )
          .map(({ segment }) => segment.text),
      ),
      lang: languages.source === 'und' ? '' : languages.source.slice(0, LIMITS.langLength),
    };
    return {
      type: 'job/start',
      jobId: current.jobId,
      mode: mode === 'replace' ? 'split' : 'inline',
      style: current.style,
      doc: docInfo,
    };
  };

  const anchorNodes = (segment: ExtractedSegment): Node[] =>
    segment.anchor.kind === 'element' ? [segment.anchor.element] : segment.anchor.nodes;

  const location = (wireId: string, side: Side) => {
    const { id: segmentId, fallbackId } = references.local(wireId);
    return { segmentId, fallbackId, side };
  };

  const register = (segments: ExtractedSegment[], root: ContentRoot) => {
    for (const segment of segments) {
      const entry: Entry = { segment, root, state: 'waiting' };
      entries.set(segment.id, entry);
      scopes.get(root)!.entries.add(entry);
      references.add(segment, deps.reference?.(segment));
      for (const node of anchorNodes(segment)) owners.set(node, segment.id);
      prioritizer?.observe(segment.id, anchorBox(segment.anchor));
    }
    if (segments.length === 0) return;
    ordered = null;
    if (toldEmpty) {
      toldEmpty = false;
      deps.send({ type: 'page/empty', empty: false });
    }
  };

  // A node can be adopted into another readable tree while it remains connected. Either
  // observer may deliver first; retire its old registration before reading the new source.
  const ownedNode = (node: Node, scope?: ContentRoot) => {
    const id = owners.get(node);
    const entry = id ? entries.get(id) : undefined;
    if (entry && scope && entry.root !== scope) {
      drop(entry);
      return undefined;
    }
    return entry;
  };

  const extract = (root: ContentRoot, scope = root) =>
    extractSegments(root, {
      ids,
      key: sourceKey,
      ...(deps.getDisplay ? { getDisplay: deps.getDisplay } : {}),
      isRegistered: (node) => !!ownedNode(node, scope),
      includeShadowRoots: false,
      targetLang: languages.target,
      sourceLang: languages.source,
    });

  /** Takes a segment's translation off the page (restoring replaced text). */
  const hide = (entry: Entry) => {
    const shown = entry.shown;
    if (!shown) return;
    if (shown.kind === 'inline') {
      removeTranslation(shown.rendered);
      renderedOwners.delete(shown.rendered.node);
    } else {
      restoreReplacement(shown.replaced);
    }
    entry.shown = undefined;
  };

  const drop = (entry: Entry) => {
    hide(entry);
    prioritizer?.unobserve(entry.segment.id);
    for (const node of anchorNodes(entry.segment)) {
      if (owners.get(node) === entry.segment.id) owners.delete(node);
    }
    entries.delete(entry.segment.id);
    scopes.get(entry.root)!.entries.delete(entry);
    references.remove(entry.segment.id);
    ordered = null;
  };

  let renderQueue = new Map<Entry, string>();
  let renderTimer: ReturnType<typeof setTimeout> | undefined;

  const flushInline = (batch: Array<[Entry, string]>) => {
    const outcomes = renderBatch(
      batch.map(([entry, translated]) => ({ target: entry.segment, translated })),
      { getStyle: deps.getStyle, lang: languages.target, layoutBoundary: deps.layoutBoundary },
    );
    const skipped: Record<string, number> = {};
    outcomes.forEach((outcome, index) => {
      const entry = batch[index]![0];
      if (outcome.rendered) {
        entry.shown = { kind: 'inline', rendered: outcome.rendered };
        renderedOwners.set(outcome.rendered.node, entry.segment.id);
        entry.state = 'rendered';
      } else {
        entry.state = 'skipped';
        skipped[outcome.reason] = (skipped[outcome.reason] ?? 0) + 1;
      }
    });
    if (Object.keys(skipped).length > 0) {
      deps.log.info('translations not shown to protect the layout', skipped);
    }
  };

  const flushReplace = (batch: Array<[Entry, string]>) => {
    let failed = 0;
    for (const [entry, translated] of batch) {
      try {
        entry.shown = { kind: 'replace', replaced: applyReplacement(entry.segment, translated) };
        entry.state = 'rendered';
      } catch {
        entry.state = 'skipped';
        failed += 1;
      }
    }
    if (failed > 0) deps.log.warn('replacement failed for some segments', { failed });
  };

  const flushRenders = () => {
    renderTimer = undefined;
    watcher?.flush(); // An edit or remount invalidates the earlier wire request before any write.
    const batch = [...renderQueue].filter(([entry]) => entries.get(entry.segment.id) === entry);
    renderQueue = new Map();
    if (batch.length === 0) return;
    for (const [entry] of batch) hide(entry);
    if (mode === 'replace') flushReplace(batch);
    else flushInline(batch);
  };

  /** Queues a (re-)render; the latest translation for an entry wins. */
  const render = (entry: Entry, translated: string) => {
    if (mode === 'source') return;
    renderQueue.set(entry, translated);
    if (renderTimer === undefined) renderTimer = setTimeout(flushRenders, RENDER_DELAY_MS);
  };

  const flushQueue = () => {
    batchTimer = undefined;
    if (!job) return;
    let batch: SegmentPayload[] = [];
    let chars = 0;
    const sendBatch = () => {
      if (batch.length === 0 || !job) return;
      deps.send({
        type: 'segments/request',
        jobId: job.jobId,
        segments: batch,
        priority: 'viewport',
      });
      batch = [];
      chars = 0;
    };
    for (const id of queue) {
      const entry = entries.get(id);
      if (!entry || entry.state !== 'queued') continue;
      const { segment } = entry;
      if (
        batch.length >= LIMITS.segmentsPerRequest ||
        chars + segment.source.length > MAX_REQUEST_CHARS
      ) {
        sendBatch();
      }
      batch.push({
        id: segment.id,
        kind: segment.kind,
        source: segment.source,
        placeholders: segment.placeholders,
      });
      chars += segment.source.length;
      entry.state = 'requested';
    }
    sendBatch();
    queue = [];
  };

  const onVisible = (visibleIds: string[]) => {
    for (const id of visibleIds) {
      const entry = entries.get(id);
      if (!entry || entry.state !== 'waiting') continue;
      const cached = translations.get(entry.segment.key);
      if (cached !== undefined) {
        render(entry, cached);
      } else {
        entry.state = 'queued';
        queue.push(id);
      }
    }
    if (queue.length > 0 && batchTimer === undefined) {
      batchTimer = setTimeout(flushQueue, deps.batchDelayMs ?? BATCH_DELAY_MS);
    }
  };

  /** Finds the segment that owns `node` (the node itself or an ancestor is an anchor node). */
  const ownerOf = (node: Node, scope?: ContentRoot): Entry | undefined => {
    for (let current: Node | null = node; current; current = current.parentNode) {
      const entry = ownedNode(current, scope);
      if (entry) return entry;
    }
    return undefined;
  };

  const reextract = (entry: Entry) => {
    const anchor = entry.segment.anchor;
    drop(entry);
    register(
      extract(anchor.kind === 'element' ? anchor.element : anchor.parent, entry.root),
      entry.root,
    );
  };

  /** The owning segment's content may have changed: keep, re-render or re-extract it. */
  const revalidate = (entry: Entry) => {
    const shown = entry.shown;
    if (shown?.kind === 'replace') {
      // The page shows our translation, so its source can't be re-read: ask the renderer.
      const state = replacementState(shown.replaced);
      if (state === 'reset') {
        const cached = translations.get(entry.segment.key);
        if (cached !== undefined) render(entry, cached); // a framework re-render: write it again
      } else if (state === 'changed') {
        reextract(entry);
      }
      return;
    }
    const { serialized } = serializeNodes(anchorChildNodes(entry.segment.anchor));
    if (sourceKey(serialized.source) !== entry.segment.key) {
      reextract(entry);
      return;
    }
    if (shown?.kind === 'inline' && !shown.rendered.node.isConnected) {
      const cached = translations.get(entry.segment.key);
      if (cached !== undefined) render(entry, cached); // wiped by the framework: put it back
    }
  };

  const onDomChange = (scope: ContentRoot, changes: DomChanges) => {
    if (!mode) return;
    const local = scopes.get(scope)!.entries;
    const newRoots = new Set<Element | ShadowRoot>();
    const touched = new Set(changes.touched);
    // A mixed-content run is a sequence of siblings. Adding or removing a sibling may split or
    // extend it, even when every original node is still connected.
    for (const entry of local) {
      const anchor = entry.segment.anchor;
      const changedRun = anchor.kind === 'run' && touched.has(anchor.parent);
      if (changedRun) newRoots.add(anchor.parent);
      if (changedRun || !anchorNodes(entry.segment).every((node) => containsInRoot(scope, node)))
        drop(entry);
    }
    // 2. Changed content and wiped translations.
    const toCheck = new Set<Entry>();
    if (changes.ownRemoved) {
      for (const entry of local) {
        if (entry.shown?.kind === 'inline' && !entry.shown.rendered.node.isConnected) {
          toCheck.add(entry);
        }
      }
    }
    // A container that already holds segments (body, main, a list) is not re-scanned because
    // something was added to it — a toast or a portal would otherwise re-scan the whole page;
    // the added nodes themselves are scanned instead.
    const holdsSegments = (container: Element | ShadowRoot) => {
      for (const entry of local)
        if (anchorNodes(entry.segment).some((node) => container.contains(node))) return true;
      return false;
    };
    for (const node of changes.added) {
      if (!containsInRoot(scope, node)) continue;
      const owner = ownerOf(node, scope);
      if (owner)
        toCheck.add(owner); // added inside a segment: that segment changed
      else if (node.nodeType === Node.ELEMENT_NODE) newRoots.add(node as Element);
      else if (node.parentElement && !holdsSegments(node.parentElement))
        newRoots.add(node.parentElement); // loose text: its container, if that is small
      else if (node.parentNode === scope && scope.nodeType === Node.DOCUMENT_FRAGMENT_NODE)
        newRoots.add(scope as ShadowRoot);
    }
    for (const node of changes.touched) {
      if (!containsInRoot(scope, node)) continue;
      const owner = ownerOf(node, scope);
      if (owner) toCheck.add(owner);
      else {
        const container =
          node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
        if (container && !holdsSegments(container)) newRoots.add(container);
      }
    }
    for (const entry of toCheck) if (entries.has(entry.segment.id)) revalidate(entry);
    // 3. New content: each subtree once (roots inside another root are covered by it).
    for (const root of newRoots) {
      if (!containsInRoot(scope, root)) continue;
      let ancestor = root.parentNode;
      while (ancestor && !newRoots.has(ancestor as Element | ShadowRoot))
        ancestor = ancestor.parentNode;
      if (ancestor) continue;
      const element = root.nodeType === Node.ELEMENT_NODE ? (root as Element) : null;
      if (
        scope.nodeType === Node.DOCUMENT_NODE &&
        element &&
        !element.ownerDocument.body?.contains(element)
      )
        continue;
      if (element && isInsideSkipped(element, scope)) continue;
      register(extract(root, scope), scope);
    }
  };

  const translating = () => mode === 'inline' || mode === 'replace';

  /** Retry a segment when the reader activates its badge. */
  const retryFrom = (target: EventTarget | null) => {
    const element = target as Element | null;
    const badge =
      element?.nodeType === Node.ELEMENT_NODE
        ? element.closest(`${TRANSLATION_TAG}[data-interlyn-failed]`)
        : null;
    const id = badge ? renderedOwners.get(badge) : undefined;
    const entry = id ? entries.get(id) : undefined;
    if (!entry || !job) return false;
    hide(entry);
    entry.state = 'queued';
    queue.push(entry.segment.id);
    if (batchTimer === undefined)
      batchTimer = setTimeout(flushQueue, deps.batchDelayMs ?? BATCH_DELAY_MS);
    return true;
  };
  // Retrying spends quota: only on the reader's own click or key (pages can fake events).
  const onClick = (event: Event) => {
    if (event.isTrusted && retryFrom(event.composedPath()[0] ?? event.target)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  const onKey = (event: Event) => {
    const key = (event as KeyboardEvent).key;
    if (
      event.isTrusted &&
      (key === 'Enter' || key === ' ') &&
      retryFrom(event.composedPath()[0] ?? event.target)
    )
      event.preventDefault();
  };

  const session: PageSession = {
    get active() {
      return mode !== null;
    },
    get mode() {
      return mode;
    },
    get languages() {
      return languages;
    },

    start(nextMode, style, langs) {
      if (mode) return;
      mode = nextMode;
      if (langs) languages = langs;
      ids = createSegmentIdAllocator();
      docInfo = null;
      translations.clear();
      if (translating()) {
        job = { jobId: newJobId(), style };
        prioritizer = createPrioritizer({
          onVisible,
          ...(deps.IntersectionObserverImpl
            ? { IntersectionObserverImpl: deps.IntersectionObserverImpl }
            : {}),
        });
      }
      const root = deps.root ?? doc;
      watcher = watchContentRoots({
        root,
        change: onDomChange,
        MutationObserverImpl: deps.MutationObserverImpl,
        debounceMs: deps.debounceMs,
        mount(scope) {
          const removeStyle =
            scope !== root
              ? mountContentStyle(doc, scope as Document | ShadowRoot, mode === 'inline')
              : undefined;
          scopes.set(scope, { entries: new Set(), removeStyle });
          if (mode === 'inline') {
            scope.addEventListener('click', onClick, true);
            scope.addEventListener('keydown', onKey, true);
          }
          register(extract(scope), scope);
          for (const listener of rootListeners) listener.added(scope);
        },
        unmount(scope) {
          scope.removeEventListener('click', onClick, true);
          scope.removeEventListener('keydown', onKey, true);
          const local = scopes.get(scope)!;
          for (const entry of local.entries) drop(entry);
          if (mode === 'inline') removeAllTranslations(scope, false);
          local.removeStyle?.();
          scopes.delete(scope);
          for (const listener of rootListeners) listener.removed(scope);
        },
      });
      // After extraction: the doc info may fall back to segment text.
      if (job) deps.send(jobStartMessage(job));
      if (job && entries.size === 0)
        emptyTimer = setTimeout(() => {
          if (entries.size > 0) return;
          toldEmpty = true;
          deps.send({ type: 'page/empty', empty: true });
        }, EMPTY_AFTER_MS);
      deps.log.info('session started', { mode, segments: entries.size });
    },

    stop(options = {}) {
      if (!mode) return;
      const stoppedJob = job;
      const stoppedMode = mode;
      watcher?.stop();
      watcher = null;
      mode = null;
      job = null;
      prioritizer?.disconnect();
      prioritizer = null;
      if (batchTimer !== undefined) clearTimeout(batchTimer);
      batchTimer = undefined;
      clearTimeout(emptyTimer);
      toldEmpty = false;
      queue = [];
      if (renderTimer !== undefined) clearTimeout(renderTimer);
      renderTimer = undefined;
      renderQueue = new Map();
      ordered = null;
      if (stoppedJob && options.notify !== false)
        deps.send({ type: 'job/stop', jobId: stoppedJob.jobId });
      deps.log.info('page restored', { mode: stoppedMode });
    },

    handle(message) {
      if (!job || message.jobId !== job.jobId) return;
      if (message.type === 'segment/error') watcher?.flush();
      const entry = entries.get(message.type === 'segment/result' ? message.result.id : message.id);
      if (message.type === 'segment/error') {
        if (!entry) return;
        entry.state = 'failed';
        deps.log.warn('segment failed', { error: message.error });
        // A stopped job (bad key, quota…) is explained in the popup: no badge on every segment.
        if (mode === 'inline' && message.error !== 'aborted' && message.error !== 'stopped') {
          hide(entry);
          try {
            const rendered = renderFailure(entry.segment, FAILURE_TEXT[message.error]);
            entry.shown = { kind: 'inline', rendered };
            renderedOwners.set(rendered.node, entry.segment.id);
          } catch {
            // detached in the meantime: nothing to mark
          }
        }
        return;
      }
      if (!entry) return;
      translations.set(entry.segment.key, message.result.translated);
      if (entry.state === 'requested' || entry.state === 'rendered') {
        render(entry, message.result.translated);
      }
    },

    resume() {
      if (!job) return;
      deps.send(jobStartMessage(job));
      const lost = [...entries.values()].filter((e) => e.state === 'requested');
      for (const entry of lost) {
        entry.state = 'queued';
        queue.push(entry.segment.id);
      }
      if (lost.length > 0) {
        deps.log.info('re-requesting after reconnect', { segments: lost.length });
        flushQueue();
      }
    },

    locate(node) {
      if (!mode) return null;
      for (let current: Node | null = node; current; current = current.parentNode) {
        if (current.nodeType === Node.ELEMENT_NODE) {
          const element = current as Element;
          if (element.hasAttribute('data-interlyn-failed')) return null; // a badge, not a translation
          const id = renderedOwners.get(element);
          if (id) return location(id, 'translation');
        }
      }
      const entry = ownerOf(node);
      if (!entry) return null;
      if (mode === 'source') return location(entry.segment.id, 'source');
      if (!entry.shown) return null; // only translated segments link to something
      return location(entry.segment.id, entry.shown.kind === 'replace' ? 'translation' : 'source');
    },

    textNodes(segmentId, side) {
      const wireId = references.resolve(segmentId);
      const entry = wireId ? entries.get(wireId) : undefined;
      if (!entry) return [];
      if (side === 'source') {
        // In replace mode the page shows the translation: there is no source side to show.
        return entry.shown?.kind === 'replace'
          ? []
          : textNodesUnder(anchorChildNodes(entry.segment.anchor));
      }
      const shown = entry.shown;
      if (!shown) return [];
      return shown.kind === 'inline'
        ? textNodesUnder([...shown.rendered.node.childNodes])
        : shown.replaced.nodes.filter((n) => n.isConnected && n.data.length > 0);
    },

    boxes() {
      ordered ??= [...entries.values()]
        .flatMap((entry) => {
          const reference = references.shared(entry.segment.id);
          const box = anchorBox(entry.segment.anchor);
          return reference && box.ownerDocument === doc ? [{ ...reference, box }] : [];
        })
        .sort((a, b) =>
          a.box === b.box
            ? 0
            : a.box.compareDocumentPosition(b.box) & Node.DOCUMENT_POSITION_FOLLOWING
              ? -1
              : 1,
        );
      return ordered;
    },

    observeRoots(added, removed) {
      const listener = { added, removed };
      rootListeners.add(listener);
      for (const scope of scopes.keys()) added(scope);
      return () => {
        if (rootListeners.delete(listener)) for (const scope of scopes.keys()) removed(scope);
      };
    },

    stats() {
      const counts: Record<EntryState, number> = {
        waiting: 0,
        queued: 0,
        requested: 0,
        rendered: 0,
        skipped: 0,
        failed: 0,
      };
      for (const entry of entries.values()) counts[entry.state] += 1;
      return counts;
    },
  };
  return session;
}
