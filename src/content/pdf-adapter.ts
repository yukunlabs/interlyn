import { sameLanguage } from '../core/languages';
import { LIMITS } from '../shared/messages/limits';
import { detectTextLanguage, LANGUAGE_SAMPLE_CHARS } from './language';
import type { PageOpenOptions, PageView } from './page-view';
import { createPageSession } from './page-session';
import { readPdf } from './pdf-reader';
import { mountPdfReader, revealPdfRange } from './renderer-pdf';
import { mountPdfSource } from './renderer-pdf-source';

export function openPdfPage(doc: Document, options: PageOpenOptions): PageView {
  if (options.mode === 'source') {
    const original = mountPdfSource(doc, options.targetLang, options.emitHover);
    return {
      followHover: (point) => original.hover(point),
      goToPage: (page) => original.jump(page),
      close: (restore) => original.remove(restore),
    };
  }

  const reader = mountPdfReader(
    doc,
    options.mode === 'replace' ? options.showOriginalPage : undefined,
  );
  let mainText = '';
  let sampled = false;
  const language = new Promise<string | null>((resolve) => {
    let started = false;
    let lastLanguage: string | null = null;
    let detection = Promise.resolve();
    const settle = () => {
      started = true;
      resolve(lastLanguage);
    };
    void readPdf(options.signal, (page, paragraphs) => {
      reader.addPage(page, paragraphs);
      if (!paragraphs.length || (sampled && started)) return;
      const text = paragraphs.join('\n');
      if (!sampled && mainText.length < LIMITS.mainTextLength) {
        if (mainText) mainText += '\n';
        mainText += text.slice(0, LIMITS.mainTextLength - mainText.length);
      }
      // A cover in the target language does not decide the language of the entire file.
      if (!started) {
        const sample = text.slice(0, LANGUAGE_SAMPLE_CHARS);
        detection = detection.then(async () => {
          if (started || options.signal.aborted) return;
          lastLanguage = await detectTextLanguage(sample);
          if (!sameLanguage(lastLanguage, options.targetLang)) settle();
        });
      }
    })
      .then(
        () => {
          if (!options.signal.aborted) reader.finish();
        },
        (error: unknown) => {
          if (!options.signal.aborted)
            reader.error(error instanceof Error ? error.message : 'This PDF could not be read.');
        },
      )
      .then(() => detection)
      .then(settle);
  });
  return {
    text: {
      language,
      createSession: (services) => {
        const dom = createPageSession({
          document: doc,
          ...services,
          root: reader.root,
          reference: ({ anchor }) =>
            anchor.kind === 'element' && anchor.element.localName === 'p'
              ? anchor.element.id || undefined
              : undefined,
          layoutBoundary: (element) => element === reader.root,
          collectDocInfo: () => {
            sampled = true;
            return {
              url: doc.location.href.slice(0, LIMITS.urlLength),
              title: doc.title.slice(0, LIMITS.titleLength),
              outline: [],
              mainText: mainText.slice(0, LIMITS.mainTextLength),
            };
          },
        });
        return { translation: dom, textLocations: dom };
      },
    },
    ...(options.mode === 'replace'
      ? { followHover: reader.follow, revealRange: revealPdfRange }
      : {}),
    close: () => reader.remove(),
  };
}
