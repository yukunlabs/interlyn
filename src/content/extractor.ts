/**
 * Finds translatable segments in a DOM subtree and serializes their inline formatting.
 *
 * A segment is either
 * - an element whose content is all inline ("innermost block": `<p>`, `<li>`, `<td>`, …), or
 * - a run of inline nodes sitting between block children of a mixed container, e.g. the first
 *   paragraph of a Hacker News comment, written directly inside a `<div>` before `<p>`s.
 */

import { serialize, type InlineNode, type Serialized } from '../core/serializer';
import { classifyKind, skipReason } from '../core/text-filters';
import { TRANSLATION_TAG } from '../shared/inline-style';
import type { Placeholders, SegmentKind } from '../shared/types';
import {
  computedDisplay,
  inlineRoleOf,
  isBlockCode,
  isBoundary,
  isSkipped,
  shouldDropInline,
  tagOf,
  type GetDisplay,
} from './classifier';

export type SegmentAnchor =
  | { kind: 'element'; element: Element }
  | { kind: 'run'; parent: Element | ShadowRoot; nodes: Node[] };

export interface ExtractedSegment {
  id: string;
  /** Content key (hash of `source`): identical texts share it, and so share a translation. */
  key: string;
  kind: SegmentKind;
  source: string;
  placeholders: Placeholders;
  /** Visible text, for logs/filters only. Never sent anywhere but the engine. */
  text: string;
  anchor: SegmentAnchor;
  /** placeholder id → original element, used to rebuild formatting in the translation. */
  refElements: Record<string, Element>;
}

export interface ExtractOptions {
  ids: { next(source: string): string };
  key: (source: string) => string;
  getDisplay?: GetDisplay;
  /** Anchor nodes already handled by the caller (re-extraction after DOM changes). */
  isRegistered?: (anchorNode: Node) => boolean;
  /** A session with per-root lifecycle observers extracts each shadow root separately. */
  includeShadowRoots?: boolean;
  /** Text already in this language's script is not a segment (CJK targets). */
  targetLang?: string;
  /** The page's language: when it shares the target's script, script tells nothing. */
  sourceLang?: string;
}

/** First node identifying an anchor (the element, or the first node of a run). */
export function anchorNode(anchor: SegmentAnchor): Node {
  return anchor.kind === 'element' ? anchor.element : anchor.nodes[0]!;
}

/** The element whose layout box represents the anchor (observed for visibility). */
export function anchorBox(anchor: SegmentAnchor): Element {
  if (anchor.kind === 'element') return anchor.element;
  const firstElement = anchor.nodes.find((n): n is Element => n.nodeType === Node.ELEMENT_NODE);
  if (firstElement) return firstElement;
  const parent = anchor.parent;
  return parent.nodeType === Node.ELEMENT_NODE ? (parent as Element) : (parent as ShadowRoot).host;
}

export function anchorChildNodes(anchor: SegmentAnchor): Node[] {
  return anchor.kind === 'element' ? [...anchor.element.childNodes] : anchor.nodes;
}

function toInline(node: Node, elements: Element[]): InlineNode | null {
  if (node.nodeType === Node.TEXT_NODE) return { type: 'text', text: (node as Text).data };
  if (node.nodeType !== Node.ELEMENT_NODE) return null; // comments, processing instructions
  const element = node as Element;
  if (shouldDropInline(element)) return null;
  const role = inlineRoleOf(element);
  const ref = elements.push(element) - 1;
  const children =
    role === 'void'
      ? []
      : [...element.childNodes]
          .map((child) => toInline(child, elements))
          .filter((child): child is InlineNode => child !== null);
  return { type: 'element', ref, tagName: tagOf(element), role, children };
}

/** Serializes inline nodes; `elements[ref]` maps placeholder refs back to DOM elements. */
export function serializeNodes(nodes: readonly Node[]): {
  serialized: Serialized;
  refElements: Record<string, Element>;
} {
  const elements: Element[] = [];
  const inline = nodes
    .map((node) => toInline(node, elements))
    .filter((n): n is InlineNode => n !== null);
  const serialized = serialize(inline);
  const refElements: Record<string, Element> = {};
  for (const [id, ref] of Object.entries(serialized.refs)) refElements[id] = elements[ref]!;
  return { serialized, refElements };
}

function isOwnNode(node: Node): boolean {
  return node.nodeType === Node.ELEMENT_NODE && tagOf(node as Element) === TRANSLATION_TAG;
}

function hasContent(nodes: readonly Node[]): boolean {
  return nodes.some((node) =>
    node.nodeType === Node.TEXT_NODE
      ? /\S/.test((node as Text).data)
      : node.nodeType === Node.ELEMENT_NODE && !shouldDropInline(node as Element),
  );
}

export function extractSegments(
  root: Document | Element | ShadowRoot,
  options: ExtractOptions,
): ExtractedSegment[] {
  const getDisplay = options.getDisplay ?? computedDisplay;
  const segments: ExtractedSegment[] = [];

  const emit = (anchor: SegmentAnchor) => {
    if (options.isRegistered?.(anchorNode(anchor))) return;
    const { serialized, refElements } = serializeNodes(anchorChildNodes(anchor));
    if (skipReason(serialized.text, options.targetLang, options.sourceLang) !== null) return;
    segments.push({
      id: options.ids.next(serialized.source),
      key: options.key(serialized.source),
      kind: classifyKind(serialized.text, serialized.hasLineBreak),
      source: serialized.source,
      placeholders: serialized.placeholders,
      text: serialized.text,
      anchor,
      refElements,
    });
  };

  const visit = (container: Element | ShadowRoot) => {
    const isElement = container.nodeType === Node.ELEMENT_NODE;
    if (isElement) {
      const element = container as Element;
      if (isSkipped(element) || isBlockCode(element, getDisplay)) return;
      if (element.shadowRoot && options.includeShadowRoots !== false) visit(element.shadowRoot);
    }
    const children = [...container.childNodes];
    const boundary = children.map(
      (child) => child.nodeType === Node.ELEMENT_NODE && isBoundary(child as Element, getDisplay),
    );

    if (!boundary.includes(true)) {
      if (!hasContent(children)) return;
      const tag = isElement ? tagOf(container as Element) : '';
      if (isElement && tag !== 'body' && tag !== 'html') {
        emit({ kind: 'element', element: container as Element });
      } else {
        emit({ kind: 'run', parent: container, nodes: children });
      }
      return;
    }

    let run: Node[] = [];
    const flush = () => {
      if (run.length > 0 && hasContent(run)) emit({ kind: 'run', parent: container, nodes: run });
      run = [];
    };
    children.forEach((child, index) => {
      if (isOwnNode(child)) return; // a translation we inserted after an earlier run
      if (boundary[index]) {
        flush();
        visit(child as Element);
      } else {
        run.push(child);
      }
    });
    flush();
  };

  if (root.nodeType === Node.DOCUMENT_NODE) {
    const body = (root as Document).body;
    if (body) visit(body);
  } else {
    visit(root as Element | ShadowRoot);
  }
  return segments;
}
