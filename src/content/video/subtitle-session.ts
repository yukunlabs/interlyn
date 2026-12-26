/**
 * The translation of one video's captions, in step with what is playing: what is about to be
 * spoken first, then a few minutes ahead, and nothing beyond that.
 */

import type { CaptionSentence } from '../../core/captions';
import { escapeText, toPlainText } from '../../core/serializer';
import { resolveLinks, type WordLink } from '../../core/word-links';
import type { VideoDown, VideoUp } from '../../shared/messages/types';
import { LIMITS } from '../../shared/messages/limits';
import { randomId } from '../../shared/random-id';

/** Translated at once, before the whole video was read through. */
const NOW_MS = 30_000;
/** Still untranslated this shortly before it is spoken: ask again, without waiting. */
const LATE_MS = 12_000;
const AHEAD_MS = 180_000;
/** Ask for more when less than this is prepared, so that requests stay few and large. */
const REFILL_MS = 120_000;
const MAX_TRIES = 2;
/** The words of what is spoken this soon are linked to those of its translation. */
const LINK_MS = 75_000;
const LINK_REFILL_MS = 30_000;
/** Few enough to be answered soon, enough to be worth a request. */
const LINK_FIRST = 4;
/**
 * Longer transcripts are translated in chapters of this size: each is read through whole. The
 * overlap gives the first and last sentences of a chapter their context.
 */
const CHAPTER_CHARS = 40_000;
const OVERLAP_CHARS = 3_000;
const WHOLE_CHARS = CHAPTER_CHARS + 2 * OVERLAP_CHARS;

export interface VideoText {
  url: string;
  title: string;
  description: string;
  lang: string;
  sentences: readonly CaptionSentence[];
}

interface Line {
  state: 'new' | 'ahead' | 'now' | 'done' | 'failed';
  tries: number;
  chapter: number;
  translation?: string;
  links?: WordLink[];
  linksAsked?: boolean;
}

export interface SubtitleSession {
  /** Requests what will be needed from `time` (ms) on. */
  follow(time: number, rate?: number): void;
  translation(sentence: number): string | undefined;
  /** Which words of the sentence became which of its translation, once known. */
  links(sentence: number): readonly WordLink[] | undefined;
  receive(message: VideoDown): void;
  /** The background went away (Chrome recycles it): what was asked is asked again. */
  disconnected(): void;
  stop(): void;
}

