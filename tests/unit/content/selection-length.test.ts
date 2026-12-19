import { expect, it, vi } from 'vitest';

import { createSelectionTranslator } from '../../../src/content/selection';
import { loadHtml } from '../helpers/dom';

it('says when a selection is too long instead of translating part of it', () => {
  const doc = loadHtml('<p>Text</p>');
  const ask = vi.fn(() => () => {});
  const selection = createSelectionTranslator({ doc, ask, request: vi.fn() });
  selection.translateNow('word '.repeat(600));
  expect(ask).not.toHaveBeenCalled();
  const panel = doc.querySelector('interlyn-bubble')!.shadowRoot!.querySelector('.text')!;
  expect(panel.textContent).toContain('2,000 characters');
  selection.stop();
});
