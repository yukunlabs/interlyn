import { defineContentScript } from 'wxt/utils/define-content-script';

import {
  PLAYER_ANSWER,
  PLAYER_ASK,
  type PlayerAnswer,
  type PlayerAsk,
} from '../src/shared/video-player';

interface CaptionTrack {
  languageCode?: string;
  kind?: string;
}
/** The parts of YouTube's own player used here. None of them is a documented interface. */
interface Player extends HTMLElement {
  getPlayerResponse?(): {
    videoDetails?: {
      videoId?: string;
      title?: string;
      shortDescription?: string;
      /** While it is being broadcast; not for its recording. */
      isLive?: boolean;
    };
    captions?: {
      playerCaptionsTracklistRenderer?: {
        captionTracks?: CaptionTrack[];
        audioTracks?: Array<{ defaultCaptionTrackIndex?: number }>;
        defaultAudioTrackIndex?: number;
      };
    };
  } | null;
  getAudioTrack?(): { getLanguageInfo?(): { getId?(): string } | null } | null;
  loadModule?(name: string): void;
  isSubtitlesOn?(): boolean;
  getOption?(module: string, name: string): unknown;
  setOption?(module: string, name: string, value: unknown): void;
}

const LOAD_TIMEOUT_MS = 8_000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const base = (lang: string | undefined) => (lang ?? '').split(/[-.]/)[0]!.toLowerCase();

/**
 * Runs in YouTube's own page, only once the reader turned subtitles on. It asks the player to
 * load the captions of the language being spoken, and reads what the player receives. It sends
 * no request itself.
 */
