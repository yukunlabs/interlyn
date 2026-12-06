import type { PDFDocumentLoadingTask } from 'pdfjs-dist';
import { browser } from 'wxt/browser';

import { pdfParagraphs } from '../../src/core/pdf-paragraphs';
import { loadPdfDocument } from '../../src/pdf/document';
import {
  PDF_PARSER_PORT,
  isPdfOpen,
  type PdfOpen,
  type PdfUpdate,
} from '../../src/shared/messages/pdf';
import { wrapPort } from '../../src/shared/messages/port';

browser.runtime.onConnect.addListener((raw) => {
  if (raw.name !== PDF_PARSER_PORT) return;
  if (
    raw.sender?.id !== browser.runtime.id ||
    raw.sender.tab ||
    raw.sender.url !== browser.runtime.getURL('/background.js')
  ) {
    raw.disconnect();
    return;
  }
  const port = wrapPort<PdfOpen, PdfUpdate>(raw, { isIncoming: isPdfOpen });
  let task: PDFDocumentLoadingTask | undefined;
  const release = () => {
    const current = task;
    task = undefined;
    void current?.destroy().catch(() => {});
  };
  port.onDisconnect(release);
  port.onMessage(({ url }) => {
    if (task) return;
    void (async () => {
      try {
        task = loadPdfDocument(url);
        const pdf = await task.promise;
        for (let number = 1; number <= pdf.numPages && port.connected; number++) {
          const page = await pdf.getPage(number);
          const { items } = await page.getTextContent();
          const [minX, , maxX] = page.view as [number, number, number, number];
          port.post({
            type: 'pdf/page',
            number,
            paragraphs: pdfParagraphs(items, (minX + maxX) / 2).map((p) => p.text),
          });
          page.cleanup();
        }
        port.post({ type: 'pdf/done' });
      } catch (error) {
        const password = error instanceof Error && error.name === 'PasswordException';
        port.post({ type: 'pdf/error', reason: password ? 'password' : 'unreadable' });
      } finally {
        release();
      }
    })();
  });
});
