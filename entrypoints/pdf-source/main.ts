import { loadPdfDocument } from '../../src/pdf/document';
import { mountPdfPages } from '../../src/content/renderer-pdf-pages';
import { isB2C, sendToBackground } from '../../src/shared/messages';
import { isPdfSourceConnect, type PdfSourceEvent } from '../../src/shared/messages/pdf';
import { createLogger } from '../../src/shared/log';
import './style.css';

function connect(event: MessageEvent<unknown>) {
  const port = event.ports[0];
  if (event.source !== parent || !isPdfSourceConnect(event.data) || !port) return;
  window.removeEventListener('message', connect);
  void openSource(port, event.origin, event.data.targetLang);
}

async function openSource(port: MessagePort, origin: string, targetLang: string) {
  const send = (message: PdfSourceEvent) => port.postMessage(message);
  let loading: ReturnType<typeof loadPdfDocument> | undefined;
  let pages: Awaited<ReturnType<typeof mountPdfPages>> | undefined;
  window.addEventListener(
    'pagehide',
    () => {
      pages?.remove();
      void loading?.destroy().catch(() => {});
      port.close();
    },
    { once: true },
  );
  try {
    const url = await sendToBackground<'pdf/source-url'>({ type: 'pdf/source-url' });
    if (!url || new URL(url).origin !== origin) return;
    loading = loadPdfDocument(url);
    const pdf = await loading.promise;
    // Chrome suspends canvas animation frames inside an invisible extension frame.
    // Reveal it once the file is open, before awaiting PDF.js's first display render.
    send({ type: 'pdf/source-ready' });
    const start = Number(new URLSearchParams(new URL(url).hash.slice(1)).get('page')) || 1;
    pages = await mountPdfPages(
      document,
      pdf,
      start,
      targetLang,
      (point) => {
        send({ type: 'split/hover', point });
      },
      () => send({ type: 'pdf/source-error' }),
    );
    port.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (!isB2C(data)) return;
      if (data.type === 'split/hover') pages?.follow(data.point);
      else if (data.type === 'split/pdf-page') pages?.goTo(data.page);
    };
  } catch (error) {
    createLogger('content').warn('PDF original layout could not be displayed', {
      reason: error instanceof Error ? error.name : 'unknown',
    });
    send({ type: 'pdf/source-error' });
  }
}

window.addEventListener('message', connect);
