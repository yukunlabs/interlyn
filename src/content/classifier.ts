/**
 * DOM classification for segment extraction: what to skip entirely, what is
 * a block boundary, and how an inline element serializes.
 */

import { inlineRole, type InlineRole } from '../core/serializer';
import { TRANSLATION_TAG } from '../shared/inline-style';

/** Never descended into, never translated (as blocks). */
const SKIP_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'svg',
  'canvas',
  'math',
  'pre',
  'textarea',
  'input',
  'select',
  'option',
  'iframe',
  'object',
  'embed',
  'video',
  'audio',
  'head',
  'title',
  'meta',
  'link',
  TRANSLATION_TAG,
]);

/** Dropped when met inside inline content (not rendered / not ours to translate). */
const INLINE_DROP_TAGS = new Set(['script', 'style', 'noscript', 'template', TRANSLATION_TAG]);

/** These elements always start a segment, regardless of their CSS display. */
const CANDIDATE_TAGS = new Set([
  'p',
  'li',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'dd',
  'dt',
  'td',
  'th',
  'figcaption',
  'caption',
  'summary',
  'label',
  'button',
  'legend',
]);

/** Structural containers: boundaries whatever their CSS display. */
const STRUCTURAL_TAGS = new Set([
  'html',
  'body',
  'div',
  'section',
  'article',
  'aside',
  'nav',
  'header',
  'footer',
  'main',
  'ul',
  'ol',
  'dl',
  'menu',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'form',
  'fieldset',
  'figure',
  'details',
  'dialog',
  'address',
  'hgroup',
  'search',
  'center',
  'hr',
]);

const BOUNDARY_SELECTOR = [...CANDIDATE_TAGS, ...STRUCTURAL_TAGS, 'pre'].join(',');

const INLINE_DISPLAYS = new Set([
  'inline',
  'inline-block',
  'inline-flex',
  'inline-grid',
  'contents',
  'ruby',
  'none',
  '',
]);

const MATH_CLASSES = [
  'katex',
  'katex-display',
  'MathJax',
  'MathJax_Display',
  'MathJax_SVG',
  'mjx-chtml',
];

export type GetDisplay = (element: Element) => string;

export const tagOf = (element: Element) => element.localName.toLowerCase();

/** Enumerated attribute values are ASCII case-insensitive (`translate="NO"`). */
const attributeOf = (element: Element, name: string) =>
  element.getAttribute(name)?.toLowerCase() ?? null;

/** Values that make an element editable; any other value (`false`, `inherit`, …) does not. */
const EDITABLE_VALUES = new Set(['', 'true', 'plaintext-only']);

export function isContentEditable(element: Element): boolean {
  const value = attributeOf(element, 'contenteditable');
  return value !== null && EDITABLE_VALUES.has(value);
}

/**
 * Wrappers whose opt-out only keeps browser translators from rewriting an editor's DOM.
 * - `editor-kit-container`: Feishu / Lark Docs (any domain, including private deployments).
 */
const EDITOR_GUARD_CLASSES = ['editor-kit-container'];

/**
 * An opt-out that declines browser translation for a whole surface rather than marking content:
 * the page itself, or a document editor guarding its DOM. The reader asked Interlyn to translate
 * this page, so it does not apply. Opt-outs inside it (names, code, formulas) still do.
 */
function guardsWholeSurface(element: Element): boolean {
  const tag = tagOf(element);
  return (
    tag === 'html' ||
    tag === 'body' ||
    EDITOR_GUARD_CLASSES.some((name) => element.classList.contains(name))
  );
}

/** `translate="no"`, `.notranslate`, KaTeX/MathJax: keep untouched. */
function isNoTranslate(element: Element): boolean {
  const list = element.classList;
  if (attributeOf(element, 'translate') === 'no' || list.contains('notranslate'))
    return !guardsWholeSurface(element);
  return isFormula(element);
}

/** A typeset formula (MathML, KaTeX, MathJax). It may hold no text of its own. */
export function isFormula(element: Element): boolean {
  const tag = tagOf(element);
  return (
    tag === 'math' ||
    tag === 'mjx-container' ||
    MATH_CLASSES.some((name) => element.classList.contains(name))
  );
}

/** Subtree is never translated. */
export function isSkipped(element: Element, allowFrame = false): boolean {
  const tag = tagOf(element);
  return (
    (SKIP_TAGS.has(tag) && !(allowFrame && tag === 'iframe')) ||
    isContentEditable(element) ||
    isNoTranslate(element)
  );
}

/** The element starts a new segment rather than being part of surrounding inline text. */
export function isBoundary(element: Element, getDisplay: GetDisplay): boolean {
  const tag = tagOf(element);
  if (tag === TRANSLATION_TAG) return false; // our own output is never part of the page's text
  if (CANDIDATE_TAGS.has(tag) || STRUCTURAL_TAGS.has(tag) || tag === 'pre') return true;
  if (element.shadowRoot) return true; // web component: its shadow tree is walked separately
  const inlineLevel = INLINE_DISPLAYS.has(getDisplay(element));
  // Skipped tags split the text only when block-level (a block <video>); an icon <svg> or an
  // <input> inside a sentence stays an inline void.
  if (SKIP_TAGS.has(tag)) return !inlineLevel;
  if (!inlineLevel) return true;
  // An inline element wrapping block content (e.g. <a> around a card) is a container.
  return element.querySelector(BOUNDARY_SELECTOR) !== null;
}

const CODE_TAGS = new Set(['code', 'kbd', 'samp']);

/** Block-level `code` (a code listing styled as a block) is never translated. */
export function isBlockCode(element: Element, getDisplay: GetDisplay): boolean {
  return CODE_TAGS.has(tagOf(element)) && !INLINE_DISPLAYS.has(getDisplay(element));
}

export function shouldDropInline(element: Element): boolean {
  return INLINE_DROP_TAGS.has(tagOf(element)) || isHidden(element);
}

/**
 * Not visible to the reader: `hidden`, display:none, visibility:hidden, or a screen-reader-only
 * 1px box. Such text (tooltips, a11y labels) must not show up inside a visible translation.
 */
export function isHidden(element: Element): boolean {
  if (element.hasAttribute('hidden')) return true;
  const view = element.ownerDocument.defaultView;
  const style = view?.getComputedStyle(element);
  if (!style) return false;
  if (style.display === 'none' || style.visibility === 'hidden') return true;
  if (style.position === 'absolute' || style.position === 'fixed') {
    const rect = element.getBoundingClientRect();
    return rect.width <= 1 || rect.height <= 1;
  }
  return false;
}

export function inlineRoleOf(element: Element): InlineRole {
  return inlineRole({
    tagName: tagOf(element),
    hasAttributes: element.attributes.length > 0,
    noTranslate: isNoTranslate(element) || isContentEditable(element),
  });
}

/** Display from computed style, falling back to the tag's default when unavailable. */
export function computedDisplay(element: Element): string {
  const view = element.ownerDocument.defaultView;
  const display = view?.getComputedStyle(element).display ?? '';
  if (display) return display;
  const tag = tagOf(element);
  return CANDIDATE_TAGS.has(tag) || STRUCTURAL_TAGS.has(tag) ? 'block' : 'inline';
}
