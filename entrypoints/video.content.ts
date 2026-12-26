import { defineContentScript } from 'wxt/utils/define-content-script';

import { createVideoController } from '../src/content/video/video-controller';
import { createLogger } from '../src/shared/log';

/** Subtitles in two languages on YouTube. The background registers it for that site only. */
export default defineContentScript({
  registration: 'runtime',
  noScriptStartedPostMessage: true,
  main(ctx) {
    if (window.top !== window) return;
    const controller = createVideoController({
      doc: document,
      log: createLogger('content'),
      isValid: () => ctx.isValid,
    });
    controller.start();
    ctx.onInvalidated(() => controller.stop());
  },
});
