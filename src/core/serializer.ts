/**
 * Serializes page text and validates model output against the original placeholder table.
 *
 * Pure logic: works on a plain-data inline tree that the content script builds from the DOM,
 * so it never touches DOM globals.
 *
 *   DOM:         See <a href="/docs">the docs</a> and run <code>npm i</code> first.
 *   serialized:  See <g1>the docs</g1> and run <x1/> first.
 *   parsed:      text, link containing “the docs”, text, code placeholder, text
 *
 * Escaping: `&`, `<`, `>` in page text are written as `&amp;`, `&lt;`, `&gt;`, so page text can
 * never be mistaken for a placeholder. The parser decodes exactly those three entities.
 */

import type { PlaceholderInfo, Placeholders } from '../shared/types';

// ─── Inline tree (built by src/content/extractor.ts) ────────────────────────

/** pair → `<gN>…</gN>` (translated); void → `<xN/>` (kept as-is); transparent → unwrapped. */
export type InlineRole = 'pair' | 'void' | 'transparent';

export type InlineNode =
  | { type: 'text'; text: string }
  | {
      type: 'element';
      /** Index into the caller's element table; lets the renderer find the original element. */
      ref: number;
      tagName: string;
      role: InlineRole;
      children: InlineNode[];
    };

/** Never translated, never sent to the model: replaced by a `<xN/>` placeholder. */
const VOID_TAGS = new Set([
  'code',
  'kbd',
  'samp',
  'var',
  'tt',
  'img',
  'picture',
  'svg',
  'math',
  'br',
  'video',
  'audio',
  'canvas',
  'iframe',
  'object',
  'embed',
  'input',
  'select',
  'textarea',
  'meter',
  'progress',
]);

/** Dropped without a placeholder (no visible content of their own). */
const DROPPED_TAGS = new Set(['wbr']);

export interface InlineElementInfo {
  tagName: string;
  /** Element carries attributes (class/style/…); a bare `<span>` is just unwrapped. */
  hasAttributes: boolean;
  /** `translate="no"`, `.notranslate`, KaTeX/MathJax containers, … */
  noTranslate: boolean;
}

export function inlineRole(info: InlineElementInfo): InlineRole {
  const tag = info.tagName.toLowerCase();
  if (DROPPED_TAGS.has(tag)) return 'transparent';
  if (info.noTranslate || VOID_TAGS.has(tag)) return 'void';
  if (tag === 'span' && !info.hasAttributes) return 'transparent';
  return 'pair';
}

// ─── Serialization ──────────────────────────────────────────────────────────

export interface Serialized {
  source: string;
  placeholders: Placeholders;
  /** placeholder id → element ref */
  refs: Record<string, number>;
  /** Visible text (tags removed, entities decoded, whitespace normalized). */
  text: string;
  /** A `<br>` occurs inside the segment. */
  hasLineBreak: boolean;
}

/** Collapsible HTML whitespace. NBSP (U+00A0) is deliberately NOT included: it keeps its meaning. */
const COLLAPSIBLE = /[ \t\n\r\f]+/g;
/**
 * Zero-width characters. An element holding only these has no text to translate: Feishu / Lark
 * Docs end every line with a span holding a zero-width space, which a model would silently drop.
 * (An alternation: U+200D is a joiner, which does not belong in a character class.)
 */
const ZERO_WIDTH = /\u200B|\u200C|\u200D|\u2060|\uFEFF/g;
/**
 * The zero-width ones that only hint at line breaks (space, word joiner, BOM): left out of the
 * source. Joiners stay: they shape emoji sequences and scripts such as Persian.
 */
const BREAK_HINTS = /[\u200B\u2060\uFEFF]/g;

export function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function decodeEntities(text: string): string {
  return text.replace(/&(lt|gt|amp);/g, (_m, name: string) =>
    name === 'lt' ? '<' : name === 'gt' ? '>' : '&',
  );
}

function hasText(node: InlineNode): boolean {
  if (node.type === 'text')
    return node.text.replace(COLLAPSIBLE, '').replace(ZERO_WIDTH, '') !== '';
  if (node.role === 'void') return false;
  return node.children.some(hasText);
}

