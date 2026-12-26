export const WIRE_PLACEHOLDER_ID = /^[gx]\d{1,4}$/;

/** Size limits for untrusted content-script input. */
export const LIMITS = {
  idLength: 64,
  /** A BCP 47 tag ("en", "zh-Hant-TW"); generous. */
  langLength: 35,
  sourceLength: 20_000,
  segmentsPerRequest: 200,
  /** Sentences whose words are linked to their translation at a time. */
  linkedPerRequest: 60,
  linkedLength: 2_000,
  placeholdersPerSegment: 500,
  tagNameLength: 32,
  urlLength: 4_096,
  titleLength: 1_000,
  outlineItems: 100,
  outlineItemLength: 300,
  mainTextLength: 60_000,
  selectionLength: 2_000,
  /** Its translation, which can be several times as long (Chinese into German). */
  selectionAnswerLength: 20_000,
  selectionContextLength: 4_000,
  messageLength: 500,
  termLength: 200,
  /** Segments named in a scroll anchor (the first visible one plus fallbacks). */
  anchorIds: 8,
} as const;
