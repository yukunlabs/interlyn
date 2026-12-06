import { sameLanguage } from '../core/languages';
import type { Logger } from '../shared/log';
import type { B2C, C2B } from '../shared/messages';
import type { HoverPoint } from '../shared/types';
import { createHoverLink, type HoverLink } from './hover-link';
import { createPageAdapter } from './page-adapter';
import type { PageView, TranslationSession } from './page-view';
import { applyTheme, clearTheme } from './renderer-theme';
import { createScrollSync, type ScrollSync } from './scroll-sync';
import { createSegmentTransport } from './segment-transport';

type Start = Extract<B2C, { type: 'page/start' }>;

/** Owns one mounted page and its text session across starts, restores and port reconnects. */
export function createPageController(
  doc: Document,
  send: (message: C2B) => void,
  log: Logger,
  isValid: () => boolean,
) {
  const open = createPageAdapter(doc);
  let view: PageView | undefined;
  let session: TranslationSession | undefined;
  let reading: AbortController | undefined;
  let hover: HoverLink | undefined;
  let scroll: ScrollSync | undefined;
  let lastPoint: HoverPoint | null = null;
  let appearance: Start['theme'] | undefined;
  const transport = createSegmentTransport(send, (reply) => session?.handle(reply));

  const follow = (point: HoverPoint | null) => {
    if (!view) return;
    lastPoint = point;
    const paint = () =>
      hover?.showRemote(point, session?.mode === 'replace' ? 'translation' : 'source');
    if (view?.followHover) view.followHover(point, paint);
    else paint();
  };

  const stop = (options?: { notify?: boolean; restore?: boolean }) => {
    reading?.abort();
    reading = undefined;
    hover?.stop();
    hover = undefined;
    scroll?.stop();
    scroll = undefined;
    session?.stop(options);
    session = undefined;
    view?.close?.(options?.restore === true);
    view = undefined;
    lastPoint = null;
    appearance = undefined;
    clearTheme(doc);
  };

  const start = async ({ mode, targetLang, style, theme }: Start) => {
    if (view) stop();
    appearance = theme;
    const controller = new AbortController();
    reading = controller;
    const emitHover = (point: HoverPoint | null) => {
      if (lastPoint) {
        lastPoint = null;
        if (view?.text) view.followHover?.(null, () => {});
      }
      send({ type: 'split/hover', point });
    };
    const mounted = open({
      mode,
      targetLang,
      signal: controller.signal,
      emitHover,
      showOriginalPage: (page) => send({ type: 'split/pdf-page', page }),
    });
    view = mounted;
    if (!mounted.text) return;
    const source = await mounted.text.language;
    if (controller.signal.aborted || !isValid() || source === null) return;
    if (mode !== 'source' && sameLanguage(source, targetLang)) {
      stop();
      send({ type: 'page/skipped', lang: source });
      return;
    }
    const {
      translation: current,
      textLocations,
      scrollBoxes,
    } = mounted.text.createSession({ log, send: transport.send });
    session = current;
    applyTheme(doc, appearance ?? theme);
    current.start(mode, style, { source, target: targetLang });
    const split = mode !== 'inline';
    if (textLocations) {
      hover = createHoverLink({
        doc,
        observeRoots: (added, removed) => textLocations.observeRoots(added, removed),
        locate: (node) => textLocations.locate(node),
        textNodes: (id, side) => textLocations.textNodes(id, side),
        languages: () => current.languages,
        linkLocally: !split,
        ...(mounted.revealRange ? { revealRemote: mounted.revealRange } : {}),
        ...(split ? { onLocalHover: emitHover } : {}),
      });
      hover.start();
      if (lastPoint) follow(lastPoint);
    }
    if (split && scrollBoxes && doc.defaultView) {
      scroll = createScrollSync({
        win: doc.defaultView,
        boxes: scrollBoxes,
        send: (anchor) => send({ type: 'split/scroll', anchor }),
      });
      scroll.start();
    }
  };

  return {
    get session() {
      return session;
    },
    stop,
    resume() {
      session?.resume();
    },
    receive(message: B2C) {
      switch (message.type) {
        case 'page/start':
          void start(message);
          break;
        case 'page/theme':
          appearance = message.theme;
          if (session?.active) applyTheme(doc, message.theme);
          break;
        case 'page/restore':
          stop({ restore: true });
          break;
        case 'segment/result':
        case 'segment/error':
          transport.receive(message);
          break;
        case 'split/hover':
          follow(message.point);
          break;
        case 'split/scroll':
          scroll?.apply(message.anchor);
          break;
        case 'split/pdf-page':
          view?.goToPage?.(message.page);
          break;
      }
    },
  };
}
