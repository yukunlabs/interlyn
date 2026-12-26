/** The channel endpoints: how each context opens, answers and checks its channels. */

import { browser, type Browser } from 'wxt/browser';

import {
  isB2C,
  isC2B,
  isContentRequest,
  isSelectionAsk,
  isSelectionReply,
  isUiRequest,
  isVideoDown,
  isVideoUp,
} from './guards';
import { describeType, wrapPort, type TypedPort, type WrapPortOptions } from './port';
import type {
  B2C,
  C2B,
  ContentRequest,
  ContentRequestType,
  ContentRpc,
  SelectionAsk,
  SelectionReply,
  UiRequest,
  UiRequestType,
  UiResponse,
  UiRpc,
  VideoDown,
  VideoUp,
} from './types';

const CONTENT_PORT_NAME = 'interlyn/content';
const SELECTION_PORT_NAME = 'interlyn/selection';
const VIDEO_PORT_NAME = 'interlyn/video';

type MessageListener = Parameters<typeof browser.runtime.onMessage.addListener>[0];

/**
 * Adds a runtime message listener and returns its remover, which never throws: in a content
 * script orphaned by an extension reload or update, Chrome removes (part of) `runtime` and has
 * already dropped the listeners, and cleanup that runs after the remover must still run.
 */
function listen(listener: MessageListener): () => void {
  browser.runtime.onMessage.addListener(listener);
  return () => {
    try {
      browser.runtime?.onMessage?.removeListener(listener);
    } catch {
      // "Extension context invalidated": nothing left to remove.
    }
  };
}

/** Content-script side: opens the Port to the background. */
export function connectToBackground(
  options: Omit<WrapPortOptions<B2C>, 'isIncoming'> = {},
): TypedPort<B2C, C2B> {
  const port = browser.runtime.connect({ name: CONTENT_PORT_NAME });
  return wrapPort<B2C, C2B>(port, { ...options, isIncoming: isB2C });
}

/** Background side: accepts Ports opened by our own content scripts in real tabs. */
export function onContentConnect(
  handler: (port: TypedPort<C2B, B2C>, tabId: number) => void,
  options: Omit<WrapPortOptions<C2B>, 'isIncoming'> = {},
): () => void {
  const listener = (port: Browser.runtime.Port) => {
    if (port.name !== CONTENT_PORT_NAME) return;
    // Same check as the one-shot channels: our own content scripts, in real web-page tabs. This
    // one runs in the page itself, never in a frame.
    if (!port.sender || !isContentScriptSender(port.sender) || port.sender.frameId !== 0) {
      port.disconnect();
      return;
    }
    handler(wrapPort<C2B, B2C>(port, { ...options, isIncoming: isC2B }), port.sender.tab!.id!);
  };
  browser.runtime.onConnect.addListener(listener);
  return () => browser.runtime.onConnect.removeListener(listener);
}

/** Content side: opens the Port for the captions of the video in this page. */
export function connectVideo(): TypedPort<VideoDown, VideoUp> {
  return wrapPort<VideoDown, VideoUp>(browser.runtime.connect({ name: VIDEO_PORT_NAME }), {
    isIncoming: isVideoDown,
  });
}

/** Background side: Ports from our own script in a tab's page, never from a frame. */
export function onVideoConnect(
  handler: (port: TypedPort<VideoUp, VideoDown>, tabId: number) => void,
): () => void {
  const listener = (port: Browser.runtime.Port) => {
    if (port.name !== VIDEO_PORT_NAME) return;
    if (!port.sender || !isContentScriptSender(port.sender) || port.sender.frameId !== 0) {
      port.disconnect();
      return;
    }
    handler(wrapPort<VideoUp, VideoDown>(port, { isIncoming: isVideoUp }), port.sender.tab!.id!);
  };
  browser.runtime.onConnect.addListener(listener);
  return () => browser.runtime.onConnect.removeListener(listener);
}

/**
 * Content side of a selection request: replies arrive through `onReply` until the background
 * closes the Port; the returned function cancels (closes it).
 */
export function askSelection(
  ask: SelectionAsk,
  onReply: (reply: SelectionReply) => void,
  onClosed: () => void,
): () => void {
  /** True once closed or cancelled: `onClosed` runs at most once, never after a cancel. */
  let done = false;
  const close = () => {
    if (done) return;
    done = true;
    onClosed();
  };
  let raw: Browser.runtime.Port;
  try {
    raw = browser.runtime.connect({ name: SELECTION_PORT_NAME });
  } catch {
    // The extension was reloaded or updated: report a closed channel, like a lost background.
    queueMicrotask(close);
    return () => {
      done = true;
    };
  }
  const port = wrapPort<SelectionReply, SelectionAsk>(raw, { isIncoming: isSelectionReply });
  port.onMessage(onReply);
  port.onDisconnect(close);
  if (!port.post(ask)) {
    port.disconnect();
    queueMicrotask(close);
  }
  return () => {
    done = true;
    port.disconnect();
  };
}

