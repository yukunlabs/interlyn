/**
 * Renders translations next to the original text.
 *
 * - The translation goes into an `<interlyn-tr>` appended INSIDE the original block (so the
 *   parent's child count, flex/grid layout and `p + p` selectors are untouched, and the
 *   translation inherits the block's font/color), or right after a mixed-content run.
 * - Model output is parsed only by core/serializer. Text is created
 *   with createTextNode; formatting is rebuilt from clones of the ORIGINAL elements, so a
 *   translation can never introduce an element or attribute that was not already on the page.
 * - Layout guard: translations are rendered in batches; boxes (the block and a few ancestors)
 *   that fitted their content before and overflow after insertion mean we broke the layout —
 *   such a translation is retried on the same line, then withdrawn. Two or three layout passes
 *   per batch, never one per segment.
 */

import { parseTranslation, toPlainText, type OutputNode } from '../core/serializer';
import { DEFAULT_TARGET } from '../core/languages';
import { TRANSLATION_TAG } from '../shared/inline-style';
import type { Placeholders, SegmentKind } from '../shared/types';
import { isFormula } from './classifier';
import type { SegmentAnchor } from './extractor';

export interface RenderTarget {
  anchor: SegmentAnchor;
  kind: SegmentKind;
  placeholders: Placeholders;
  refElements: Record<string, Element>;
}

export type Layout = 'block' | 'inline';
export type LayoutDecision =
  { layout: Layout; reason?: string } | { layout: 'skip'; reason: string };

export type GetStyle = (element: Element) => CSSStyleDeclaration | null;

const defaultGetStyle: GetStyle = (element) =>
  element.ownerDocument.defaultView?.getComputedStyle(element) ?? null;

/** Ancestors (besides the block itself) checked for overflow caused by a translation. */
const GUARD_DEPTH = 10;
/** Pictures taller than this are not duplicated into the translation. */
const MAX_CLONED_PICTURE_HEIGHT = 48;
/** Interactive / embedded elements are never duplicated into a translation. */
const NEVER_CLONED = new Set([
  'input',
  'textarea',
  'select',
  'button',
  'iframe',
  'video',
  'audio',
  'canvas',
  'object',
  'embed',
  'progress',
  'meter',
]);

function layoutBox(anchor: SegmentAnchor): Element | null {
  if (anchor.kind === 'element') return anchor.element;
  const parent = anchor.parent;
  return parent.nodeType === Node.ELEMENT_NODE ? (parent as Element) : null;
}

const clips = (style: CSSStyleDeclaration) =>
  [style.overflowX, style.overflowY, style.overflow].some((v) => v === 'hidden' || v === 'clip');

/** Choose an initial layout using computed styles. */
function decideLayout(target: RenderTarget, getStyle: GetStyle = defaultGetStyle): LayoutDecision {
  const box = layoutBox(target.anchor);
  const style = box ? getStyle(box) : null;
  if (!style) return { layout: target.kind === 'short' ? 'inline' : 'block' };

  const lineClamp = style.getPropertyValue('-webkit-line-clamp');
  if (lineClamp && lineClamp !== 'none') return { layout: 'skip', reason: 'line_clamp' };
  if (target.kind === 'short') return { layout: 'inline' };
  if (style.whiteSpace === 'nowrap' || style.whiteSpace === 'pre')
    return { layout: 'inline', reason: 'nowrap' };
  if (style.position === 'absolute' || style.position === 'fixed')
    return { layout: 'inline', reason: 'positioned' };
  if (/(^|-)(flex|grid)$/.test(style.display)) return { layout: 'inline', reason: 'flex_or_grid' };
  return { layout: 'block' };
}

/** An image or a drawing. Code and formulas are part of the sentence, however tall they are. */
const isPicture = (element: Element) =>
  element.localName === 'svg' || (!element.textContent?.trim() && !isFormula(element));

/**
 * A copy of something the translation keeps as it is: inline code, a name, a small icon. Form
 * controls and embeds are left out, also inside it, and nothing in it can be edited (a second
 * textarea or video in the page would be wrong, not just ugly). Null: nothing to show.
 */
