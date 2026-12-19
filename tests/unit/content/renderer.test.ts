import { describe, expect, it } from 'vitest';

import { createSegmentIdAllocator, sourceKey } from '../../../src/core/segment-id';
import { extractSegments, type ExtractedSegment } from '../../../src/content/extractor';
import {
  buildTranslation,
  removeAllTranslations,
  renderBatch,
  type GetStyle,
} from '../../../src/content/renderer-inline';
import { loadHtml } from '../helpers/dom';

function setup(html: string) {
  const doc = loadHtml(html);
  const segments = extractSegments(doc, { ids: createSegmentIdAllocator(), key: sourceKey });
  return { doc, segments };
}

const only = (segments: ExtractedSegment[]) => {
  expect(segments).toHaveLength(1);
  return segments[0]!;
};

/** Serializes a body for before/after comparisons (read-only use of the DOM). */
const snapshot = (doc: Document) => new XMLSerializer().serializeToString(doc.body);

describe('buildTranslation', () => {
  it('rebuilds formatting from clones of the original elements', () => {
    const { doc, segments } = setup(
      '<p>See <a href="/docs" id="docs-link" class="x">the docs</a> and run <code id="c">npm i</code> first, please.</p>',
    );
    const segment = only(segments);
    const { node, fallback } = buildTranslation(
      doc,
      segment,
      'Read <g1>the manual</g1> and run <x1/> first.',
      'block',
      undefined,
      'en',
    );

    expect(fallback).toBe(false);
    expect(node.localName).toBe('interlyn-tr');
    expect(node.getAttribute('translate')).toBe('no');
    expect(node.getAttribute('lang')).toBe('en');
    const link = node.querySelector('a')!;
    expect(link.getAttribute('href')).toBe('/docs');
    expect(link.getAttribute('class')).toBe('x');
    expect(link.hasAttribute('id')).toBe(false); // no duplicate ids in the page
    expect(link.textContent).toBe('the manual');
    const code = node.querySelector('code')!;
    expect(code.textContent).toBe('npm i');
    expect(code.hasAttribute('id')).toBe(false);
    expect(node.textContent).toBe('Read the manual and run npm i first.');
  });

  it('never turns model output into markup: invalid placeholders fall back to plain text', () => {
    const { doc, segments } = setup(
      '<p>Read <a href="/a">this guide</a> before you start working.</p>',
    );
    const segment = only(segments);
    const evil = 'Read <g1>the manual</g1><img src=x onerror="alert(1)"><script>alert(2)</script>';
    const { node, fallback } = buildTranslation(doc, segment, evil, 'block');

    expect(fallback).toBe(true);
    expect(node.getAttribute('data-interlyn-fallback')).toBe('foreign_html');
    expect(node.querySelector('img, script, a')).toBeNull();
    expect(node.childNodes).toHaveLength(1);
    expect(node.firstChild?.nodeType).toBe(3); // a single text node
    expect(node.textContent).toContain('<img src=x onerror="alert(1)">');
  });

  it('falls back to plain text when a placeholder is missing', () => {
    const { doc, segments } = setup('<p>Run <code>npm i</code> and then open the browser.</p>');
    const { node, fallback } = buildTranslation(
      doc,
      only(segments),
      'Run the command and open the browser.',
      'block',
    );
    expect(fallback).toBe(true);
    expect(node.getAttribute('data-interlyn-fallback')).toBe('missing_tag');
    expect(node.textContent).toBe('Run the command and open the browser.');
  });

  it('does not duplicate form controls or embeds into the translation', () => {
    const { doc, segments } = setup(
      '<p>Type here <textarea>draft</textarea> and press send now.</p>',
    );
    const { node } = buildTranslation(doc, only(segments), 'Type here<x1/> and send it.', 'block');
    expect(node.querySelector('textarea')).toBeNull();
    expect(node.textContent).toBe('Type here and send it.');
  });

  it('copies a kept phrase without the controls and editing inside it', () => {
    const { doc, segments } = setup(
      '<p>Ask <span class="notranslate" contenteditable="true">Ann Lee<input><select></select></span> about the release plan.</p>',
    );
    const { node } = buildTranslation(doc, only(segments), 'About the plan, ask <x1/>.', 'block');
    expect(node.textContent).toBe('About the plan, ask Ann Lee.');
    expect(node.querySelector('input, select, [contenteditable]')).toBeNull();
    expect(doc.querySelectorAll('p > span input, p > span select')).toHaveLength(2);
  });

  it('leaves out tall pictures, but never code or formulas', () => {
    const { doc, segments } = setup(
      '<p>Compare <img src="a.png" alt=""> with <code>first line second line</code> and <span class="katex">x = y</span> in detail.</p>',
    );
    const tall = () => ({ height: 120 }) as DOMRect;
    for (const el of doc.querySelectorAll('img, code, span')) el.getBoundingClientRect = tall;
    const { node } = buildTranslation(
      doc,
      only(segments),
      'Compare <x1/> with <x2/> and <x3/>.',
      'block',
    );
    expect(node.querySelector('img')).toBeNull();
    expect(node.textContent).toBe('Compare  with first line second line and x = y.');
  });

  it('unwraps "boxed" pair elements (button-like links) instead of cloning their box', () => {
    const { doc, segments } = setup(
      '<p><a href="/s" class="btn">Sponsor this project</a> today, it helps a lot.</p>',
    );
    const segment = only(segments);
    const boxed: GetStyle = (el) =>
      ({ display: el.localName === 'a' ? 'inline-block' : 'block' }) as CSSStyleDeclaration;
    const { node } = buildTranslation(
      doc,
      segment,
      '<g1>Support the project</g1> today.',
      'block',
      boxed,
    );
    expect(node.querySelector('a')).toBeNull();
    expect(node.textContent).toBe('Support the project today.');
  });
});

describe('renderBatch + removeAllTranslations', () => {
  it('inserts inside elements and after runs, and restoring yields the identical DOM', () => {
    const { doc, segments } = setup(
      '<div id="c">First run of text in the container<p>A paragraph that is long enough to be a block of text.</p></div><h2>Heading</h2>',
    );
    const before = snapshot(doc);
    const outcomes = renderBatch(
      segments.map((s) => ({ target: s, translated: `[translated] ${s.source}` })),
    );
    expect(outcomes.every((o) => o.rendered !== null)).toBe(true);
    expect(doc.querySelectorAll('interlyn-tr')).toHaveLength(3);
    // the run's translation sits right after the run, before the <p>
    expect(doc.getElementById('c')!.children[0]!.localName).toBe('interlyn-tr');
    expect(doc.querySelector('p > interlyn-tr')).not.toBeNull();
    expect(doc.querySelector('h2 > interlyn-tr')?.getAttribute('data-interlyn-layout')).toBe(
      'inline',
    );

    expect(removeAllTranslations(doc)).toBe(3);
    expect(snapshot(doc)).toBe(before);
  });

  it('skips line-clamped blocks without touching them', () => {
    const { doc, segments } = setup(
      `<p style="-webkit-line-clamp: 2">${'clamped text '.repeat(10)}</p>`,
    );
    const before = snapshot(doc);
    const clamp: GetStyle = () =>
      ({ display: 'block', getPropertyValue: () => '2' }) as unknown as CSSStyleDeclaration;
    const [outcome] = renderBatch([{ target: only(segments), translated: 'Translated label' }], {
      getStyle: clamp,
    });
    expect(outcome).toEqual({ rendered: null, reason: 'line_clamp' });
    expect(snapshot(doc)).toBe(before);
  });
});
