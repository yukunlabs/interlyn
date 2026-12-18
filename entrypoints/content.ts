import { defineContentScript } from 'wxt/utils/define-content-script';

import { createBackgroundLink } from '../src/content/background-link';
import { createPageController } from '../src/content/page-controller';
import { setReveal } from '../src/content/renderer-theme';
import { createSelectionTranslator } from '../src/content/selection';
import { claimSelection } from '../src/content/selection-owner';
import { detectPageLanguage } from '../src/content/language';
import { TRANSLATION_TAG } from '../src/shared/inline-style';
import { createLogger } from '../src/shared/log';
import {
  connectToBackground,
  onFrameSelection,
  onSplitDelivery,
  type B2C,
} from '../src/shared/messages';

/** Page errors that point at a framework fighting our text replacement. */
const DOM_CONFLICT =
  /removeChild|insertBefore|replaceChild|NotFoundError|not a child of this node/i;

/**
 * Not declared in the manifest: the background injects this file with
 * `scripting.executeScript` after a user gesture grants `activeTab` (or, for the right tab of a
 * split view, with the site's host permission).
 *
 * Re-injection is safe: WXT's ContentScriptContext invalidates the previous instance
 * synchronously when a new one starts; that instance restores the page and closes its Port.
 */
export default defineContentScript({
  registration: 'runtime',
  // Only WXT's in-document CustomEvent is needed to retire older instances; skip the extra
  // window.postMessage broadcast that every page script could observe.
  noScriptStartedPostMessage: true,
  main(ctx) {
    const log = createLogger('content');
    const link = createBackgroundLink({
      log,
      // Reading ctx.isValid also fires ctx.onInvalidated (below) when the extension is gone.
      isContextValid: () => ctx.isValid,
      connect: () =>
        connectToBackground({
          onInvalidMessage: (type) => log.warn('dropped invalid background message', { type }),
        }),
    });
    const page = createPageController(
      document,
      (message) => link.send(message),
      log,
      () => ctx.isValid,
    );

    // Selection translation works on any page our script runs in.
    // The selection-only script (on every page) usually runs here already: this one takes over.
    // After an extension reload or update, a new selection-only script (another entry point,
    // possibly in a fresh isolated world) may not retire this one: the reader's next selection
    // does, through `isValid`.
    const selection = claimSelection(
      createSelectionTranslator({
        doc: document,
        isValid: () => ctx.isValid,
        // Detected once per page: the session's result when it has one.
        pageLanguage: () =>
          page.session?.active
            ? Promise.resolve(page.session.languages.source)
            : detectPageLanguage(document),
        // The split view's right page is all translation.
        isTranslation: (node) =>
          page.session?.mode === 'replace' ||
          (node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement)?.closest(
            TRANSLATION_TAG,
          ) != null,
      }),
      () => ctx.isValid,
      onFrameSelection,
    );

    // Learning mode: holding ⌥ / Alt shows every translation.
    const onRevealKey = (event: KeyboardEvent) => {
      if (event.key === 'Alt')
        setReveal(document, event.type === 'keydown' && !!page.session?.active);
    };
    const onBlur = () => setReveal(document, false);
    window.addEventListener('keydown', onRevealKey, true);
    window.addEventListener('keyup', onRevealKey, true);
    window.addEventListener('blur', onBlur);

    // Error boundary for the split view's replaced page: restore it at the first sign of conflict.
    const onPageError = (event: ErrorEvent) => {
      if (page.session?.mode !== 'replace' || !DOM_CONFLICT.test(event.message ?? '')) return;
      log.warn('page error after text replacement; restoring the original');
      page.stop();
      link.send({ type: 'page/failed', reason: 'dom_conflict' });
    };
    window.addEventListener('error', onPageError);

    link.setOnReconnect(() => page.resume());
    const receive = (message: B2C) => {
      if (message.type === 'selection/show') selection.translateNow(message.text);
      else page.receive(message);
    };
    link.onMessage(receive);
    const stopDelivery = onSplitDelivery((message) => {
      if (!ctx.isValid) return;
      if (!link.connected && message.type !== 'page/restore') link.ensureConnected();
      receive(message);
    });

    ctx.onInvalidated(() => {
      // A newer instance (or an extension reload) took over: restore the page quietly; the
      // background stops the job when this instance's Port closes.
      window.removeEventListener('error', onPageError);
      window.removeEventListener('keydown', onRevealKey, true);
      window.removeEventListener('keyup', onRevealKey, true);
      window.removeEventListener('blur', onBlur);
      stopDelivery();
      selection.stop();
      page.stop({ notify: false });
      link.dispose();
    });
    link.ensureConnected();
  },
});
