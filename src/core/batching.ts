/**
 * Group short labels and prose into separate translation batches of roughly 800–1500 source
 * tokens, preserving document order within each group.
 */

import type { SegmentPayload } from '../shared/types';

const TARGET_BATCH_TOKENS = 1200;
const MAX_BATCH_SEGMENTS = 40;

/** Rough token estimate: ~4 characters per token for English, ~1.5 for CJK. Good enough to size batches. */
export function estimateTokens(text: string): number {
  const cjk = text.match(/[\u3000-\u9fff\uac00-\ud7af]/g)?.length ?? 0;
  return Math.ceil((text.length - cjk) / 4 + cjk / 1.5);
}

export function buildBatches(
  segments: readonly SegmentPayload[],
  options: { targetTokens?: number; maxSegments?: number } = {},
): SegmentPayload[][] {
  const target = options.targetTokens ?? TARGET_BATCH_TOKENS;
  const maxSegments = options.maxSegments ?? MAX_BATCH_SEGMENTS;
  const batches: SegmentPayload[][] = [];

  for (const kind of ['block', 'short'] as const) {
    let current: SegmentPayload[] = [];
    let tokens = 0;
    for (const segment of segments) {
      if (segment.kind !== kind) continue;
      const size = estimateTokens(segment.source);
      if (current.length > 0 && (tokens + size > target || current.length >= maxSegments)) {
        batches.push(current);
        current = [];
        tokens = 0;
      }
      current.push(segment);
      tokens += size;
    }
    if (current.length > 0) batches.push(current);
  }
  return batches;
}
