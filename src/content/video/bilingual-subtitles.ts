/** The subtitles of one video: what is on screen now, its translation, and the words in it. */

import {
  captionScreens,
  screenAt,
  translationSpan,
  type CaptionScreen,
} from '../../core/caption-screens';
import { captionSentences } from '../../core/captions';
import { linksWithin, type WordLink } from '../../core/word-links';
import { connectVideo, type TypedPort } from '../../shared/messages';
import type { VideoDown, VideoUp } from '../../shared/messages/types';
import { createSelectionTranslator } from '../selection';
import type { VideoCaptions } from './caption-reader';
import { createSubtitleSession, type SubtitleSession } from './subtitle-session';
import { createSubtitleView, type SubtitleView } from './subtitle-view';

export interface BilingualSubtitles {
  view: SubtitleView;
  /** Shows what is being said now, and asks for what comes next. */
  update(): void;
  remove(): void;
}

export function createBilingualSubtitles(deps: {
  doc: Document;
  isValid: () => boolean;
  /** YouTube's player element. */
  surface: HTMLElement;
  captions: VideoCaptions;
  /** The language of the captions, in its canonical form. */
  lang: string;
}): BilingualSubtitles {
  const { doc, surface, lang } = deps;
  const { video, words } = deps.captions;
  const sentences = captionSentences(words, lang);
  const screens = captionScreens(sentences);
  const playing = () => surface.querySelector('video');

  /** The subtitle whose words are being explained. */
  let explained: CaptionScreen | null = null;
  const explainer = createSelectionTranslator({
    doc,
    isValid: deps.isValid,
    selections: false,
    onClose: () => {
      explained = null;
      view.clearChoice();
    },
  });

  const view = createSubtitleView(surface, {
    lang,
    onChoose: ({ text, rect }) => {
      const player = playing();
      const screen = player && screenAt(screens, player.currentTime * 1000);
      if (!screen) return;
      // Time to read: it goes on when the reader presses play.
      player.pause();
      explained = screen;
      const { sentence } = screen;
      const translation = session.translation(sentence);
      explainer.explain({
        text,
        rect,
        sentence: sentences[sentence]!.text,
        context: sentences
          .slice(Math.max(0, sentence - 1), sentence + 2)
          .map((one) => one.text)
          .join('\n'),
        ...(translation ? { translation } : {}),
        at: Math.floor(screen.start / 1000),
        onMatch: (match) => view.match(match),
      });
    },
  });
  explainer.start();

  let port: TypedPort<VideoDown, VideoUp> | null = null;
  const session: SubtitleSession = createSubtitleSession(
    {
      url: `https://www.youtube.com/watch?v=${video.videoId}`,
      title: video.title,
      description: video.description,
      lang,
      sentences,
    },
    (message) => {
      if (!port?.connected) {
        if (message.type === 'job/stop') return;
        const opened = connectVideo();
        port = opened;
        opened.onMessage((reply) => {
          session.receive(reply);
          if (reply.type === 'video/stopped') view.note(reply.message);
        });
        opened.onDisconnect(() => {
          if (port === opened) session.disconnected();
        });
      }
      port.post(message);
    },
  );

  /** The links of what is on screen: worked out once, not at every update. */
  let visible: {
    screen?: CaptionScreen;
    all?: readonly WordLink[] | undefined;
    links?: WordLink[] | undefined;
  } = {};

  return {
    view,
    update() {
      view.refresh();
      const player = playing();
      if (!player || surface.classList.contains('ad-showing')) return;
      const time = player.currentTime * 1000;
      session.follow(time, player.playbackRate);
      const screen = screenAt(screens, time);
      if (explained && (explained !== screen || !player.paused)) explainer.close();
      const translation = screen ? session.translation(screen.sentence) : undefined;
      if (!screen || !translation) return view.show(screen?.text ?? '', '');
      const span = translationSpan(translation, screen);
      const all = session.links(screen.sentence);
      if (visible.screen !== screen || visible.all !== all) {
        const { offset, text } = screen;
        visible = {
          screen,
          all,
          links: all && linksWithin(all, [offset, offset + text.length], span),
        };
      }
      view.show(screen.text, translation.slice(...span), visible.links);
    },
    remove() {
      session.stop();
      port?.disconnect();
      explainer.stop();
      view.remove();
    },
  };
}
