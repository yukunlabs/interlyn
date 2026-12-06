import { browser } from 'wxt/browser';

import { PDF_READER_PORT, isPdfUpdate, type PdfUpdate } from '../shared/messages/pdf';
import { wrapPort } from '../shared/messages/port';

/** One page at a time over the extension Port. Closing the reader cancels the PDF.js task. */
export function readPdf(
  signal: AbortSignal,
  onPage: (number: number, paragraphs: string[]) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const port = wrapPort<PdfUpdate, never>(browser.runtime.connect({ name: PDF_READER_PORT }), {
      isIncoming: isPdfUpdate,
    });
    const finish = (error?: Error) => {
      signal.removeEventListener('abort', cancel);
      port.disconnect();
      if (error) reject(error);
      else resolve();
    };
    const cancel = () => finish(new DOMException('PDF reading cancelled', 'AbortError'));
    signal.addEventListener('abort', cancel, { once: true });
    const unavailable = 'This PDF could not be read. Open the original file and try again.';
    port.onDisconnect(() => finish(new Error(unavailable)));
    port.onMessage((update) => {
      switch (update.type) {
        case 'pdf/page':
          onPage(update.number, update.paragraphs);
          break;
        case 'pdf/done':
          finish();
          break;
        case 'pdf/error':
          finish(
            new Error(
              update.reason === 'password'
                ? 'Text cannot be extracted from this password-protected PDF.'
                : unavailable,
            ),
          );
          break;
      }
    });
  });
}
