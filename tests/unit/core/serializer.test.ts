// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  decodeEntities,
  escapeText,
  inlineRole,
  parseTranslation,
  serialize,
  toPlainText,
  type InlineNode,
} from '../../../src/core/serializer';

let nextRef = 0;
const t = (text: string): InlineNode => ({ type: 'text', text });
const el = (
  tagName: string,
  children: InlineNode[] = [],
  role = inlineRole({ tagName, hasAttributes: false, noTranslate: false }),
): InlineNode => ({ type: 'element', ref: nextRef++, tagName, role, children });

describe('inlineRole', () => {
  it.each([
    ['a', 'pair'],
    ['strong', 'pair'],
    ['em', 'pair'],
    ['abbr', 'pair'],
    ['code', 'void'],
    ['kbd', 'void'],
    ['img', 'void'],
    ['br', 'void'],
    ['svg', 'void'],
    ['math', 'void'],
    ['wbr', 'transparent'],
    ['span', 'transparent'],
  ])('%s → %s', (tagName, role) => {
    expect(inlineRole({ tagName, hasAttributes: false, noTranslate: false })).toBe(role);
  });

  it('keeps styled spans and turns no-translate elements into voids', () => {
    expect(inlineRole({ tagName: 'span', hasAttributes: true, noTranslate: false })).toBe('pair');
    expect(inlineRole({ tagName: 'a', hasAttributes: true, noTranslate: true })).toBe('void');
  });
});

describe('serialize', () => {
  it('serializes links and inline code as distinct placeholders', () => {
    const result = serialize([
      t('See '),
      el('a', [t('the docs')]),
      t(' and run '),
      el('code', [t('npm i')]),
      t(' first.'),
    ]);
    expect(result.source).toBe('See <g1>the docs</g1> and run <x1/> first.');
    expect(result.placeholders).toEqual({
      g1: { kind: 'pair', tagName: 'a' },
      x1: { kind: 'void', tagName: 'code' },
    });
    expect(result.text).toBe('See the docs and run first.');
    expect(result.hasLineBreak).toBe(false);
  });

  it('numbers nested pairs in document order and maps refs', () => {
    const link = el('a', [t('a '), el('strong', [t('bold')]), t(' link')]);
    const result = serialize([t('x '), link, t(' y')]);
    expect(result.source).toBe('x <g1>a <g2>bold</g2> link</g1> y');
    expect(result.refs.g1).toBe((link as { ref: number }).ref);
  });

  it('collapses whitespace across nodes, trims ends, keeps NBSP', () => {
    const result = serialize([t('\n   Hello   '), el('em', [t('  big  ')]), t('\t world !  \n')]);
    expect(result.source).toBe('Hello <g1>big</g1> world !');
  });

  it('marks line breaks and keeps them as voids', () => {
    const result = serialize([t('line one'), el('br'), t('line two')]);
    expect(result.text).toBe('line one line two');
    expect(serialize([t('foo'), el('br'), t('Bar'), el('br')]).text).toBe('foo Bar');
    expect(result.source).toBe('line one<x1/>line two');
    expect(result.hasLineBreak).toBe(true);
  });

  it('turns text-less pairs into voids and drops empty elements', () => {
    const result = serialize([t('logo: '), el('a', [el('img')]), el('a', []), t(' end')]);
    expect(result.source).toBe('logo: <x1/> end');
    expect(result.placeholders.x1).toEqual({ kind: 'void', tagName: 'a' });
  });

  it('drops elements holding only zero-width characters (Feishu line ends)', () => {
    const styled = (children: InlineNode[]) => el('span', children, 'pair');
    const result = serialize([
      styled([t('Teams')]),
      styled([t('\u200B')]),
      styled([t(' \u200C\u2060\uFEFF ')]),
    ]);
    expect(result.source).toBe('<g1>Teams</g1>');
    expect(Object.keys(result.placeholders)).toEqual(['g1']);
    expect(result.text).toBe('Teams');
  });

  it('leaves zero-width break hints out of the text, keeps joiners', () => {
    const result = serialize([t('Hello '), el('span', [t('\u200B')]), t('wor\u2060ld\uFEFF')]);
    expect(result.source).toBe('Hello world');
    expect(
      serialize([
        t('\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645 \ud83d\udc69\u200d\ud83d\udcbb'),
      ]).source,
    ).toBe('\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645 \ud83d\udc69\u200d\ud83d\udcbb');
  });

  it('unwraps transparent elements', () => {
    const result = serialize([el('span', [t('plain '), el('b', [t('bold')])])]);
    expect(result.source).toBe('plain <g1>bold</g1>');
  });

  it('escapes markup-like page text so it can never become a placeholder', () => {
    const result = serialize([t('Use <g1> & <script> literally')]);
    expect(result.source).toBe('Use &lt;g1&gt; &amp; &lt;script&gt; literally');
    expect(result.placeholders).toEqual({});
    expect(result.text).toBe('Use <g1> & <script> literally');
  });

  it('escape/decode round-trip', () => {
    const raw = 'a < b && c > d &lt;';
    expect(decodeEntities(escapeText(raw))).toBe(raw);
  });
});

