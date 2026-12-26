/** Data types shared by content scripts, the service worker and extension pages. */

export const STYLES = ['faithful', 'fluent'] as const;
export type Style = (typeof STYLES)[number];

/** The engines a reader can choose; `mock` only in development builds. */
export const ENGINES = ['chatgpt-subscription', 'openai-compatible', 'anthropic', 'mock'] as const;
export type EngineChoice = (typeof ENGINES)[number];
export type SegmentKind = 'block' | 'short';
/** What is translated: a written page, or what is said in a video. */
export type Medium = 'page' | 'captions';

/** `<gN>…</gN>` wraps translated text; `<xN/>` stands for an element that is never translated. */
export interface PlaceholderInfo {
  kind: 'pair' | 'void';
  tagName: string;
}

export type Placeholders = Record<string, PlaceholderInfo>;

/** What the content script sends for translation. */
export interface SegmentPayload {
  id: string;
  kind: SegmentKind;
  /** Serialized text with placeholder tags; `<`, `>` and `&` in page text are entity-escaped. */
  source: string;
  placeholders: Placeholders;
}

export type SegmentWarning = 'glossary_miss' | 'plain_text_fallback';

export interface SegmentResult {
  id: string;
  /** Translation with placeholder tags (same escaping as `source`). Untrusted until parsed. */
  translated: string;
  origin: 'llm' | 'cache' | 'mock';
  warnings?: SegmentWarning[];
}

/**
 * Why a segment has no translation. `stopped`: the whole job ended on a fatal engine error (bad
 * key, quota, limit…) — the popup explains it; the page shows no per-segment retry for it.
 */
export type SegmentErrorCode =
  'invalid_output' | 'missing_segment' | 'engine_error' | 'stopped' | 'aborted' | 'job_not_found';

/** Bounded document snapshot used for the translation job's first pass. */
export interface DocPayload {
  url: string;
  title: string;
  /** Section headings, in reading order when available. */
  outline: string[];
  /** Available reading text when the job starts. Subsequent paragraphs can join the same job. */
  mainText: string;
  /** The page's detected language (BCP 47, e.g. "en"); */
  lang: string;
}

/**
 * How a page takes part:
 * - `inline`: translations below / after the original (one tab);
 * - `replace`: the right tab of a split — the page's own text replaced by the translation;
 * - `source`: the left tab of a split — untouched original, only follows scroll and hover.
 */
export type PageMode = 'inline' | 'replace' | 'source';

/** Where the reader is in a page, in segment terms (scroll sync between the split tabs). */
export interface ScrollAnchor {
  /** The segment at the top of the viewport first, then the next few (fallbacks), in order. */
  ids: string[];
  /** Unique content references for the same segments when the two pages generate different IDs. */
  fallbackIds?: (string | null)[];
  /** How far the viewport top is into the first segment, 0–1. */
  offset: number;
  /** scrollY / scrollable height, 0–1: the last resort when no id is shared. */
  ratio: number;
  /** The reader scrolled an area inside the page (an app that fills the window), not the page. */
  inner?: boolean;
}

/** The sentence under the pointer (hover linking between original and translation). */
export interface HoverPoint {
  segmentId: string;
  /** An alternative reference when the hovered source text occurs only once. */
  fallbackId?: string;
  /** Sentence index in the hovered side, or null for the whole segment. */
  sentence: number | null;
  /** Sentence lengths (characters) of the hovered side: the other side aligns its sentences to
   * them by length (src/core/sentences.ts). */
  lengths: number[];
}
