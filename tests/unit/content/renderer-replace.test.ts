import { describe, expect, it } from 'vitest';

import { createSegmentIdAllocator, sourceKey } from '../../../src/core/segment-id';
import { extractSegments } from '../../../src/content/extractor';
import {
  applyReplacement,
  replacementState,
  restoreReplacement,
} from '../../../src/content/renderer-replace';
import { loadHtml } from '../helpers/dom';

function setup(html: string) {
  const doc = loadHtml(html);
  const [segment] = extractSegments(doc, { ids: createSegmentIdAllocator(), key: sourceKey });
  const p = doc.querySelector('p')!;
  return { doc, segment: segment!, p, before: new XMLSerializer().serializeToString(p) };
}

/** Every node of the paragraph, so we can prove nothing was added, removed or moved. */
const nodesOf = (root: Node) => {
  const out: Node[] = [];
  const walk = (n: Node) => {
    out.push(n);
    n.childNodes.forEach(walk);
  };
  walk(root);
  return out;
};

describe('replace renderer', () => {
  it('writes the translation into the existing text nodes only, and restores exactly', () => {
    const { segment, p, before } = setup(
      '<p>See <a href="/docs">the docs</a> and run <code>npm i</code> first.</p>',
    );
    const nodes = nodesOf(p);
    const replaced = applyReplacement(segment, 'Read <g1>the manual</g1> and run <x1/> first.');

    expect(p.textContent).toBe('Read the manual and run npm i first.');
    expect(p.querySelector('a')!.textContent).toBe('the manual'); // link text stays in the link
    expect(nodesOf(p)).toEqual(nodes); // same nodes, same order
    expect(replaced.fallback).toBe(false);
    expect(replacementState(replaced)).toBe('intact');

    restoreReplacement(replaced);
    expect(new XMLSerializer().serializeToString(p)).toBe(before);
  });

  it('keeps reading order when the model moves an element: in-order ones keep formatting', () => {
    const { segment, p } = setup('<p>Read <a href="/g">the guide</a> by <b>Ann</b>.</p>');
    const nodes = nodesOf(p);
    applyReplacement(segment, 'See what <g2>Anna</g2> wrote in <g1>the manual</g1>.');

    expect(p.textContent).toBe('See what Anna wrote in the manual.');
    expect(nodesOf(p)).toEqual(nodes);
    // One of the two kept its element; the other's words were folded into the plain text.
    const a = p.querySelector('a')!.textContent;
    const b = p.querySelector('b')!.textContent;
    expect([a, b].sort()).toEqual(['', a === '' ? 'Anna' : 'the manual'].sort());
  });

  it.each([
    [
      'lines made only of styled runs (Feishu / Lark Docs)',
      '<p><span class="a">The cat</span><span class="b"> in the hat</span></p>',
      '<g2>帽子里的</g2><g1>猫</g1>',
      '帽子里的猫',
    ],
    [
      'words before and after the only elements',
      '<p><strong>Hello</strong> <em>world</em></p>',
      '关于<g1>你好</g1>和<g2>世界</g2>。',
      '关于你好和世界。',
    ],
    [
      'a link holding all the text',
      '<p><a href="/docs">See docs</a></p>',
      '查看<g1>文档</g1>',
      '查看文档',
    ],
    [
      'only an inline code kept in place',
      '<p><span class="a">Note</span><code>x</code></p>',
      '<x1/><g1>注意</g1>',
      '注意x',
    ],
  ])('keeps every word when a gap has no text node of its own: %s', (_label, html, out, text) => {
    const { segment, p } = setup(html);
    const nodes = nodesOf(p);
    const replaced = applyReplacement(segment, out);
    expect(replaced.fallback).toBe(false);
    expect(p.textContent).toBe(text);
    expect(nodesOf(p)).toEqual(nodes);
  });

  it('falls back to plain text when placeholders are broken', () => {
    const { segment, p } = setup('<p>See <a href="/docs">the docs</a> now.</p>');
    const replaced = applyReplacement(segment, 'Read the manual.'); // <g1> missing
    expect(replaced.fallback).toBe(true);
    expect(p.textContent).toBe('Read the manual.');
  });

  it('notices an edit of text the translation had left as it was', () => {
    const { segment, p } = setup('<p>Released by <b>Interlyn 2</b> today in the morning.</p>');
    const replaced = applyReplacement(segment, 'Published by <g1>Interlyn 2</g1> this morning.');
    expect(replacementState(replaced)).toBe('intact');
    (p.querySelector('b')!.firstChild as Text).data = 'Interlyn 3';
    expect(replacementState(replaced)).toBe('changed');
  });

  it('tells a framework reset (original text back) from a real change', () => {
    const { segment, p } = setup('<p>Hello <em>big</em> world.</p>');
    const replaced = applyReplacement(segment, 'Greetings, <g1>wide</g1> world.');
    const text = p.firstChild as Text;

    text.data = 'Hello '; // a re-render wrote the original back
    expect(replacementState(replaced)).toBe('reset');
    text.data = 'Goodbye '; // the page really changed
    expect(replacementState(replaced)).toBe('changed');
    restoreReplacement(replaced); // leaves the page's new text alone
    expect(text.data).toBe('Goodbye ');
    expect(p.querySelector('em')!.textContent).toBe('big');
  });
});