describe('parseTranslation', () => {
  const ph = {
    g1: { kind: 'pair', tagName: 'a' },
    g2: { kind: 'pair', tagName: 'strong' },
    x1: { kind: 'void', tagName: 'code' },
  } as const;

  it('parses a valid translation into a tree', () => {
    const result = parseTranslation(
      '\u53c2\u89c1<g1>\u6587\u6863<g2>\u52a0\u7c97</g2></g1>\uff0c\u5e76\u5148\u8fd0\u884c<x1/>\u3002',
      ph,
    );
    expect(result).toEqual({
      ok: true,
      nodes: [
        { type: 'text', text: '\u53c2\u89c1' },
        {
          type: 'pair',
          id: 'g1',
          children: [
            { type: 'text', text: '\u6587\u6863' },
            { type: 'pair', id: 'g2', children: [{ type: 'text', text: '\u52a0\u7c97' }] },
          ],
        },
        { type: 'text', text: '\uff0c\u5e76\u5148\u8fd0\u884c' },
        { type: 'void', id: 'x1' },
        { type: 'text', text: '\u3002' },
      ],
    });
  });

  it('accepts reordered placeholders (Chinese word order) and decodes entities', () => {
    const result = parseTranslation('<x1/> \u5148\u4e8e <g2>b</g2> &amp; <g1>a</g1> &lt;3', ph);
    expect(result.ok).toBe(true);
    expect(toPlainText('<x1/> \u5148\u4e8e <g2>b</g2> &amp; <g1>a</g1> &lt;3')).toBe(
      '\u5148\u4e8e b & a <3',
    );
  });

  it('tolerates `<x1 />` and `<x1>` for voids', () => {
    expect(parseTranslation('<g1>a</g1><g2>b</g2> <x1 />', ph).ok).toBe(true);
    expect(parseTranslation('<g1>a</g1><g2>b</g2> <x1>', ph).ok).toBe(true);
  });

  it('keeps a stray "<" that is not markup as text', () => {
    const result = parseTranslation('<g1>a</g1><g2>b</g2><x1/> \u5f53 x < 3 \u65f6', ph);
    expect(result.ok).toBe(true);
  });

  it.each([
    ['missing pair', '<g1>a</g1> <x1/>', 'missing_tag'],
    ['missing void', '<g1>a</g1><g2>b</g2>', 'missing_tag'],
    ['extra unknown placeholder', '<g1>a</g1><g2>b</g2><x1/><g3>c</g3>', 'unknown_tag'],
    ['duplicated void', '<g1>a</g1><g2>b</g2><x1/><x1/>', 'duplicate_tag'],
    ['duplicated pair', '<g1>a</g1><g1>b</g1><g2>c</g2><x1/>', 'duplicate_tag'],
    ['crossed nesting', '<g1>a<g2>b</g1></g2><x1/>', 'bad_nesting'],
    ['unclosed pair', '<g1>a<g2>b</g2><x1/>', 'bad_nesting'],
    ['close without open', '</g1><g1>a<g2>b</g2><x1/>', 'bad_nesting'],
    ['self-closing pair', '<g1/><g2>b</g2><x1/>', 'malformed_tag'],
    ['closing void', '<g1>a</g1><g2>b</g2></x1>', 'malformed_tag'],
    ['kind mismatch', '<x2/><g1>a</g1><g2>b</g2><x1/>', 'unknown_tag'],
    ['script tag', '<g1>a</g1><g2>b</g2><x1/><script>alert(1)</script>', 'foreign_html'],
    ['img onerror', '<g1>a</g1><g2>b</g2><x1/><img src=x onerror=alert(1)>', 'foreign_html'],
    ['other html', '<g1>a</g1><b><g2>b</g2></b><x1/>', 'foreign_html'],
    ['html comment', '<g1>a</g1><g2>b</g2><x1/><!-- hi -->', 'foreign_html'],
    ['attribute on placeholder', '<g1 href="x">a</g1><g2>b</g2><x1/>', 'foreign_html'],
  ])('rejects %s', (_label, translated, error) => {
    const result = parseTranslation(translated, ph);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe(error);
  });

  it('round-trips: serialize → identity "translation" → parse', () => {
    const result = serialize([
      t('Read '),
      el('a', [t('the '), el('em', [t('fine')]), t(' manual')]),
      el('br'),
      t('then run '),
      el('kbd', [t('Ctrl')]),
      t(' & enjoy.'),
    ]);
    const parsed = parseTranslation(result.source, result.placeholders);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.nodes.map((n) => n.type)).toEqual([
        'text',
        'pair',
        'void',
        'text',
        'void',
        'text',
      ]);
      expect(parsed.nodes[5]).toEqual({ type: 'text', text: ' & enjoy.' });
    }
  });
});
