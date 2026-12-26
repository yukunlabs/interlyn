/** Keeps the button in YouTube's player, and shows subtitles for the video that is open. */

import { canonicalLanguage, sameLanguage } from '../../core/languages';
import type { Logger } from '../../shared/log';
import { onVideoSettingsChanged, sendContentRequest } from '../../shared/messages';
import type { VideoConfig } from '../../shared/messages/types';
import type { PlayerFailure } from '../../shared/video-player';
import { createBilingualSubtitles, type BilingualSubtitles } from './bilingual-subtitles';
import { createCaptionReader } from './caption-reader';
import { paintButton, placeButton, removeButton } from './player-button';
import { createSubtitleView } from './subtitle-view';

const TICK_MS = 100;
/** Without subtitles, only the button has to be kept in the player. */
const IDLE_TICK_MS = 1_000;
const NOTE_MS = 8_000;

const PROBLEMS: Record<PlayerFailure, string> = {
  none: 'This video has no captions to translate.',
  live: 'Live videos cannot be translated.',
  failed: 'Interlyn could not read the captions. Showing YouTube\u2019s own.',
};

export function createVideoController(deps: {
  doc: Document;
  log: Logger;
  isValid: () => boolean;
}): { start(): void; stop(): void } {
  const { doc, log } = deps;
  const win = doc.defaultView!;
  const reader = createCaptionReader(doc);
  let config: VideoConfig | null = null;
  /** While the reader's click is on its way, no older answer about the settings counts. */
  let switching = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let unlisten = () => {};
  /** The video being shown with subtitles, or tried. */
  let current: { id: string; controller: AbortController; subtitles?: BilingualSubtitles } | null =
    null;

  const videoId = () =>
    win.location.pathname === '/watch' ? new URLSearchParams(win.location.search).get('v') : null;

  /** `restore`: no other video's captions are read next. */
  const close = (restore: boolean) => {
    if (!current) return;
    current.controller.abort();
    current = null;
    if (restore) reader.restore();
  };

  /** Shows a problem for a moment over YouTube's own captions, which come back. */
  const giveUp = (surface: HTMLElement, text: string, signal: AbortSignal) => {
    reader.restore();
    const view = createSubtitleView(surface);
    view.note(text);
    const timeout = setTimeout(() => view.remove(), NOTE_MS);
    signal.addEventListener('abort', () => {
      clearTimeout(timeout);
      view.remove();
    });
  };

  const open = async (id: string, surface: HTMLElement) => {
    const mine: NonNullable<typeof current> = { id, controller: new AbortController() };
    current = mine;
    const { signal } = mine.controller;
    await sendContentRequest<'video/attach'>({ type: 'video/attach' });
    // The player reads captions of the video, not of the ad before it.
    while (!signal.aborted && surface.classList.contains('ad-showing'))
      await new Promise((resolve) => setTimeout(resolve, 300));
    if (signal.aborted) return;
    const captions = await reader.read(id, signal);
    if (signal.aborted || !config) return;
    if (typeof captions === 'string') {
      log.warn('no captions for this video', { reason: captions });
      return giveUp(surface, PROBLEMS[captions], signal);
    }
    const lang = canonicalLanguage(captions.video.lang);
    if (sameLanguage(lang, config.targetLang)) return reader.restore();
    log.info('captions read', { automatic: captions.video.automatic });
    const subtitles = createBilingualSubtitles({
      doc,
      isValid: deps.isValid,
      surface,
      captions,
      lang,
    });
    subtitles.view.setLearning(config.learning);
    subtitles.view.setFont(config.font);
    signal.addEventListener('abort', () => subtitles.remove());
    mine.subtitles = subtitles;
    tick();
  };

  const apply = (next: VideoConfig) => {
    const retarget = config !== null && config.targetLang !== next.targetLang;
    config = next;
    if (!next.on || retarget) close(true);
    if (!next.button) removeButton(doc);
    current?.subtitles?.view.setLearning(next.learning);
    current?.subtitles?.view.setFont(next.font);
    tick();
  };

  const toggle = async () => {
    if (!config) return;
    const on = !config.on;
    switching += 1;
    try {
      apply({ ...config, on });
      const answer = await sendContentRequest<'video/config'>({ type: 'video/config', on });
      if (running && switching === 1) apply(answer);
    } finally {
      switching -= 1;
    }
  };

  /** The settings may have changed in Settings, with a key, or in another tab. */
  const refresh = async () => {
    if (!deps.isValid()) return stop();
    const answer = await sendContentRequest<'video/config'>({ type: 'video/config' });
    if (running && switching === 0) apply(answer);
  };
  const refreshed = () =>
    void refresh().catch((error: unknown) => {
      log.warn('no answer about subtitles', { error: String(error) });
      tick();
    });
  const onVisible = () => {
    if (!doc.hidden) refreshed();
  };

  const tick = () => {
    clearTimeout(timer);
    if (!running) return;
    if (!deps.isValid()) return stop();
    // Nobody sees the subtitles of a hidden tab: nothing is read or translated for it.
    if (!config?.button || doc.hidden) return;
    try {
      const surface = doc.querySelector<HTMLElement>('#movie_player');
      const id = videoId();
      if (surface && id) {
        const button = placeButton(surface, () => {
          void toggle().catch((error: unknown) =>
            log.warn('switching subtitles failed', { error: String(error) }),
          );
        });
        if (button) paintButton(button, config.on);
      }
      if (current && current.id !== id) close(id === null);
      if (config.on && id && surface && !current)
        void open(id, surface).catch((error: unknown) =>
          log.warn('subtitles failed', { error: String(error) }),
        );
      current?.subtitles?.update();
    } catch (error) {
      log.warn('subtitle update failed', { error: String(error) });
    }
    timer = setTimeout(tick, current?.subtitles ? TICK_MS : IDLE_TICK_MS);
  };

  const stop = () => {
    if (!running) return;
    running = false;
    doc.removeEventListener('visibilitychange', onVisible);
    unlisten();
    clearTimeout(timer);
    close(true);
    removeButton(doc);
  };

  return {
    start() {
      running = true;
      doc.addEventListener('visibilitychange', onVisible);
      unlisten = onVideoSettingsChanged(refreshed);
      refreshed();
    },
    stop,
  };
}
