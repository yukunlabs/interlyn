/**
 * Replace renderer for the right tab of a split view: the page's own text nodes
 * receive the translation. No element is added, removed or moved — only `Text.data` changes —
 * which is what keeps React / Vue pages working (wrapping text in new elements, as Chrome's own
 * translator does, is a classic cause of `removeChild` crashes).
 *
 * The segment's structure is the serializer's (src/core/serializer.ts): a container (the segment
 * root, or a `<gN>` element) holds text and child placeholders. Children are matched by
 * placeholder id, so the text inside a link stays inside that link; the text between children
 * goes into the first text node of each gap (other text nodes there are emptied); a gap without
 * one, as in a line made only of styled spans, passes its words to the nearest kept element.
 * When the model reorders placeholders, the children still in page order keep their
 * formatting and a moved child's words are folded into the surrounding text where the translation
 * puts them — correct reading order, nothing moved; only that phrase loses its link or emphasis.
 *
 * Model output is untrusted: it is parsed only by `parseTranslation`; text is assigned as data.
 */

import { parseTranslation, toPlainText, type OutputNode } from '../core/serializer';
import { inlineRoleOf, shouldDropInline } from './classifier';
import { anchorChildNodes, type ExtractedSegment } from './extractor';

export interface Replaced {
  /** Every text node of this segment: its original and what it shows now (perhaps the same). */
  writes: Map<Text, { original: string; written: string }>;
  /** All text nodes of the segment in document order (sentence ranges for hover linking). */
  nodes: Text[];
  /** Placeholders were invalid: the whole translation went into the first text node. */
  fallback: boolean;
}

interface Container {
  /** gaps[i]: text nodes before child i (the last gap follows the last child). */
  gaps: Text[][];
  children: Array<{ id: string; container: Container | null }>;
}

function buildContainer(
  nodes: readonly Node[],
  idOf: ReadonlyMap<Element, string>,
  pairs: ReadonlySet<string>,
  all: Text[],
): Container {
  const container: Container = { gaps: [[]], children: [] };
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      container.gaps[container.gaps.length - 1]!.push(node as Text);
      all.push(node as Text);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as Element;
    const id = idOf.get(element);
    if (id === undefined) {
      // Not a placeholder: flattened by the serializer (transparent) or dropped (hidden, empty).
      if (!shouldDropInline(element) && inlineRoleOf(element) === 'transparent') {
        element.childNodes.forEach(visit);
      }
      return;
    }
    const child = pairs.has(id) ? buildContainer([...element.childNodes], idOf, pairs, all) : null;
    container.children.push({ id, container: child });
    container.gaps.push([]);
  };
  nodes.forEach(visit);
  return container;
}

type ChildNode = Extract<OutputNode, { type: 'pair' | 'void' }>;

/** Plain text of a translated element (voids contribute nothing: they stay where they are). */
function flatText(node: OutputNode): string {
  if (node.type === 'text') return node.text;
  return node.type === 'pair' ? node.children.map(flatText).join('') : '';
}

/** Positions (in `seq`) of a longest strictly increasing subsequence. */
function longestIncreasing(seq: readonly number[]): Set<number> {
  const length = seq.map(() => 1);
  const previous = seq.map(() => -1);
  for (let i = 0; i < seq.length; i++) {
    for (let j = 0; j < i; j++) {
      if (seq[j]! < seq[i]! && length[j]! + 1 > length[i]!) {
        length[i] = length[j]! + 1;
        previous[i] = j;
      }
    }
  }
  const kept = new Set<number>();
  let at = length.indexOf(Math.max(0, ...length));
  while (at >= 0) {
    kept.add(at);
    at = previous[at]!;
  }
  return kept;
}

function write(replaced: Replaced, node: Text, value: string) {
  const known = replaced.writes.get(node);
  replaced.writes.set(node, { original: known?.original ?? node.data, written: value });
  if (node.data !== value) node.data = value;
}

/**
 * Fills one container. Children the translation keeps in page order (the longest such run)
 * keep their formatting; a child the model moved elsewhere has its text folded into the
 * surrounding text at its translated position — the sentence reads correctly, and that one
 * phrase loses its link/emphasis. Nothing is ever moved.
 */
