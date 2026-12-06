import { TRANSLATION_TAG } from '../shared/inline-style';
import {
  inlineRoleOf,
  isContentEditable,
  isHidden,
  isSkipped,
  shouldDropInline,
} from './classifier';

function excluded(element: Element, allowTranslation = false): boolean {
  // The reader can select one of our translations directly, even though its wrapper uses
  // translate="no". Visibility and editor restrictions still apply.
  if (allowTranslation && element.localName === TRANSLATION_TAG)
    return isContentEditable(element) || isHidden(element);
  return isSkipped(element) || inlineRoleOf(element) === 'void' || shouldDropInline(element);
}

/** A text node in a shadow tree also inherits the host's privacy restrictions. */
export function readableAt(node: Node, allowTranslation = false): boolean {
  let current: Node | null = node;
  while (current) {
    if (current.nodeType === Node.ELEMENT_NODE && excluded(current as Element, allowTranslation))
      return false;
    if (current.nodeType === Node.DOCUMENT_NODE) {
      const doc = current as Document;
      if (doc.designMode?.toLowerCase() === 'on') return false;
      const frame = doc.defaultView?.frameElement;
      if (!frame) return true;
      if (isSkipped(frame, true) || shouldDropInline(frame)) return false;
      current = frame.parentNode;
      continue;
    }
    current = current.parentNode ?? (current as ShadowRoot).host ?? null;
  }
  return true;
}

/** Copy only readable article markup into a detached document for Readability. Use the live
 * elements for visibility checks because the detached copy has no computed styles. */
export function readableDocument(doc: Document): Document {
  const copy = doc.implementation.createHTMLDocument(doc.title);
  const append = (source: Node, parent: Element) => {
    for (const node of source.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        parent.appendChild(copy.importNode(node, false));
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        const element = node as Element;
        if (excluded(element)) {
          parent.appendChild(copy.createTextNode(' '));
          continue;
        }
        const child = copy.importNode(element, false);
        parent.appendChild(child);
        append(element, child);
      }
    }
  };
  if (doc.body && readableAt(doc.body)) append(doc.body, copy.body);
  return copy;
}

/** Read a visible block without including excluded siblings in a lookup or language sample. */
export function readableText(root: Element, limit = Infinity): string {
  if (!readableAt(root)) return '';
  let text = '';
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      text += (node as Text).data.slice(0, limit - text.length);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (excluded(node as Element)) {
      text += ' ';
      return;
    }
    for (const child of node.childNodes) {
      if (text.length >= limit) break;
      visit(child);
    }
  };
  for (const child of root.childNodes) {
    if (text.length >= limit) break;
    visit(child);
  }
  return text.replace(/\s+/g, ' ').trim();
}

/** A null result blocks the action, including any fallback text supplied by the browser. */
export function readableSelection(selection: Selection | null): string | null {
  if (!selection?.rangeCount) return '';
  const range = selection.getRangeAt(0);
  if (!readableAt(range.startContainer, true) || !readableAt(range.endContainer, true)) return null;
  if (range.collapsed) return '';
  const common = range.commonAncestorContainer;
  if (common.nodeType === Node.TEXT_NODE) return selection.toString();

  const remaining = range.cloneRange();
  const portions: string[] = [];
  function readChildren(parent: Node): boolean {
    for (const child of parent.childNodes) {
      if (child.nodeType !== Node.ELEMENT_NODE || !range.intersectsNode(child)) continue;
      const element = child as Element;
      // A range can enclose a private editor even when its endpoints are in public prose.
      if (isContentEditable(element) || element.matches('input, textarea, select')) return false;
      if (excluded(element, true)) {
        const before = remaining.cloneRange();
        before.setEndBefore(element);
        portions.push(before.toString(), ' ');
        remaining.setStartAfter(element);
      } else if (!readChildren(element)) return false;
    }
    return true;
  }
  if (!readChildren(common)) return null;
  if (!portions.length) return selection.toString();
  portions.push(remaining.toString());
  return portions.join('').trim() || null;
}