/** Background side: one validated ask per Port, from our own content scripts in real tabs. */
export function onSelectionConnect(
  handler: (
    ask: SelectionAsk,
    port: TypedPort<SelectionAsk, SelectionReply>,
    from: { tabId: number; url: string },
  ) => void,
): () => void {
  const listener = (raw: Browser.runtime.Port) => {
    if (raw.name !== SELECTION_PORT_NAME) return;
    if (!raw.sender || !isContentScriptSender(raw.sender)) {
      raw.disconnect();
      return;
    }
    const from = { tabId: raw.sender.tab!.id!, url: raw.sender.tab?.url ?? raw.sender.url ?? '' };
    const port = wrapPort<SelectionAsk, SelectionReply>(raw, { isIncoming: isSelectionAsk });
    let asked = false;
    port.onMessage((ask) => {
      if (asked) return; // one ask per Port
      asked = true;
      handler(ask, port, from);
    });
  };
  browser.runtime.onConnect.addListener(listener);
  return () => browser.runtime.onConnect.removeListener(listener);
}

// ─── UI request/response ────────────────────────────────────────────────────

/** Popup/options side. Rejects if the background is unreachable. */
export async function sendToBackground<T extends UiRequestType>(
  request: UiRpc[T]['request'],
): Promise<UiResponse<T>> {
  const response: unknown = await browser.runtime.sendMessage(request);
  if (response === undefined) throw new Error(`No response from background for ${request.type}`);
  return response as UiResponse<T>;
}

/** Content-script side of {@link ContentRpc}. Rejects if the background is unreachable. */
export async function sendContentRequest<T extends ContentRequestType>(
  request: ContentRpc[T]['request'],
): Promise<ContentRpc[T]['response']> {
  const response: unknown = await browser.runtime.sendMessage(request);
  if (response === undefined) throw new Error(`No response from background for ${request.type}`);
  return response as ContentRpc[T]['response'];
}

const isWorkerSender = (sender: Browser.runtime.MessageSender) =>
  sender.id === browser.runtime.id &&
  !sender.tab &&
  sender.url === browser.runtime.getURL('/background.js');

/** Ask the selected frame to read and validate its current selection in its own document. */
export function requestFrameSelection(tabId: number, frameId: number) {
  const message: B2C = { type: 'selection/show', text: '' };
  return browser.tabs.sendMessage(tabId, message, { frameId });
}

export function onFrameSelection(receive: () => void): () => void {
  const listener = (
    raw: unknown,
    sender: Browser.runtime.MessageSender,
    respond: (ok: boolean) => void,
  ) => {
    if (!isWorkerSender(sender) || !isB2C(raw) || raw.type !== 'selection/show') return false;
    receive();
    respond(true);
    return false;
  };
  return listen(listener);
}

const VIDEO_SETTINGS_CHANGED = 'video/settings-changed';

/** Tells the video script of a tab to ask for its settings again. False: there is no script. */
export async function announceVideoSettings(tabId: number): Promise<boolean> {
  const heard: unknown = await browser.tabs
    .sendMessage(tabId, { type: VIDEO_SETTINGS_CHANGED }, { frameId: 0 })
    .catch(() => false);
  return heard === true;
}

export function onVideoSettingsChanged(receive: () => void): () => void {
  return listen(
    (
      raw: unknown,
      sender: Browser.runtime.MessageSender,
      respond: (ok: boolean) => void,
    ): boolean => {
      if (!isWorkerSender(sender) || (raw as { type?: unknown })?.type !== VIDEO_SETTINGS_CHANGED)
        return false;
      receive();
      respond(true);
      return false;
    },
  );
}

/** What a recycled MV3 worker, which has lost every content Port, may still send a page by tab. */
const DELIVERED_BY_TAB: ReadonlySet<B2C['type']> = new Set<B2C['type']>([
  'split/hover',
  'split/scroll',
  'split/pdf-page',
  'page/restore',
  'page/theme',
  'page/check',
]);

/** Reaches an idle page by tab, without reinjecting its script or replacing a live PDF viewer;
 * the page then resumes its regular Port. */