function copyOfKept(original: Element): Element | null {
  if (NEVER_CLONED.has(original.localName)) return null;
  if (isPicture(original) && original.getBoundingClientRect().height > MAX_CLONED_PICTURE_HEIGHT)
    return null;
  const copy = original.cloneNode(true) as Element;
  for (const element of [copy, ...copy.querySelectorAll('*')]) {
    if (NEVER_CLONED.has(element.localName)) element.remove();
    element.removeAttribute('id');
    element.removeAttribute('contenteditable');
  }
  return copy;
}

interface BuildContext {
  doc: Document;
  target: RenderTarget;
  getStyle: GetStyle;
}

function buildNodes(ctx: BuildContext, nodes: OutputNode[], into: Node) {
  for (const node of nodes) {
    if (node.type === 'text') {
      into.appendChild(ctx.doc.createTextNode(node.text));
      continue;
    }
    const original = ctx.target.refElements[node.id];
    if (!original) continue; // parseTranslation guarantees ids exist; defensive only

    if (node.type === 'void') {
      const copy = copyOfKept(original);
      if (copy) into.appendChild(copy);
      continue;
    }

    // A pair shell is copied only for plain inline formatting (links, bold, …). A "boxed"
    // element (inline-block button-like link, badge) would appear as a second button: unwrap.
    // Unknown display (no computed style available) counts as plain inline.
    const display = ctx.getStyle(original)?.display || 'inline';
    if (display !== 'inline' || NEVER_CLONED.has(original.localName)) {
      buildNodes(ctx, node.children, into);
      continue;
    }
    const shell = original.cloneNode(false) as Element;
    shell.removeAttribute('id');
    buildNodes(ctx, node.children, shell);
    into.appendChild(shell);
  }
}

export interface Rendered {
  node: Element;
  layout: Layout;
  /** Placeholders were invalid: rendered as plain text, formatting lost. */
  fallback: boolean;
}

/** Builds the `<interlyn-tr>` element for a translation (not inserted; reads layout only). */
export function buildTranslation(
  doc: Document,
  target: RenderTarget,
  translated: string,
  layout: Layout,
  getStyle: GetStyle = defaultGetStyle,
  lang = DEFAULT_TARGET,
): Rendered {
  const node = doc.createElement(TRANSLATION_TAG);
  node.setAttribute('translate', 'no'); // keep browser/other translators off our output
  node.setAttribute('lang', lang); // the right fonts (e.g. CJK) and hyphenation
  node.setAttribute('data-interlyn-layout', layout);

  const parsed = parseTranslation(translated, target.placeholders);
  if (parsed.ok) {
    buildNodes({ doc, target, getStyle }, parsed.nodes, node);
  } else {
    node.setAttribute('data-interlyn-fallback', parsed.error);
    node.appendChild(doc.createTextNode(toPlainText(translated)));
  }
  return { node, layout, fallback: !parsed.ok };
}

function insert(target: RenderTarget, node: Element) {
  const anchor = target.anchor;
  if (anchor.kind === 'element') {
    anchor.element.appendChild(node);
  } else {
    const last = anchor.nodes[anchor.nodes.length - 1]!;
    anchor.parent.insertBefore(node, last.nextSibling);
  }
}

function guardChain(target: RenderTarget, boundary?: (element: Element) => boolean): Element[] {
  const chain: Element[] = [];
  let current: Element | null = layoutBox(target.anchor);
  while (current && chain.length <= GUARD_DEPTH) {
    const tag = current.localName;
    if (tag === 'body' || tag === 'html' || boundary?.(current)) break;
    chain.push(current);
    current = current.parentElement;
  }
  return chain;
}

function isHorizontalRow(element: Element, getStyle: GetStyle): boolean {
  const style = getStyle(element);
  if (!style || !/(^|-)flex$/.test(style.display)) return false;
  if (style.flexDirection !== 'row' && style.flexDirection !== 'row-reverse') return false;
  return element.childElementCount >= 2;
}

