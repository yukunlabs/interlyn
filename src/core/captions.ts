/**
 * Video captions as whole sentences.
 *
 * Captions arrive in fragments cut to fit the screen, often in the middle of a sentence. Each
 * sentence is put together again with the time of every word, so that it can be translated whole
 * and shown while it is spoken. Pure logic (no DOM); the captions are untrusted.
 */

import { sentenceSpans } from './sentences';

export interface CaptionWord {
  text: string;
  /** Milliseconds from the start of the video. */
  start: number;
  end: number;
  /** Never belongs to the words before it: another speaker, or a sound came between. */
  newTurn?: true;
}

export interface CaptionSentence {
  text: string;
  start: number;
  end: number;
  words: CaptionWord[];
}

/** Silence that ends a sentence, whatever the punctuation says. */
const LONG_SILENCE_MS = 4_000;
/** A sentence beyond this is split even in captions with punctuation: some stretch lacks it. */
const MAX_WORDS = 70;
/** Longest sentence made from captions without punctuation. */
const MAX_WORDS_UNPUNCTUATED = 24;
/** Fewer sentence marks than one in this many words: the captions have no real punctuation. */
const WORDS_PER_MARK = 50;
/** A sound label ("[door closes]") is at most this many words. */
const MAX_LABEL_WORDS = 6;

