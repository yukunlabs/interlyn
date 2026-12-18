import { describe, expect, it } from 'vitest';

import { createSegmentIdAllocator, sourceKey } from '../../../src/core/segment-id';
import { extractSegments, type ExtractedSegment } from '../../../src/content/extractor';
import { loadHtml } from '../helpers/dom';

function extract(html: string): ExtractedSegment[] {
  return extractSegments(loadHtml(html), { ids: createSegmentIdAllocator(), key: sourceKey });
}
const sources = (html: string) => extract(html).map((s) => s.source);

describe('extractSegments', () => {
  it('serializes a paragraph with inline formatting', () => {
    const [segment] = extract(
      '<p>See <a href="/docs" id="x">the docs</a> and run <code>npm i</code> first.</p>',
    );
    expect(segment?.source).toBe('See <g1>the docs</g1> and run <x1/> first.');
    expect(segment?.kind).toBe('short'); // 27 visible characters
    expect(segment?.anchor.kind).toBe('element');
    expect(segment?.refElements.g1?.getAttribute('href')).toBe('/docs');
    expect(segment?.refElements.x1?.textContent).toBe('npm i');
    expect(segment?.id).toMatch(/^[0-9a-f]{14}#0$/);
  });

  it('uses the innermost blocks', () => {
    expect(
      sources(`
        <div><section>
          <h2>Agent memory basics</h2>
          <ul><li>First point about memory</li><li>Second point <ul><li>Nested point here</li></ul></li></ul>
          <table><tr><td>Cell one text</td><th>Header cell</th></tr></table>
          <blockquote><p>Quoted paragraph text</p></blockquote>
        </section></div>`),
    ).toEqual([
      'Agent memory basics',
      'First point about memory',
      'Second point',
      'Nested point here',
      'Cell one text',
      'Header cell',
      'Quoted paragraph text',
    ]);
  });

  it('turns inline runs between blocks into their own segments (e.g. HN comments)', () => {
    const segments = extract(
      '<div class="comment">First paragraph written <i>directly</i> in the div.<p>Second paragraph in a p.</p><p>Third one.</p></div>',
    );
    expect(segments.map((s) => s.source)).toEqual([
      'First paragraph written <g1>directly</g1> in the div.',
      'Second paragraph in a p.',
      'Third one.',
    ]);
    expect(segments[0]?.anchor.kind).toBe('run');
  });

  it.each([
    ['code blocks', '<pre><code>const memory = new Store();</code></pre>'],
    ['block code', '<code style="display:block">npm install wxt</code>'],
    ['textarea', '<textarea>Type your comment here</textarea>'],
    ['input', '<input value="Search the documentation">'],
    ['contenteditable', '<div contenteditable="true"><p>Editable rich text area</p></div>'],
    ['contenteditable=TRUE', '<div contenteditable="TRUE"><p>Editable rich text area</p></div>'],
    ['plaintext-only', '<div contenteditable="plaintext-only"><p>Editable plain text</p></div>'],
    ['translate=no', '<p translate="no">Brand Name Stays</p>'],
    ['translate=NO', '<p translate="NO">Brand Name Stays</p>'],
    ['.notranslate', '<p class="notranslate">Do not translate this</p>'],
    ['KaTeX', '<span class="katex">E equals m c squared</span>'],
    [
      'scripts and styles',
      '<script>var text = "Hello there"</script><style>p { color: red }</style>',
    ],
    ['already Chinese', '<p>\u8bb0\u5fc6\u7531\u591a\u4e2a\u90e8\u5206\u7ec4\u6210\u3002</p>'],
    ['numbers only', '<p>1,234 · 56%</p>'],
    ['file names / versions', '<li>.github</li><li>v19.3</li><li>build-tool</li>'],
    ['our own output', '<interlyn-tr>[translated] already a translation</interlyn-tr>'],
  ])('skips %s', (_label, html) => {
    expect(sources(html)).toEqual([]);
  });

  it.each(['FALSE', 'inherit'])('reads contenteditable="%s" as not editable', (value) => {
    expect(sources(`<div contenteditable="${value}"><p>Shown, not edited</p></div>`)).toEqual([
      'Shown, not edited',
    ]);
  });

  it('translates a page that opts out of browser translation as a whole', () => {
    expect(
      sources(`<!doctype html><html class="notranslate" translate="no">
        <body class="notranslate"><p>The whole page declines browser translation.</p></body></html>`),
    ).toEqual(['The whole page declines browser translation.']);
  });

  it('translates a document editor that only guards its DOM (Feishu / Lark Docs)', () => {
    // A read-only Feishu docx page: the editor wrapper carries `notranslate`, and every line ends
    // with a span holding a zero-width space.
    expect(
      sources(`<!doctype html><html class="notranslate"><body>
        <div class="page-block root-block" contenteditable="false">
          <div class="zone-container editor-kit-container notranslate">
            <div class="block"><div class="zone-container text-editor" contenteditable="false">
              <div class="ace-line"><span>Everyone joins one of two teams.</span><span data-enter="true">\u200B</span></div>
            </div></div>
            <div class="block"><div class="zone-container text-editor" contenteditable="false">
              <div class="ace-line"><span>Ask </span><span class="notranslate">Northwind</span><span> for the schedule.</span><span data-enter="true">\u200B</span></div>
            </div></div>
            <p class="notranslate">Keep this paragraph as written.</p>
            <div class="block"><div class="zone-container text-editor" contenteditable="true">
              <div class="ace-line"><span>A paragraph someone is editing.</span></div>
            </div></div>
          </div>
        </div></body></html>`),
    ).toEqual(['Everyone joins one of two teams.', 'Ask <x1/> for the schedule.']);
  });

  it('keeps inline code and math as untranslated placeholders inside prose', () => {
    expect(
      sources('<p>Call <code>observe()</code> when <span class="katex">x^2</span> grows.</p>'),
    ).toEqual(['Call <x1/> when <x2/> grows.']);
  });

  it('drops hidden inline text (tooltips, a11y-only labels)', () => {
    expect(
      sources('<p>Star this repo<span style="display:none">You must be signed in</span></p>'),
    ).toEqual(['Star this repo']);
    expect(sources('<p>Fork<span hidden>hidden note</span></p>')).toEqual(['Fork']);
  });

  it('classifies short single-line texts and long or multi-line ones', () => {
    const [short, long, broken] = extract(
      '<h1>The components of agent memory</h1><p>' +
        'x '.repeat(30) +
        '</p><p>Line one<br>line two</p>',
    );
    expect(short?.kind).toBe('short');
    expect(long?.kind).toBe('block');
    expect(broken?.kind).toBe('block');
  });

  it('gives repeated texts distinct ids that share a content key', () => {
    const [a, b] = extract('<p>Read more</p><p>Read more</p>');
    expect(a?.id).not.toBe(b?.id);
    expect(a?.key).toBe(b?.key);
  });

  it('skips anchors the caller already registered', () => {
    const doc = loadHtml('<p id="a">Already handled text</p><p>New text here</p>');
    const registered = doc.getElementById('a')!;
    const segments = extractSegments(doc, {
      ids: createSegmentIdAllocator(),
      key: sourceKey,
      isRegistered: (node) => node === registered,
    });
    expect(segments.map((s) => s.source)).toEqual(['New text here']);
  });

  it('walks open shadow roots', () => {
    const doc = loadHtml('<div id="host"></div>');
    const root = doc.getElementById('host')!.attachShadow({ mode: 'open' });
    const p = doc.createElement('p');
    p.textContent = 'Text inside a web component';
    root.appendChild(p);
    expect(
      extractSegments(doc, { ids: createSegmentIdAllocator(), key: sourceKey }).map(
        (s) => s.source,
      ),
    ).toEqual(['Text inside a web component']);
  });
});
