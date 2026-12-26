/**
 * Deterministic offline engine for development and tests.
 *
 * Output: `[Translated] ` + the source, placeholders intact — so every formatting path is exercised
 * without a network call or cost. Faults can be injected to test validation/retry paths.
 */

import type { LookupEntry } from '../../core/prompt/lookup';
import type { SegmentPayload } from '../../shared/types';
import type { BatchInput, DocBrief, TranslationEngine, Usage } from './types';

export const MOCK_PREFIX = '[Translated] ';

export interface MockFaults {
  /** Remove the first placeholder tag from these segments' output (→ invalid translation). */
  dropTags?: (segment: SegmentPayload) => boolean;
  /** Append foreign HTML to these segments' output. */
  injectHtml?: (segment: SegmentPayload) => boolean;
  /** Never return these segments (→ missing_segment). */
  omit?: (segment: SegmentPayload) => boolean;
  /** Delay before each segment, in ms (abortable). */
  delayMs?: number;
  /** Never finish: hang until aborted (→ timeouts). */
  hang?: boolean;
  /** Throw this from the batch after `failAfter` segments (→ engine/network errors). */
  error?: Error;
  failAfter?: number;
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason as Error);
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason as Error);
      },
      { once: true },
    );
  });
}

/** Rough token estimate for usage numbers (≈ 4 chars per token). */
const tokens = (text: string) => Math.ceil(text.length / 4);

function mockTranslate(source: string): string {
  return `${MOCK_PREFIX}${source}`;
}

export function createMockEngine(faults: MockFaults = {}): TranslationEngine {
  return {
    id: 'mock',
    capabilities: {
      contextWindowTokens: 1_000_000,
      streaming: true,
      promptCaching: 'none',
      supportsBrief: true,
    },
    brief(input) {
      const brief: DocBrief = {
        domain: 'mock',
        audience: 'developers',
        tone: 'neutral',
        summary: `${MOCK_PREFIX}${input.title}`,
        glossary: [],
        names: [],
      };
      const usage: Usage = { input: tokens(input.mainText), output: 20, cached: 0 };
      return Promise.resolve({ brief, usage });
    },
    async lookup(input, signal, onDraft) {
      if (faults.error) throw faults.error;
      const entry: LookupEntry = {
        headword: input.text.trim().toLowerCase(),
        phonetic: { uk: 'mɒk', us: 'mɑːk' },
        senses: [
          {
            pos: 'n.',
            meanings: [`${MOCK_PREFIX}${input.text.trim()}`, 'Less common meaning'],
            key: [0],
          },
        ],
        examples: [
          { en: `An example with ${input.text.trim()}.`, zh: `${MOCK_PREFIX}Example sentence.` },
        ],
        inContext: `${MOCK_PREFIX}In this passage: ${input.text.trim()}`,
      };
      // Streams like a model: word first, then its meaning here, then the rest.
      const match = input.translation?.includes(input.text) ? { match: input.text } : {};
      const steps = [
        { headword: entry.headword, phonetic: entry.phonetic, ...match, senses: [], examples: [] },
        {
          headword: entry.headword,
          phonetic: entry.phonetic,
          inContext: entry.inContext,
          senses: [],
          examples: [],
        },
        entry,
      ];
      for (const step of steps) {
        if (faults.delayMs) await abortableDelay(faults.delayMs, signal);
        onDraft?.(step);
      }
      return { entry, usage: { input: tokens(input.context), output: 40, cached: 0 } };
    },
    async *link(input) {
      await Promise.resolve();
      if (faults.error) throw faults.error;
      // The mock's translation repeats the original's words.
      for (const { id, source, translation } of input.lines) {
        const words = source.split(/[\s.,]+/).filter((word) => word && translation.includes(word));
        yield { type: 'links' as const, id, pairs: words.map((word) => [word, word] as const) };
      }
      yield { type: 'usage' as const, usage: { input: 10, output: 10, cached: 0 } };
    },
    async *translate(batch: BatchInput, signal: AbortSignal) {
      let produced = 0;
      let outputChars = 0;
      for (const segment of batch.segments) {
        if (signal.aborted) throw signal.reason;
        if (faults.hang) await abortableDelay(2 ** 31 - 1, signal);
        if (faults.delayMs) await abortableDelay(faults.delayMs, signal);
        if (faults.error && produced >= (faults.failAfter ?? 0)) throw faults.error;
        if (faults.omit?.(segment)) continue;

        let translated = mockTranslate(segment.source);
        if (faults.dropTags?.(segment)) translated = translated.replace(/<\/?[gx]\d+\/?>/, '');
        if (faults.injectHtml?.(segment)) translated += '<img src=x onerror=alert(1)>';
        outputChars += translated.length;
        produced += 1;
        yield { id: segment.id, translated, origin: 'mock' as const };
      }
      const input = batch.segments.reduce((sum, s) => sum + tokens(s.source), 0);
      const output = Math.ceil(outputChars / 4);
      yield { type: 'usage' as const, usage: { input, output, cached: 0 } };
    },
  };
}
