import { browser, type Browser } from 'wxt/browser';
import type { SplitPair } from './split-manager';

import {
  PDF_PARSER_PORT,
  PDF_READER_PORT,
  isPdfUpdate,
  type PdfOpen,
  type PdfUpdate,
} from '../shared/messages/pdf';
import { wrapPort, type TypedPort } from '../shared/messages/port';

/** A web page can embed the public frame. Only the frame in a real PDF split gets a file,
 * and its URL comes from Chrome's top-level document, never from the embedding page. */
export async function getPdfSourceUrl(
  sender: Browser.runtime.MessageSender,
  byTab: (id: number) => Promise<SplitPair | null>,
): Promise<string | null> {
  const tabId = sender.tab?.id;
  if (
    tabId === undefined ||
    !sender.frameId ||
    // getURL would give the page's address for this session; a sender has the fixed one.
    sender.url !== new URL('/pdf-source.html', browser.runtime.getURL('/')).href
  )
    return null;
  const pair = await byTab(tabId);
  if (!pair || pair.left !== tabId) return null;
  const [frame] = await browser.scripting.executeScript({
    target: { tabId },
    func: () => (document.contentType === 'application/pdf' ? location.href : null),
  });
  const url = frame?.result;
  return typeof url === 'string' &&
    /^https?:\/\//.test(url) &&
    url.split('#')[0] === pair.url.split('#')[0]
    ? url
    : null;
}

/** Chrome's native PDF viewer applies PDF open parameters on navigation. Updating the hash
 * alone changes the address bar while leaving the old page on screen. */
export async function openOriginalPdfPage(tabId: number, source: string, page: number) {
  await browser.scripting.executeScript({
    target: { tabId },
    args: [source, page],
    func: (expected: string, number: number) => {
      if (
        document.contentType !== 'application/pdf' ||
        location.href.split('#')[0] !== expected.split('#')[0]
      )
        return;
      const url = new URL(location.href);
      const params = new URLSearchParams(url.hash.slice(1));
      params.set('page', String(number));
      url.hash = params.toString();
      history.replaceState(history.state, '', url.href);
      location.reload();
    },
  });
}

/** A local offscreen document hosts PDF.js and its Worker only while a reader needs them. */
export function registerPdfReader() {
  const url = browser.runtime.getURL('/pdf-parser.html');
  let readers = 0;
  let lifecycle = Promise.resolve();
  const schedule = (action: () => Promise<void>) => {
    const next = lifecycle.then(action);
    lifecycle = next.catch(() => {});
    return next;
  };
  const exists = async () =>
    (
      await browser.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [url],
      })
    ).length > 0;

  // An earlier worker may have stopped before it could close the document it opened.
  void schedule(async () => {
    if (readers === 0 && (await exists())) await browser.offscreen.closeDocument();
  }).catch(() => {});

  browser.runtime.onConnect.addListener((raw) => {
    if (raw.name !== PDF_READER_PORT) return;
    const sender = raw.sender;
    // The file comes exclusively from the browser's top-level sender URL, never from a message.
    if (
      sender?.id !== browser.runtime.id ||
      sender.tab?.id === undefined ||
      sender.frameId !== 0 ||
      !sender.url ||
      !/^https?:\/\//.test(sender.url)
    ) {
      raw.disconnect();
      return;
    }
    const source = sender.url;
    const reader = wrapPort<never, PdfUpdate>(raw, { isIncoming: (_): _ is never => false });
    let parser: TypedPort<PdfUpdate, PdfOpen> | undefined;
    readers++;
    reader.onDisconnect(() => {
      parser?.disconnect();
      readers--;
      if (readers === 0)
        void schedule(async () => {
          if (readers === 0 && (await exists())) await browser.offscreen.closeDocument();
        }).catch(() => {});
    });
    const fail = () => {
      reader.post({ type: 'pdf/error', reason: 'unreadable' });
    };
    void schedule(async () => {
      if (!reader.connected || (await exists())) return;
      await browser.offscreen.createDocument({
        url,
        reasons: ['WORKERS'],
        justification: 'Extract text from this PDF locally for translation.',
      });
    })
      .then(() => {
        if (!reader.connected) return;
        parser = wrapPort(browser.runtime.connect({ name: PDF_PARSER_PORT }), {
          isIncoming: isPdfUpdate,
        });
        parser.onMessage((update) => reader.post(update));
        parser.onDisconnect(fail);
        if (!parser.post({ type: 'pdf/open', url: source })) fail();
      })
      .catch(fail);
  });
}
