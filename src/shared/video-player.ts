/**
 * What the script inside YouTube's page and our own content script tell each other, as JSON in
 * DOM events. The page can read and fake these: they carry nothing private, and are checked.
 */

export const PLAYER_ASK = 'interlyn:player-ask';
export const PLAYER_ANSWER = 'interlyn:player-answer';

export type PlayerAsk =
  /** `automatic`: YouTube's own captions, even if someone wrote captions in this language. */
  { type: 'captions'; id: string; videoId: string; automatic: boolean } | { type: 'restore' };

export interface PlayerCaptions {
  videoId: string;
  title: string;
  description: string;
  /** The language spoken in the audio that is playing. */
  lang: string;
  automatic: boolean;
  /** Captions made by YouTube exist in this language. */
  hasAutomatic: boolean;
  /** The caption file as the player received it (`json3`). */
  captions: string;
}

/** `none`: no captions in the video's language. `live`: still being broadcast. */
const PLAYER_FAILURES = ['none', 'live', 'failed'] as const;
export type PlayerFailure = (typeof PLAYER_FAILURES)[number];

export type PlayerAnswer = { id: string } & (
  { ok: true; video: PlayerCaptions } | { ok: false; reason: PlayerFailure }
);

const MAX_CAPTION_CHARS = 30_000_000;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

export function parsePlayerAnswer(detail: unknown): PlayerAnswer | null {
  if (typeof detail !== 'string' || detail.length > MAX_CAPTION_CHARS) return null;
  let value: unknown;
  try {
    value = JSON.parse(detail);
  } catch {
    return null;
  }
  if (!isRecord(value) || typeof value.id !== 'string') return null;
  if (value.ok === false)
    return {
      id: value.id,
      ok: false,
      reason: PLAYER_FAILURES.find((reason) => reason === value.reason) ?? 'failed',
    };
  const { video } = value;
  if (value.ok !== true || !isRecord(video)) return null;
  const { videoId, title, description, lang, captions } = video;
  if (
    typeof videoId !== 'string' ||
    typeof title !== 'string' ||
    typeof description !== 'string' ||
    typeof lang !== 'string' ||
    typeof captions !== 'string'
  )
    return null;
  return {
    id: value.id,
    ok: true,
    video: {
      videoId,
      title,
      description,
      lang,
      captions,
      automatic: video.automatic === true,
      hasAutomatic: video.hasAutomatic === true,
    },
  };
}
