import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

/**
 * PDF.js reads the file again with the reader's cookies. The tab already shows the file's final
 * address, so a redirect to another site now would put that site's file, perhaps a private one,
 * inside this page. These two extension pages load nothing else, so the check covers every fetch.
 */
const load = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const response = await load(input, init);
  const asked = new URL(input instanceof Request ? input.url : input, location.href);
  if (response.redirected && new URL(response.url).origin !== asked.origin) {
    void response.body?.cancel();
    throw new TypeError('The PDF moved to another site');
  }
  return response;
};

/** Loaded only in the extension's PDF parser or original-layout viewer. */
export function loadPdfDocument(url: string) {
  GlobalWorkerOptions.workerSrc = workerUrl;
  const assets = new URL('pdf-assets/', location.href).href;
  return getDocument({
    url,
    withCredentials: true,
    useWasm: false,
    wasmUrl: assets + 'decoders/',
    useWorkerFetch: true,
    cMapUrl: assets + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: assets + 'standard_fonts/',
  });
}