const UNSPACED = /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/;
const SENTENCE_END = /[.?!\u2026\u3002\uff01\uff1f]["'\u201d\u2019)\]\u300d\u300f\uff09]*$/;
const CLAUSE_END = /[,;:\u2014\uff0c\u3001\uff1b\uff1a]$/;
/** Where English speech without punctuation tends to begin a new clause. */
const CLAUSE_START = /^(?:and|but|so|because|now|then|if|when|while|which|let's|okay|well)$/i;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;
const time = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** How long saying a word takes at most: its caption may stay on the screen for longer. */
const spokenMs = (text: string) =>
  UNSPACED.test(text) ? 250 + 250 * text.length : 300 + 70 * text.length;

interface Piece {
  text: string;
  start: number;
  end: number;
  newTurn: boolean;
}

/** The timed pieces of text in a player's caption file (`json3`), or null if it is not one. */
function readPieces(json: string): Piece[] | null {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isRecord(data) || !Array.isArray(data.events)) return null;
  const lines: Array<{ start: number; end: number; parts: Omit<Piece, 'end'>[] }> = [];
  for (const event of data.events as unknown[]) {
    if (!isRecord(event) || !time(event.tStartMs) || !Array.isArray(event.segs)) continue;
    const start = event.tStartMs;
    const parts: Omit<Piece, 'end'>[] = [];
    for (const part of event.segs as unknown[]) {
      if (!isRecord(part) || typeof part.utf8 !== 'string' || !part.utf8.trim()) continue;
      parts.push({
        text: part.utf8,
        start: start + (time(part.tOffsetMs) ? part.tOffsetMs : 0),
        newTurn: !!part.isSpeakerChange,
      });
    }
    const lasts = time(event.dDurationMs) ? event.dDurationMs : 0;
    if (parts.length > 0) lines.push({ start, end: start + lasts, parts });
  }
  lines.sort((a, b) => a.start - b.start);
  return lines.flatMap(({ end, parts }, i) => {
    // The next caption often appears while this one is still on the screen.
    const until = Math.min(end, lines[i + 1]?.start ?? Infinity);
    return parts.map((part, j) => ({
      ...part,
      end: Math.max(part.start, parts[j + 1]?.start ?? until),
    }));
  });
}

/** The words of a caption file in order, each with its time; null if there are none. */
export function parseCaptions(json: string): CaptionWord[] | null {
  const words: CaptionWord[] = [];
  let newTurn = false;
  /** Words since an opening bracket: dropped with it, or kept if it never closes. */
  let label: CaptionWord[] | null = null;

  const add = (word: CaptionWord) => {
    const previous = words[words.length - 1];
    if (previous) {
      word.start = Math.max(word.start, previous.start);
      word.end = Math.max(word.end, word.start);
      previous.end = Math.min(previous.end, word.start);
    }
    words.push(newTurn && previous ? { ...word, newTurn: true } : word);
    newTurn = false;
  };

  for (const piece of readPieces(json) ?? []) {
    if (piece.newTurn) newTurn = true;
    const texts = piece.text.trim().split(/\s+/);
    // Written captions have one time per line: share it among the words by their length.
    const total = texts.reduce((sum, text) => sum + text.length + 1, 0);
    let before = 0;
    for (const text of texts) {
      const at = (chars: number) =>
        Math.round(piece.start + ((piece.end - piece.start) * chars) / total);
      const start = at(before);
      before += text.length + 1;
      if (/^(?:>>+|\u266a+)$/.test(text)) {
        newTurn = true;
        continue;
      }
      const word = { text, start, end: Math.min(at(before), start + spokenMs(text)) };
      if (label || text.startsWith('[')) {
        (label ??= []).push(word);
        if (text.endsWith(']')) newTurn = true;
        else if (label.length < MAX_LABEL_WORDS) continue;
        else label.forEach(add);
        label = null;
        continue;
      }
      add(word);
    }
  }
  label?.forEach(add);
  return words.length > 0 ? words : null;
}

const separator = (before: string, after: string) =>
  UNSPACED.test(before.slice(-1)) && UNSPACED.test(after.charAt(0)) ? '' : ' ';

/** The words as text, and where each one starts in it. */
function joinWords(words: readonly CaptionWord[]): { text: string; offsets: number[] } {
  let text = '';
  const offsets = words.map((word) => {
    if (text) text += separator(text, word.text);
    const offset = text.length;
    text += word.text;
    return offset;
  });
  return { text, offsets };
}

/** Splits words where the speaker most likely paused, until every part has at most `max`. */
export function splitWords(words: CaptionWord[], max: number): CaptionWord[][] {
  if (words.length <= max) return [words];
  const edge = Math.min(5, Math.floor(words.length / 4));
  let best = { at: Math.floor(words.length / 2), score: -Infinity };
  for (let i = edge; i <= words.length - edge; i++) {
    const [before, after] = [words[i - 1]!, words[i]!];
    const score =
      after.start -
      before.end +
      (CLAUSE_END.test(before.text) ? 400 : 0) +
      (CLAUSE_START.test(after.text) ? 250 : 0) -
      // Between equal pauses, the one nearer to the middle.
      (200 * Math.abs(i - words.length / 2)) / words.length;
    if (score > best.score) best = { at: i, score };
  }
  return [...splitWords(words.slice(0, best.at), max), ...splitWords(words.slice(best.at), max)];
}

/** Whether the captions mark where sentences end (many written ones do not). */
export function hasPunctuation(words: readonly CaptionWord[]): boolean {
  const marks = words.filter((word) => SENTENCE_END.test(word.text)).length;
  return marks * WORDS_PER_MARK >= words.length;
}

/** Whole sentences, in order. Together they contain every word exactly once. */
export function captionSentences(words: readonly CaptionWord[], lang: string): CaptionSentence[] {
  const max = hasPunctuation(words) ? MAX_WORDS : MAX_WORDS_UNPUNCTUATED;

  const turns: CaptionWord[][] = [];
  words.forEach((word, i) => {
    const previous = words[i - 1];
    if (!previous || word.newTurn || word.start - previous.end > LONG_SILENCE_MS) turns.push([]);
    turns[turns.length - 1]!.push(word);
  });

  return turns.flatMap((turn) => {
    const { text, offsets } = joinWords(turn);
    const ends = sentenceSpans(text, lang).map(([, end]) => end);
    const sentences: CaptionWord[][] = [];
    let span = -1;
    turn.forEach((word, i) => {
      let mine = Math.max(span, 0);
      while (mine < ends.length - 1 && offsets[i]! >= ends[mine]!) mine++;
      if (mine !== span) sentences.push([]);
      span = mine;
      sentences[sentences.length - 1]!.push(word);
    });
    return sentences
      .flatMap((sentence) => splitWords(sentence, max))
      .map((sentence) => ({
        text: joinWords(sentence).text,
        start: sentence[0]!.start,
        end: sentence[sentence.length - 1]!.end,
        words: sentence,
      }));
  });
}