function hasElement(node: InlineNode): boolean {
  return node.type === 'element' && (node.role === 'void' || node.children.some(hasElement));
}

export function serialize(nodes: readonly InlineNode[]): Serialized {
  const placeholders: Placeholders = {};
  const refs: Record<string, number> = {};
  let pairCount = 0;
  let voidCount = 0;
  let hasLineBreak = false;

  // Output is a list of parts so leading/trailing whitespace can be trimmed across tags.
  type Part = { kind: 'text' | 'tag'; value: string; lineBreak?: boolean };
  const parts: Part[] = [];
  // Whitespace state machine: like HTML rendering, a run of collapsible whitespace becomes one
  // space even across element boundaries; leading/trailing whitespace of the segment is dropped.
  let pendingSpace = false;
  let lastWasSpace = true; // true at the start → leading whitespace is trimmed

  const pushText = (raw: string) => {
    const collapsed = raw.replace(BREAK_HINTS, '').replace(COLLAPSIBLE, ' ');
    for (const piece of collapsed.split(/( )/)) {
      if (piece === '') continue;
      if (piece === ' ') {
        if (!lastWasSpace) pendingSpace = true;
        continue;
      }
      parts.push({ kind: 'text', value: (pendingSpace ? ' ' : '') + piece });
      pendingSpace = false;
      lastWasSpace = false;
    }
  };
  const pushTag = (value: string, opts: { lineBreak?: boolean } = {}) => {
    // A pending space is emitted before an opening/void tag, but moved after a closing tag
    // ("<g1>the docs </g1>and" → "<g1>the docs</g1> and"): same rendering, cleaner source.
    if (pendingSpace && !value.startsWith('</')) {
      parts.push({ kind: 'text', value: ' ' });
      pendingSpace = false;
      lastWasSpace = true;
    }
    parts.push({ kind: 'tag', value, ...opts });
    // A void renders content of its own (inline code, an image…), so a following space counts;
    // after a line break, leading whitespace collapses away as in HTML.
    if (value.endsWith('/>')) lastWasSpace = opts.lineBreak === true;
  };

  const register = (kind: PlaceholderInfo['kind'], tagName: string, ref: number) => {
    const id = kind === 'pair' ? `g${++pairCount}` : `x${++voidCount}`;
    placeholders[id] = { kind, tagName };
    refs[id] = ref;
    return id;
  };

  const visit = (node: InlineNode) => {
    if (node.type === 'text') {
      pushText(node.text);
      return;
    }
    if (node.role === 'transparent') {
      node.children.forEach(visit);
      return;
    }
    if (node.role === 'void' || !hasText(node)) {
      // A pair element without text (e.g. a link around an image) is kept whole, like a void.
      if (node.role === 'pair' && !hasElement(node)) return; // empty element: nothing to keep
      const isBr = node.tagName.toLowerCase() === 'br';
      if (isBr) hasLineBreak = true;
      const id = register('void', node.tagName.toLowerCase(), node.ref);
      pushTag(`<${id}/>`, { lineBreak: isBr });
      return;
    }
    const id = register('pair', node.tagName.toLowerCase(), node.ref);
    pushTag(`<${id}>`);
    node.children.forEach(visit);
    pushTag(`</${id}>`);
  };
  nodes.forEach(visit);

  // Pending trailing space is simply dropped (trim end); a space queued before a closing tag
  // stays outside it, which renders identically.
  let source = '';
  let text = '';
  for (const part of parts) {
    if (part.kind === 'text') {
      source += escapeText(part.value);
      text += part.value;
    } else {
      source += part.value;
      if (part.lineBreak) text += ' '; // the words around a line break are separate words
    }
  }
  // Voids leave gaps in the visible text ("run <x1/> first" → "run  first"): collapse them.
  return { source, placeholders, refs, text: text.replace(/ {2,}/g, ' ').trim(), hasLineBreak };
}

// ─── Parsing untrusted translations ─────────────────────────────────────────

export type OutputNode =
  | { type: 'text'; text: string }
  | { type: 'pair'; id: string; children: OutputNode[] }
  | { type: 'void'; id: string };

/** Canonical serialized form of validated output. In particular, text from independently
 * translated pieces cannot form a new tag or entity when those pieces are joined. */