interface Fit {
  x: boolean;
  y: boolean;
}

/** Content fits the box. Inline boxes (clientWidth 0) never "fit" and are thus never judged. */
function measureFit(element: Element): Fit {
  return {
    x: element.clientWidth > 0 && element.scrollWidth <= element.clientWidth + 1,
    y: element.clientHeight > 0 && element.scrollHeight <= element.clientHeight + 1,
  };
}

const broke = (before: Fit, after: Fit) => (before.x && !after.x) || (before.y && !after.y);

export interface RenderRequest {
  target: RenderTarget;
  translated: string;
}

export type RenderOutcome = { rendered: Rendered } | { rendered: null; reason: string };

/** Renders a batch of translations with the layout guard (see file header). */
export function renderBatch(
  requests: readonly RenderRequest[],
  options: {
    getStyle?: GetStyle;
    lang?: string;
    layoutBoundary?: (element: Element) => boolean;
  } = {},
): RenderOutcome[] {
  const getStyle = options.getStyle ?? defaultGetStyle;
  const outcomes: RenderOutcome[] = requests.map(() => ({ rendered: null, reason: 'pending' }));

  interface Work {
    index: number;
    request: RenderRequest;
    doc: Document;
    chain: Element[];
    rendered: Rendered;
  }

  // Phase 1 (reads): decisions, baseline fit, translation nodes (image sizes are read here).
  const before = new Map<Element, Fit>();
  const rowHeights = new Map<Element, number>();
  const planned: Array<{
    index: number;
    request: RenderRequest;
    doc: Document;
    layout: Layout;
    chain: Element[];
  }> = [];
  requests.forEach((request, index) => {
    const box = layoutBox(request.target.anchor);
    const doc =
      box?.ownerDocument ??
      (request.target.anchor.kind === 'run' ? request.target.anchor.parent.ownerDocument : null);
    if (!doc) {
      outcomes[index] = { rendered: null, reason: 'detached' };
      return;
    }
    const decision = decideLayout(request.target, getStyle);
    if (decision.layout === 'skip') {
      outcomes[index] = { rendered: null, reason: decision.reason };
      return;
    }
    const chain = guardChain(request.target, options.layoutBoundary);
    for (const element of chain) if (!before.has(element)) before.set(element, measureFit(element));
    // Text already truncated by its own box (ellipsis etc.): a translation would be invisible.
    const boxStyle = box ? getStyle(box) : null;
    const boxFit = box ? before.get(box) : undefined;
    if (boxStyle && clips(boxStyle) && boxFit && !boxFit.x) {
      outcomes[index] = { rendered: null, reason: 'clipped_box' };
      return;
    }
    planned.push({ index, request, doc, layout: decision.layout, chain });
    // A same-line translation inside a horizontal flex row of several items (toolbar, tab
    // strip, chip list) must not make that row taller: record the row's height. Vertical
    // stacks and grid page layouts are deliberately excluded — content there grows normally.
    const parent = box?.parentElement;
    if (
      decision.layout === 'inline' &&
      parent &&
      !rowHeights.has(parent) &&
      isHorizontalRow(parent, getStyle)
    ) {
      rowHeights.set(parent, parent.getBoundingClientRect().height);
    }
  });
  const works: Work[] = planned.map((p) => ({
    index: p.index,
    request: p.request,
    doc: p.doc,
    chain: p.chain,
    rendered: buildTranslation(
      p.doc,
      p.request.target,
      p.request.translated,
      p.layout,
      getStyle,
      options.lang,
    ),
  }));

  // Phase 2 (writes): insert everything.
  for (const work of works) insert(work.request.target, work.rendered.node);

  // Phases 3+ (read, then write): find boxes that used to fit and now overflow, and blame only
  // the translations that actually stick out of them — a sidebar label overflowing a page grid
  // must not take down every paragraph inside that grid. Culprits retry on the same line, then
  // are withdrawn. Bounded rounds; if a box still overflows, everything under it is withdrawn.
  const active = new Set(works);
  const withdraw = (work: Work) => {
    work.rendered.node.remove();
    active.delete(work);
    outcomes[work.index] = { rendered: null, reason: 'overflow' };
  };
  const brokenBoxes = () => {
    const broken = new Map<Element, Fit>();
    const checked = new Set<Element>();
    for (const work of active) {
      for (const element of work.chain) {
        if (checked.has(element)) continue;
        checked.add(element);
        const after = measureFit(element);
        if (broke(before.get(element)!, after)) broken.set(element, after);
      }
    }
    return broken;
  };
  const sticksOut = (work: Work, box: Element, fit: Fit) => {
    const limit = box.getBoundingClientRect();
    const own = layoutBox(work.request.target.anchor);
    return [work.rendered.node, own].some((el) => {
      if (!el || el === box) return false;
      const r = el.getBoundingClientRect();
      const outX = !fit.x && (r.right > limit.right + 1 || r.left < limit.left - 1);
      const outY = !fit.y && r.bottom > limit.bottom + 1;
      return outX || outY;
    });
  };

  for (let round = 0; round < 3; round++) {
    const broken = brokenBoxes();
    if (broken.size === 0) break;
    const involved = [...active].filter((work) => work.chain.some((el) => broken.has(el)));
    let culprits = involved.filter((work) =>
      work.chain.some((el) => broken.has(el) && sticksOut(work, el, broken.get(el)!)),
    );
    if (culprits.length === 0) culprits = involved; // cannot tell who: blame everyone involved
    for (const work of culprits) {
      if (work.rendered.layout === 'block') {
        // Same node, same place, on the same line now: no rebuild (and no extra style reads).
        work.rendered.node.setAttribute('data-interlyn-layout', 'inline');
        work.rendered = { ...work.rendered, layout: 'inline' };
      } else {
        withdraw(work);
      }
    }
  }
  const stillBroken = brokenBoxes();
  for (const work of [...active]) {
    if (work.chain.some((el) => stillBroken.has(el))) withdraw(work);
  }
  // Rows (flex/grid containers) that grew because of same-line translations: withdraw those.
  const grownRows = new Set(
    [...rowHeights]
      .filter(([row, height]) => row.getBoundingClientRect().height > height + 2)
      .map(([row]) => row),
  );
  for (const work of [...active]) {
    const parent = layoutBox(work.request.target.anchor)?.parentElement;
    if (work.rendered.layout === 'inline' && parent && grownRows.has(parent)) withdraw(work);
  }
  for (const work of active) outcomes[work.index] = { rendered: work.rendered };
  return outcomes;
}

