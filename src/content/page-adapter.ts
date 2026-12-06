import { openHtmlPage } from './html-adapter';
import type { PageAdapter } from './page-view';
import { openPdfPage } from './pdf-adapter';

/** Choose the document reader once. Each implementation declares the capabilities of its view. */
export function createPageAdapter(doc: Document): PageAdapter {
  const open = doc.contentType === 'application/pdf' ? openPdfPage : openHtmlPage;
  return (options) => open(doc, options);
}
