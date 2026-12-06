import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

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