export default defineContentScript({
  registration: 'runtime',
  world: 'MAIN',
  main() {
    const page = window as Window & { interlynPlayer?: true };
    if (page.interlynPlayer) return;
    page.interlynPlayer = true;

    /**
     * The reader's own choice of captions, to put back. The player keeps what is on from video
     * to video, so it is noted once, before the first change, and not again for the next video.
     */
    let before: { videoId: string; on: boolean; track: unknown } | null = null;
    /** Only the latest request counts: the reader may skip through videos. */
    let latest = '';
    let last: { key: string; captions: string } | null = null;

    const player = () => document.querySelector<Player>('#movie_player');

    /** Passes on the captions the player receives while `run` makes it load them. */
    const capture = async (
      videoId: string,
      track: CaptionTrack,
      wanted: () => boolean,
      run: () => Promise<void>,
    ) => {
      let captions = '';
      const prototype = window.XMLHttpRequest.prototype;
      // eslint-disable-next-line @typescript-eslint/unbound-method -- called with its request below
      const open = prototype.open;
      const patched = function (this: XMLHttpRequest, ...args: unknown[]) {
        try {
          const url = new URL(String(args[1]), location.origin);
          const query = url.searchParams;
          if (
            url.pathname === '/api/timedtext' &&
            query.get('v') === videoId &&
            query.get('lang') === track.languageCode &&
            (query.get('kind') ?? '') === (track.kind ?? '') &&
            !query.has('tlang')
          )
            this.addEventListener('load', () => {
              if (this.responseType === '' || this.responseType === 'text')
                captions ||= this.responseText;
            });
        } catch {
          // Not an address: the player's own business.
        }
        return (open as (...values: unknown[]) => void).apply(this, args);
      };
      prototype.open = patched;
      try {
        await run();
        for (let waited = 0; !captions && wanted() && waited < LOAD_TIMEOUT_MS; waited += 50)
          await sleep(50);
      } finally {
        if (prototype.open === patched) prototype.open = open;
      }
      return captions;
    };

    const read = async (ask: Extract<PlayerAsk, { type: 'captions' }>): Promise<PlayerAnswer> => {
      const { id, videoId } = ask;
      const wanted = () => latest === id;
      const details = () => {
        const response = player()?.getPlayerResponse?.();
        return response?.videoDetails?.videoId === videoId ? response : null;
      };
      for (let waited = 0; !details() && wanted() && waited < LOAD_TIMEOUT_MS; waited += 100)
        await sleep(100);
      const current = player();
      const response = details();
      if (!current?.setOption || !response || !wanted()) return { id, ok: false, reason: 'failed' };
      if (response.videoDetails?.isLive) return { id, ok: false, reason: 'live' };

      const listed = response.captions?.playerCaptionsTracklistRenderer;
      const tracks = listed?.captionTracks ?? [];
      const automatic = tracks.filter((track) => track.kind === 'asr');
      // A video can have its voice in many languages. The captions follow the one that plays,
      // which the player calls undetermined for a moment after the page has loaded.
      const heard = () => {
        const lang = base(current.getAudioTrack?.()?.getLanguageInfo?.()?.getId?.());
        return lang === 'und' ? '' : lang;
      };
      if (automatic.length > 1)
        for (let waited = 0; !heard() && wanted() && waited < LOAD_TIMEOUT_MS; waited += 100)
          await sleep(100);
      // A video with one voice never names its language. Its automatic captions do, or else the
      // track the player would turn on by itself: the list is in alphabetical order.
      const usual = listed?.audioTracks?.[listed.defaultAudioTrackIndex ?? 0];
      const spoken =
        heard() ||
        base(automatic[0]?.languageCode) ||
        base((tracks[usual?.defaultCaptionTrackIndex ?? 0] ?? tracks[0])?.languageCode);
      const inLanguage = tracks.filter((track) => base(track.languageCode) === spoken);
      const made = inLanguage.find((track) => track.kind === 'asr');
      const written = inLanguage.find((track) => track.kind !== 'asr');
      const track = ask.automatic ? made : (written ?? made);
      if (!track) return { id, ok: false, reason: 'none' };

      const key = `${videoId} ${track.languageCode} ${track.kind}`;
      if (last?.key !== key) {
        if (!wanted()) return { id, ok: false, reason: 'failed' };
        before ??= {
          videoId,
          on: current.isSubtitlesOn?.() ?? false,
          track: current.getOption?.('captions', 'track'),
        };
        const captions = await capture(videoId, track, wanted, async () => {
          current.loadModule?.('captions');
          // Choosing the track that is already on would load nothing.
          current.setOption!('captions', 'track', {});
          await sleep(150);
          current.setOption!('captions', 'track', {
            languageCode: track.languageCode,
            ...(track.kind ? { kind: track.kind } : {}),
          });
        });
        if (!captions) return { id, ok: false, reason: 'failed' };
        last = { key, captions };
      }
      return {
        id,
        ok: true,
        video: {
          videoId,
          title: response.videoDetails?.title ?? '',
          description: response.videoDetails?.shortDescription ?? '',
          lang: track.languageCode ?? '',
          automatic: track === made,
          hasAutomatic: made !== undefined,
          captions: last.captions,
        },
      };
    };

    const restore = () => {
      const current = player();
      const same = current?.getPlayerResponse?.()?.videoDetails?.videoId === before?.videoId;
      // Another video may not have the same track. Captions were on and stay on there.
      if (before && (!before.on || same))
        current?.setOption?.('captions', 'track', before.on ? before.track : {});
      before = null;
    };

    /** One at a time: each request changes which captions the player has on. */
    let queue = Promise.resolve();
    document.addEventListener(PLAYER_ASK, (event) => {
      const { detail } = event as CustomEvent<unknown>;
      if (typeof detail !== 'string') return;
      const ask = JSON.parse(detail) as PlayerAsk;
      latest = ask.type === 'captions' ? ask.id : '';
      queue = queue.then(async () => {
        if (ask.type === 'restore') return restore();
        const answer = await read(ask).catch((): PlayerAnswer => ({
          id: ask.id,
          ok: false,
          reason: 'failed',
        }));
        document.dispatchEvent(new CustomEvent(PLAYER_ANSWER, { detail: JSON.stringify(answer) }));
      });
    });
  },
});
