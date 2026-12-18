import { defineContentScript } from 'wxt/utils/define-content-script';

import { createSelectionTranslator } from '../src/content/selection';
import { claimSelection, selectionClaimed } from '../src/content/selection-owner';
import { onFrameSelection } from '../src/shared/messages';

/** Handles selections in the current frame. The background can register it for all permitted
 * sites or inject it into the frame where a reader used the context menu. */
export default defineContentScript({
  registration: 'runtime',
  noScriptStartedPostMessage: true,
  main(ctx) {
    if (selectionClaimed()) return;
    const isValid = () => ctx.isValid;
    const translator = claimSelection(
      createSelectionTranslator({ doc: document, isValid }),
      isValid,
      onFrameSelection,
    );
    ctx.onInvalidated(() => translator.stop());
  },
});
