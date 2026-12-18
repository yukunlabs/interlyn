import { expect, it, vi } from 'vitest';

import { collectDocInfo } from '../../../src/content/doc-info';
import { createSelectionTranslator, type Ask } from '../../../src/content/selection';
import { loadHtml } from '../helpers/dom';

it('keeps excluded text out of the article brief and outline without changing the page', () => {
  const doc = loadHtml(`<article>
    <h1>Field notes <span contenteditable>PRIVATE_HEADING</span></h1>
    <div contenteditable><h2>PRIVATE_EDITOR</h2><p>A work in progress.</p></div>
    <h2 hidden>PRIVATE_HIDDEN</h2>
    <h3><span translate="no">PRIVATE_SUBTITLE</span></h3>
    <p>The researchers returned in spring to record the migration.
      <code>PRIVATE_COMMAND</code><span translate="no">PRIVATE_LABEL</span></p>
    <pre>PRIVATE_LISTING</pre><textarea>PRIVATE_DRAFT</textarea>
    <p style="white-space: pre-wrap">The harbor remained open during the survey.</p>
  </article>`);
  const info = collectDocInfo(doc, () => []);
  expect(info.outline).toEqual(['# Field notes']);
  expect(info.mainText).toContain('researchers returned');
  expect(info.mainText).toContain('harbor remained open');
  expect(info.mainText).not.toContain('PRIVATE_');
  expect(doc.querySelector('pre')!.textContent).toBe('PRIVATE_LISTING');
});

it('sends only readable nearby prose for a lookup and leaves editable selections private', () => {
  const doc = loadHtml(`<p>Birds return in spring. <input value="PRIVATE_INPUT">
    <textarea>PRIVATE_DRAFT</textarea><code>PRIVATE_CODE</code>
    <span contenteditable>PRIVATE_EDITOR</span><span hidden>PRIVATE_HIDDEN</span>
    They nest along the coast.</p>`);
  const ask = vi.fn<Ask>(() => () => {});
  const translator = createSelectionTranslator({ doc, ask });
  const select = (node: Node, length: number) => {
    const range = doc.createRange();
    range.setStart(node, 0);
    range.setEnd(node, length);
    const selection = doc.defaultView!.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  };
  select(doc.querySelector('p')!.firstChild!, 5);
  translator.translateNow('');
  expect(ask.mock.calls[0]?.[0]).toMatchObject({
    type: 'lookup',
    text: 'Birds',
    context: 'Birds return in spring. They nest along the coast.',
  });
  select(doc.querySelector('[contenteditable]')!.firstChild!, 6);
  translator.translateNow('PRIVATE_EDITOR');
  expect(ask).toHaveBeenCalledTimes(1);
  const selection = doc.defaultView!.getSelection()!;
  const mixed = doc.createRange();
  mixed.selectNodeContents(doc.querySelector('p')!);
  selection.removeAllRanges();
  selection.addRange(mixed);
  translator.translateNow('a mixed selection');
  expect(ask).toHaveBeenCalledTimes(1);
  const editable = doc.createElement('interlyn-tr');
  editable.setAttribute('contenteditable', 'true');
  editable.textContent = 'PRIVATE_EDIT';
  doc.body.append(editable);
  select(editable.firstChild!, 7);
  translator.translateNow('');
  expect(ask).toHaveBeenCalledTimes(1);
  selection.removeAllRanges();
  doc.querySelector('textarea')!.focus();
  translator.translateNow('PRIVATE_DRAFT');
  expect(ask).toHaveBeenCalledTimes(1);
  translator.stop();
});

it('reads contenteditable values the way browsers do', () => {
  const doc = loadHtml(`<div contenteditable="TRUE"><p>PRIVATE_EDITOR text</p></div>
    <div contenteditable="FALSE"><p>Shown, not edited.</p></div>
    <div contenteditable="inherit"><p>Not editable either.</p></div>`);
  const ask = vi.fn<Ask>(() => () => {});
  const translator = createSelectionTranslator({ doc, ask });
  for (const p of doc.querySelectorAll('p')) {
    const range = doc.createRange();
    range.selectNodeContents(p);
    const selection = doc.defaultView!.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    translator.translateNow('');
  }
  expect(ask.mock.calls.map(([request]) => request.text)).toEqual([
    'Shown, not edited.',
    'Not editable either.',
  ]);
  translator.stop();
});

it('translates a selected public paragraph while keeping inline code out of the request', () => {
  const doc = loadHtml(
    '<p>Read the <strong>field notes</strong> for <code>PRIVATE_COMMAND</code> today.</p>',
  );
  const ask = vi.fn<Ask>(() => () => {});
  const translator = createSelectionTranslator({ doc, ask });
  const range = doc.createRange();
  range.selectNodeContents(doc.querySelector('p')!);
  doc.defaultView!.getSelection()!.addRange(range);
  translator.translateNow('');
  expect(ask.mock.calls[0]?.[0]).toEqual({
    type: 'translate',
    text: 'Read the field notes for today.',
    context: 'Read the field notes for today.',
  });
  translator.stop();
});

it('reads pages that decline browser translation as a whole (Feishu / Lark Docs)', () => {
  const doc = loadHtml(`<!doctype html><html class="notranslate"><body>
    <div class="editor-kit-container notranslate">
      <h1 class="page-block-content">Field notes</h1>
      <div class="ace-line">Birds return in spring. <span class="notranslate">PRIVATE_NAME</span>
        They nest along the coast.</div>
    </div></body></html>`);
  const info = collectDocInfo(doc, () => []);
  expect(info.mainText).toContain('Birds return in spring.');
  expect(info.mainText).not.toContain('PRIVATE_');

  const ask = vi.fn<Ask>(() => () => {});
  const translator = createSelectionTranslator({ doc, ask });
  const range = doc.createRange();
  range.setStart(doc.querySelector('.ace-line')!.firstChild!, 0);
  range.setEnd(doc.querySelector('.ace-line')!.firstChild!, 5);
  doc.defaultView!.getSelection()!.addRange(range);
  translator.translateNow('');
  expect(ask.mock.calls[0]?.[0]).toMatchObject({
    type: 'lookup',
    text: 'Birds',
    context: 'Birds return in spring. They nest along the coast.',
  });
  translator.stop();
});