export function serializeOutput(nodes: readonly OutputNode[]): string {
  return nodes
    .map((node) => {
      if (node.type === 'text') return escapeText(node.text);
      if (node.type === 'void') return `<${node.id}/>`;
      return `<${node.id}>${serializeOutput(node.children)}</${node.id}>`;
    })
    .join('');
}

export type ParseErrorCode =
  | 'foreign_html'
  | 'malformed_tag'
  | 'unknown_tag'
  | 'duplicate_tag'
  | 'missing_tag'
  | 'bad_nesting';

export type ParseResult =
  { ok: true; nodes: OutputNode[] } | { ok: false; error: ParseErrorCode; detail: string };

/** Anything that looks like markup: our placeholders, HTML tags, comments, doctypes. */
const MARKUP = /<\/?[A-Za-z!?][^<>]*>/g;
/** A whole reading paragraph may number more placeholders than fit in one wire payload. */
const PLACEHOLDER = /^<(\/?)([gx])(\d{1,10})\s*(\/?)>$/i;

/**
 * Parses a model translation into a tree, accepting ONLY the placeholders of this segment.
 * Rejects (never repairs) foreign HTML, unknown/duplicate/missing placeholders and bad nesting.
 */
export function parseTranslation(translated: string, placeholders: Placeholders): ParseResult {
  const root: OutputNode[] = [];
  const stack: Array<{ id: string; children: OutputNode[] }> = [];
  const seen = new Set<string>();
  const fail = (error: ParseErrorCode, detail: string): ParseResult => ({
    ok: false,
    error,
    detail,
  });
  const current = () => stack[stack.length - 1]?.children ?? root;
  const pushText = (raw: string) => {
    if (raw === '') return;
    const text = decodeEntities(raw);
    const siblings = current();
    const last = siblings[siblings.length - 1];
    if (last?.type === 'text') last.text += text;
    else siblings.push({ type: 'text', text });
  };

  let cursor = 0;
  for (const match of translated.matchAll(MARKUP)) {
    pushText(translated.slice(cursor, match.index));
    cursor = match.index + match[0].length;

    const tag = PLACEHOLDER.exec(match[0]);
    if (!tag) return fail('foreign_html', match[0].slice(0, 40));
    const [, closing, letter, digits, selfClosing] = tag;
    const id = `${letter!.toLowerCase()}${Number(digits)}`;
    const info = placeholders[id];
    if (!info) return fail('unknown_tag', id);

    if (info.kind === 'void') {
      if (closing) return fail('malformed_tag', match[0]);
      if (seen.has(id)) return fail('duplicate_tag', id);
      seen.add(id);
      current().push({ type: 'void', id });
      continue;
    }
    if (selfClosing) return fail('malformed_tag', match[0]);
    if (!closing) {
      if (seen.has(id)) return fail('duplicate_tag', id);
      seen.add(id);
      const node: OutputNode = { type: 'pair', id, children: [] };
      current().push(node);
      stack.push(node);
      continue;
    }
    const open = stack.pop();
    if (!open || open.id !== id) return fail('bad_nesting', `</${id}>`);
  }
  pushText(translated.slice(cursor));

  if (stack.length > 0) return fail('bad_nesting', `<${stack[stack.length - 1]!.id}> not closed`);
  for (const id of Object.keys(placeholders)) {
    if (!seen.has(id)) return fail('missing_tag', id);
  }
  return { ok: true, nodes: root };
}

/** The text a reader sees in serialized text; a void (code, line break, image) is a gap in it. */
export const visibleText = (serialized: string): string =>
  toPlainText(serialized.replace(/<x\d{1,10}\s*\/>/gi, ' '));

/** False for a translation made of nothing but placeholders, spaces and zero-width characters. */
export const hasVisibleText = (serialized: string): boolean =>
  visibleText(serialized).replace(ZERO_WIDTH, '').trim() !== '';

/** Plain text for the "lost formatting" fallback: our placeholders removed, entities decoded.
 * Anything else stays literal text (it is rendered with createTextNode, never parsed). */
export function toPlainText(translated: string): string {
  return decodeEntities(translated.replace(/<\/?[gx]\d{1,10}\s*\/?>/gi, ''))
    .replace(COLLAPSIBLE, ' ')
    .trim();
}
