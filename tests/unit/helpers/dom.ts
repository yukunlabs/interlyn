import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { Browser } from 'happy-dom';

/** One happy-dom browser for all DOM tests; page scripts and remote resources are disabled. */
const browser = new Browser({
  settings: {
    disableJavaScriptEvaluation: true,
    disableJavaScriptFileLoading: true,
    disableCSSFileLoading: true,
    disableIframePageLoading: true,
    navigation: { disableMainFrameNavigation: true },
  },
});

/** Parses a full HTML document (without innerHTML: happy-dom's page loader does it). */
export function loadHtml(html: string): Document {
  const page = browser.newPage();
  page.content = html.includes('<html') ? html : `<!doctype html><html><body>${html}</body></html>`;
  return page.mainFrame.document as unknown as Document;
}

export function loadFixture(name: string): Document {
  return loadHtml(readFileSync(resolve(import.meta.dirname, '../../fixtures/pages', name), 'utf8'));
}