export function createSubtitleSession(
  video: VideoText,
  send: (message: VideoUp) => void,
  newJobId: () => string = randomId,
): SubtitleSession {
  const { sentences } = video;
  const text = sentences.map((sentence) => sentence.text).join('\n');
  const whole = text.length <= WHOLE_CHARS;
  let offset = 0;
  const lines = sentences.map((sentence): Line => {
    const chapter = whole ? 0 : Math.floor(offset / CHAPTER_CHARS);
    offset += sentence.text.length + 1;
    return { state: 'new', tries: 0, chapter };
  });
  const outline = video.description
    .split('\n')
    .map((line) => line.trim().slice(0, LIMITS.outlineItemLength))
    .filter(Boolean)
    .slice(0, LIMITS.outlineItems);
  let job: { id: string; chapter: number } | null = null;
  let stopped = false;

  /** No job works on what was asked any more: it can be asked again. */
  const forgetJob = () => {
    job = null;
    for (const line of lines) {
      if (line.state === 'ahead' || line.state === 'now') line.state = 'new';
      if (!line.links) line.linksAsked = false;
    }
  };

  const startJob = (chapter: number) => {
    forgetJob();
    job = { id: newJobId(), chapter };
    const from = Math.max(0, chapter * CHAPTER_CHARS - OVERLAP_CHARS);
    send({
      type: 'job/start',
      jobId: job.id,
      mode: 'inline',
      style: 'fluent',
      doc: {
        url: video.url,
        title: video.title.slice(0, LIMITS.titleLength),
        outline,
        mainText: whole ? text : text.slice(from, (chapter + 1) * CHAPTER_CHARS + OVERLAP_CHARS),
        lang: video.lang,
      },
    });
  };

  const request = (indexes: number[], priority: 'viewport' | 'background') => {
    for (let i = 0; i < indexes.length; i += LIMITS.segmentsPerRequest) {
      const part = indexes.slice(i, i + LIMITS.segmentsPerRequest);
      for (const index of part) lines[index]!.state = priority === 'viewport' ? 'now' : 'ahead';
      send({
        type: 'segments/request',
        jobId: job!.id,
        priority,
        segments: part.map((index) => ({
          id: `c${index}`,
          kind: 'block',
          source: escapeText(sentences[index]!.text).slice(0, LIMITS.sourceLength),
          placeholders: {},
        })),
      });
    }
  };

  /** Asks for the word links of what is translated and comes soon, a few sentences at a time. */
  const followLinks = (time: number, speed: number) => {
    if (!job) return;
    const soon: number[] = [];
    let coming = false;
    for (let i = 0; i < sentences.length; i++) {
      const { start, end } = sentences[i]!;
      if (start >= time + LINK_MS * speed) break;
      if (end <= time) continue;
      const line = lines[i]!;
      if (line.state === 'done' && !line.linksAsked) soon.push(i);
      if (line.state === 'now') coming = true;
    }
    const first = soon[0];
    if (first === undefined || sentences[first]!.start >= time + LINK_REFILL_MS * speed) return;
    if (coming && soon.length < LINK_FIRST) return;
    const asked = soon
      .slice(0, LIMITS.linkedPerRequest)
      .filter((i) => sentences[i]!.text.length <= LIMITS.linkedLength);
    for (const i of soon) lines[i]!.linksAsked = true;
    if (asked.length === 0) return;
    send({
      type: 'links/request',
      jobId: job.id,
      lines: asked.map((i) => ({
        id: `c${i}`,
        source: sentences[i]!.text,
        translation: lines[i]!.translation!.slice(0, LIMITS.linkedLength),
      })),
    });
  };

  const lineOf = (id: string) => lines[Number(/^c(\d+)$/.exec(id)?.[1] ?? -1)];

  return {
    follow(time, rate = 1) {
      if (stopped) return;
      const speed = Math.max(1, rate);
      followLinks(time, speed);
      const open: number[] = [];
      for (let i = 0; i < sentences.length; i++) {
        const { start, end } = sentences[i]!;
        if (start >= time + AHEAD_MS * speed) break;
        const { state } = lines[i]!;
        if (end > time && state !== 'done' && state !== 'failed') open.push(i);
      }
      if (open.length === 0) return;
      const { chapter } = lines[open[0]!]!;
      const mine = open.filter((i) => lines[i]!.chapter === chapter);
      const within = (i: number, ms: number) => sentences[i]!.start < time + ms * speed;
      // Late ones take the rest of the next half minute along: sentence by sentence they would
      // each be a request, translated without what is said around them.
      const late = mine.some((i) => lines[i]!.state === 'ahead' && within(i, LATE_MS));
      const urgent = mine.filter((i) => {
        const { state } = lines[i]!;
        return within(i, NOW_MS) && (state === 'new' || (late && state === 'ahead'));
      });
      const later = mine.filter((i) => lines[i]!.state === 'new' && !within(i, NOW_MS));
      const refill = later.length > 0 && within(later[0]!, REFILL_MS);
      if (urgent.length === 0 && !refill) return;
      if (job?.chapter !== chapter) startJob(chapter);
      if (urgent.length > 0) request(urgent, 'viewport');
      if (refill) request(later, 'background');
    },
    translation: (sentence) => lines[sentence]?.translation,
    links: (sentence) => lines[sentence]?.links,
    receive(message) {
      if (message.type === 'video/stopped') {
        stopped = true;
        return;
      }
      if (message.jobId !== job?.id) return;
      if (message.type === 'links/result') {
        const line = lineOf(message.id);
        const sentence = sentences[Number(message.id.slice(1))];
        if (line?.translation && sentence)
          line.links = resolveLinks(sentence.text, line.translation, message.pairs);
        return;
      }
      if (message.type === 'segment/result') {
        const line = lineOf(message.result.id);
        const translation = toPlainText(message.result.translated).trim();
        // Asked for twice when it was late: what is on screen stays as it is.
        if (!line || line.state === 'done' || !translation) return;
        line.translation = translation;
        line.state = 'done';
        return;
      }
      if (message.error === 'job_not_found') {
        forgetJob();
        return;
      }
      const line = lineOf(message.id);
      if (!line || line.state === 'done') return;
      line.tries += 1;
      line.state = line.tries < MAX_TRIES ? 'new' : 'failed';
    },
    disconnected: forgetJob,
    stop() {
      stopped = true;
      if (job) send({ type: 'job/stop', jobId: job.id });
      job = null;
    },
  };
}