function fill(replaced: Replaced, container: Container, nodes: readonly OutputNode[]) {
  const domIndex = new Map(container.children.map((child, i) => [child.id, i]));
  const translatedChildren = nodes.filter(
    (n): n is ChildNode => n.type !== 'text' && domIndex.has(n.id),
  );
  const keptAt = longestIncreasing(translatedChildren.map((c) => domIndex.get(c.id)!));
  const kept = new Set(translatedChildren.filter((_, i) => keptAt.has(i)).map((c) => c.id));

  // Text between kept children, in translation order (= page order for kept children).
  const texts = [''];
  for (const node of nodes) {
    if (node.type !== 'text' && kept.has(node.id)) texts.push('');
    else texts[texts.length - 1] += flatText(node);
  }

  // The page's regions between kept children; each region gets one text.
  // Region i lies between keptChildren[i - 1] and keptChildren[i].
  const regions: Text[][] = [[]];
  container.gaps.forEach((gap, i) => {
    regions[regions.length - 1]!.push(...gap);
    const child = container.children[i];
    if (child && kept.has(child.id)) regions.push([]);
  });
  const keptChildren = container.children.filter((child) => kept.has(child.id));
  const translatedById = new Map(translatedChildren.map((c) => [c.id, c]));
  const canHold = (child: Container['children'][number] | undefined) =>
    !!child?.container && translatedById.get(child.id)?.type === 'pair';

  // A region without text nodes (e.g. a line made only of styled spans) hands its text to the
  // nearest kept element: to its end when the element comes before, its start when it comes
  // after. Reading order holds; those words take that element's formatting.
  const carried = new Map<string, { start: string; end: string }>();
  let leftover = '';
  for (let i = 0; i < regions.length; i++) {
    const text = texts[i];
    if (regions[i]!.length > 0 || !text) continue;
    texts[i] = '';
    let placed = false;
    for (let d = 0; !placed && (i - 1 - d >= 0 || i + d < keptChildren.length); d++) {
      const before = keptChildren[i - 1 - d];
      const after = keptChildren[i + d];
      const holder = canHold(before) ? before : canHold(after) ? after : undefined;
      if (!holder) continue;
      const entry = carried.get(holder.id) ?? { start: '', end: '' };
      if (holder === before) entry.end += text;
      else entry.start = text + entry.start;
      carried.set(holder.id, entry);
      placed = true;
    }
    if (!placed) leftover += text;
  }
  regions.forEach((region, i) => {
    region.forEach((node, k) => write(replaced, node, k === 0 ? (texts[i] ?? '') : ''));
  });

  for (const child of container.children) {
    if (!child.container) continue;
    const translated = translatedById.get(child.id);
    if (kept.has(child.id) && translated?.type === 'pair') {
      const extra = carried.get(child.id);
      const children: OutputNode[] = extra
        ? [
            { type: 'text', text: extra.start },
            ...translated.children,
            { type: 'text', text: extra.end },
          ]
        : translated.children;
      fill(replaced, child.container, children);
    } else {
      blankAll(replaced, child.container); // its text now lives in the surrounding text
    }
  }

  // No region and no kept element can hold it (only voids stayed in place): the text goes into
  // the first node of an element whose words moved. Never dropped.
  if (leftover) {
    const node = firstTextIn(container);
    if (node) write(replaced, node, node.data + leftover);
  }
}

function firstTextIn(container: Container): Text | undefined {
  for (const gap of container.gaps) if (gap[0]) return gap[0];
  for (const child of container.children) {
    const node = child.container && firstTextIn(child.container);
    if (node) return node;
  }
  return undefined;
}

function blankAll(replaced: Replaced, container: Container) {
  for (const gap of container.gaps) for (const node of gap) write(replaced, node, '');
  for (const child of container.children) if (child.container) blankAll(replaced, child.container);
}

/** Writes `translated` into the segment's text nodes. */
export function applyReplacement(segment: ExtractedSegment, translated: string): Replaced {
  const idOf = new Map<Element, string>();
  for (const [id, element] of Object.entries(segment.refElements)) idOf.set(element, id);
  const pairs = new Set(
    Object.entries(segment.placeholders)
      .filter(([, info]) => info.kind === 'pair')
      .map(([id]) => id),
  );
  const all: Text[] = [];
  const root = buildContainer(anchorChildNodes(segment.anchor), idOf, pairs, all);
  const replaced: Replaced = { writes: new Map(), nodes: all, fallback: false };

  const parsed = parseTranslation(translated, segment.placeholders);
  if (parsed.ok) {
    fill(replaced, root, parsed.nodes);
  } else {
    replaced.fallback = true;
    blankAll(replaced, root);
    const first = all.find((node) => node.isConnected);
    if (first) write(replaced, first, toPlainText(translated));
  }
  return replaced;
}

/**
 * - `intact`: every node still shows what we wrote;
 * - `reset`: the page put (some of) the original text back — e.g. a framework re-render — so
 *   the translation can simply be written again;
 * - `changed`: nodes left the page or now hold new text: the segment must be re-extracted.
 */
export function replacementState(replaced: Replaced): 'intact' | 'reset' | 'changed' {
  let reset = false;
  for (const [node, { original, written }] of replaced.writes) {
    if (!node.isConnected) return 'changed';
    if (node.data === written) continue;
    if (node.data === original) {
      reset = true;
      continue;
    }
    return 'changed';
  }
  return reset ? 'reset' : 'intact';
}

/** Puts the original text back wherever our translation is still shown. */
export function restoreReplacement(replaced: Replaced): void {
  for (const [node, { original, written }] of replaced.writes) {
    if (node.data === written) node.data = original;
  }
  replaced.writes.clear();
}