/**
 * Attach a retry button with the reason the paragraph could not be translated.
 */
export function renderFailure(target: RenderTarget, reason: string): Rendered {
  const doc = (target.anchor.kind === 'run' ? target.anchor.nodes[0] : target.anchor.element)
    ?.ownerDocument;
  if (!doc) throw new Error('detached segment');
  const node = doc.createElement(TRANSLATION_TAG);
  node.setAttribute('translate', 'no');
  node.setAttribute('data-interlyn-failed', '');
  node.setAttribute('lang', 'en');
  node.setAttribute('role', 'button');
  node.setAttribute('tabindex', '0');
  node.setAttribute('title', `${reason}. Click to retry.`);
  node.textContent = 'Retry';
  insert(target, node);
  return { node, layout: 'inline', fallback: false };
}

/** Takes one rendered translation (or failure badge) off the page. */
export function removeTranslation(rendered: Rendered): void {
  rendered.node.remove();
}

/** Removes every translation element under `root` (including open shadow roots). */
export function removeAllTranslations(
  root: Document | ShadowRoot | Element,
  includeShadowRoots = true,
): number {
  let removed = 0;
  for (const node of root.querySelectorAll(TRANSLATION_TAG)) {
    node.remove();
    removed += 1;
  }
  if (includeShadowRoots)
    for (const host of root.querySelectorAll('*'))
      if (host.shadowRoot) removed += removeAllTranslations(host.shadowRoot);
  return removed;
}
