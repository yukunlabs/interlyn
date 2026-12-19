import { browser } from 'wxt/browser';
import { isC2B, type HoverPoint } from '../shared/messages';
import {
  PDF_SOURCE_CONNECT,
  type PdfSourceCommand,
  type PdfSourceEvent,
} from '../shared/messages/pdf';

/** Keep the browser's original viewer underneath while the extension opens the same PDF. */
export function mountPdfSource(
  doc: Document,
  targetLang: string,
  sendHover: (point: HoverPoint | null) => void,
) {
  const frame = doc.createElement('iframe');
  frame.src = browser.runtime.getURL('/pdf-source.html');
  frame.title = 'Original PDF';
  frame.style.cssText =
    'position:fixed;inset:0;width:100%;height:100%;border:0;z-index:2147483647;visibility:hidden';
  const channel = new MessageChannel();
  const send = (message: PdfSourceCommand) => channel.port1.postMessage(message);
  let ready = false;
  let jumped = false;
  channel.port1.onmessage = ({ data }: MessageEvent<PdfSourceEvent>) => {
    if (data?.type === 'pdf/source-ready') {
      ready = true;
      frame.style.visibility = 'visible';
    } else if (data?.type === 'pdf/source-error') {
      ready = false;
      frame.style.visibility = 'hidden';
      sendHover(null);
    } else if (isC2B(data) && data.type === 'split/hover') sendHover(data.point);
  };
  frame.addEventListener(
    'load',
    () => {
      frame.contentWindow?.postMessage(
        { type: PDF_SOURCE_CONNECT, targetLang },
        // Chrome loads the frame's address for this session under the extension's fixed origin.
        new URL(browser.runtime.getURL('/')).origin,
        [channel.port2],
      );
    },
    { once: true },
  );
  doc.body.append(frame);
  return {
    hover(point: HoverPoint | null) {
      send({ type: 'split/hover', point });
    },
    jump(page: number) {
      const url = new URL(doc.location.href);
      const params = new URLSearchParams(url.hash.slice(1));
      params.set('page', String(page));
      url.hash = params.toString();
      doc.defaultView?.history.replaceState(null, '', url);
      if (!ready) {
        doc.location.reload();
        return;
      }
      jumped = true;
      send({ type: 'split/pdf-page', page });
    },
    remove(restorePage: boolean) {
      channel.port1.close();
      frame.remove();
      if (restorePage && jumped) doc.location.reload();
    },
  };
}
