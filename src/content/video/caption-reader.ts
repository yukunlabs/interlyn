/** Reads the captions of a video through the script in YouTube's page (player.content.ts). */

import { hasPunctuation, parseCaptions } from '../../core/captions';
import { randomId } from '../../shared/random-id';
import {
  parsePlayerAnswer,
  PLAYER_ANSWER,
  PLAYER_ASK,
  type PlayerAnswer,
  type PlayerAsk,
  type PlayerCaptions,
  type PlayerFailure,
} from '../../shared/video-player';

const ANSWER_TIMEOUT_MS = 20_000;

export interface VideoCaptions {
  video: PlayerCaptions;
  words: NonNullable<ReturnType<typeof parseCaptions>>;
}

export interface CaptionReader {
  /** The best captions there are: written ones, unless they lack punctuation. */
  read(videoId: string, signal: AbortSignal): Promise<VideoCaptions | PlayerFailure>;
  /** Puts the player's captions back as the reader had them. */
  restore(): void;
}

export function createCaptionReader(doc: Document): CaptionReader {
  const tell = (ask: PlayerAsk) =>
    doc.dispatchEvent(new CustomEvent(PLAYER_ASK, { detail: JSON.stringify(ask) }));

  const ask = (videoId: string, automatic: boolean, signal: AbortSignal) =>
    new Promise<PlayerAnswer>((resolve) => {
      const id = randomId();
      const done = (answer: PlayerAnswer) => {
        clearTimeout(timeout);
        doc.removeEventListener(PLAYER_ANSWER, listen);
        signal.removeEventListener('abort', failed);
        resolve(answer);
      };
      const failed = () => done({ id, ok: false, reason: 'failed' });
      const listen = (event: Event) => {
        const answer = parsePlayerAnswer((event as CustomEvent<unknown>).detail);
        if (answer?.id === id) done(answer);
      };
      const timeout = setTimeout(failed, ANSWER_TIMEOUT_MS);
      doc.addEventListener(PLAYER_ANSWER, listen);
      signal.addEventListener('abort', failed);
      tell({ type: 'captions', id, videoId, automatic });
    });

  return {
    async read(videoId, signal) {
      const answer = await ask(videoId, false, signal);
      if (!answer.ok) return answer.reason;
      const words = parseCaptions(answer.video.captions);
      if (!words) return 'failed';
      if (!answer.video.automatic && answer.video.hasAutomatic && !hasPunctuation(words)) {
        const other = await ask(videoId, true, signal);
        const better = other.ok ? parseCaptions(other.video.captions) : null;
        if (other.ok && better && hasPunctuation(better))
          return { video: other.video, words: better };
      }
      return { video: answer.video, words };
    },
    restore: () => void tell({ type: 'restore' }),
  };
}