export function onTabDelivery(receive: (message: B2C) => void): () => void {
  const listener = (
    raw: unknown,
    sender: Browser.runtime.MessageSender,
    respond: (ok: boolean) => void,
  ) => {
    if (!isWorkerSender(sender) || !isB2C(raw) || !DELIVERED_BY_TAB.has(raw.type)) return false;
    receive(raw);
    respond(true);
    return false;
  };
  return listen(listener);
}

export type ContentHandlers = {
  [T in ContentRequestType]: (
    request: ContentRpc[T]['request'],
    from: { tabId: number; url: string },
  ) => Promise<ContentRpc[T]['response']>;
};

/** True for our own content scripts running in a web page tab. */
function isContentScriptSender(sender: Browser.runtime.MessageSender): boolean {
  return (
    sender.id === browser.runtime.id &&
    sender.tab?.id !== undefined &&
    sender.tab.id >= 0 && // -1: not a browser tab (developer tools, app windows)
    !(sender.url ?? '').startsWith('chrome-extension:')
  );
}

/** Background side of {@link ContentRpc}: validated requests from our content scripts only. */
export function onContentRequest(
  handlers: ContentHandlers,
  options: { onRejected?: (reason: string) => void } = {},
): () => void {
  const listener = (
    raw: unknown,
    sender: Browser.runtime.MessageSender,
    sendResponse: (response: unknown) => void,
  ): boolean => {
    if (!isContentScriptSender(sender) || !isContentRequest(raw)) return false;
    const handler = handlers[raw.type] as (
      request: ContentRequest,
      from: { tabId: number; url: string },
    ) => Promise<unknown>;
    handler(raw, { tabId: sender.tab!.id!, url: sender.tab?.url ?? sender.url ?? '' }).then(
      sendResponse,
      (error: unknown) => {
        options.onRejected?.(`handler failed for ${raw.type}: ${String(error)}`);
        sendResponse(undefined);
      },
    );
    return true;
  };
  return listen(listener);
}

/** True only for our own extension pages (popup/options), never for content scripts. */
export function isExtensionPageSender(
  sender: Browser.runtime.MessageSender,
  extensionId: string = browser.runtime.id,
): boolean {
  if (sender.id !== extensionId || sender.url === undefined) return false;
  try {
    // Compare protocol + host rather than `origin`: WHATWG URL reports "null" as the origin of
    // non-special schemes outside Chrome, which would make this check environment-dependent.
    const url = new URL(sender.url);
    return url.protocol === 'chrome-extension:' && url.host === extensionId;
  } catch {
    return false;
  }
}

export type UiHandlers = {
  [T in UiRequestType]: (
    request: UiRpc[T]['request'],
    sender: Browser.runtime.MessageSender,
  ) => UiResponse<T> | Promise<UiResponse<T>>;
};

/**
 * Background side: routes validated UI requests to `handlers`. Uses the `return true` +
 * `sendResponse` form, which every MV3 Chrome version supports for async replies.
 */
export function onUiRequest(
  handlers: UiHandlers,
  options: { onRejected?: (reason: string) => void } = {},
): () => void {
  const listener = (
    raw: unknown,
    sender: Browser.runtime.MessageSender,
    sendResponse: (response: unknown) => void,
  ): boolean => {
    if (!isExtensionPageSender(sender)) {
      // Content scripts' one-shot requests are handled by onContentRequest.
      if (!isContentRequest(raw)) options.onRejected?.('sender is not an extension page');
      return false;
    }
    if (!isUiRequest(raw)) {
      options.onRejected?.(`invalid request: ${describeType(raw)}`);
      return false;
    }
    // Any web page can embed this one; it may only ask for the PDF it shows.
    if (new URL(sender.url!).pathname === '/pdf-source.html' && raw.type !== 'pdf/source-url') {
      options.onRejected?.('request from the embedded PDF frame');
      return false;
    }
    if (raw.type === 'settings/update' || raw.type === 'settings/learning-mode') {
      const page = raw.type === 'settings/update' ? '/options.html' : '/popup.html';
      if ((sender.frameId ?? 0) !== 0 || new URL(sender.url!).pathname !== page) {
        options.onRejected?.('settings request from the wrong extension page');
        return false;
      }
    }
    const handler = handlers[raw.type] as (
      request: UiRequest,
      sender: Browser.runtime.MessageSender,
    ) => unknown;
    Promise.resolve()
      .then(() => handler(raw, sender))
      .then(sendResponse, (error: unknown) => {
        options.onRejected?.(`handler failed for ${raw.type}: ${String(error)}`);
        sendResponse(undefined);
      });
    return true;
  };
  return listen(listener);
}
