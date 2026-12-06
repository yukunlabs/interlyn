import { detectPageLanguage } from './language';
import { createPageSession } from './page-session';
import type { PageView } from './page-view';

export function openHtmlPage(doc: Document): PageView {
  return {
    text: {
      language: detectPageLanguage(doc),
      createSession(services) {
        const dom = createPageSession({ document: doc, ...services });
        return { translation: dom, textLocations: dom, scrollBoxes: () => dom.boxes() };
      },
    },
  };
}
