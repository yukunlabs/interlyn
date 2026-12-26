/**
 * A TranslationEngine for any chat LLM: builds the Pass-1/Pass-2 prompts (core/prompt), streams
 * through a ChatTransport and turns the JSONL stream into per-segment results as lines complete.
 * Output stays untrusted here — the pipeline validates every segment.
 */

import { createJsonlParser } from '../../core/jsonl-stream';
import { isChinese, promptNameOf } from '../../core/languages';
import { buildLinkPrompt, parseLinkLine } from '../../core/prompt/links';
import { buildLookupPrompt, createLookupStream } from '../../core/prompt/lookup';
import { buildBriefPrompt, parseBrief } from '../../core/prompt/brief';
import { buildTranslatePrompt } from '../../core/prompt/translate';
import type { SegmentResult } from '../../shared/types';
import { EngineError } from './errors';
import type {
  ChatTransport,
  LinksEvent,
  PartialEvent,
  TranslationEngine,
  Usage,
  UsageEvent,
} from './types';

/** A dictionary entry is short; keep the answer (and its latency) small. */
const LOOKUP_MAX_OUTPUT_TOKENS = 2_000;
/** Generous: streaming has no timeout issue, and thinking tokens count against it. */
const MAX_OUTPUT_TOKENS = 16_000;

export interface LlmModels {
  /** Pass 2 (fast model recommended). */
  translate: string;
  /** Pass 1 (stronger model recommended). */
  brief: string;
}

const addUsage = (a: Usage, b: Usage): Usage => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cached: a.cached + b.cached,
});

export function createLlmEngine(
  transport: ChatTransport,
  models: LlmModels,
  options: { contextWindowTokens?: number } = {},
): TranslationEngine {
  return {
    id: transport.id,
    capabilities: {
      contextWindowTokens: options.contextWindowTokens ?? 128_000,
      streaming: true,
      promptCaching: transport.promptCaching,
      supportsBrief: true,
    },

    async brief(input, signal) {
      const prompt = buildBriefPrompt({
        ...(input.medium ? { medium: input.medium } : {}),
        url: input.url,
        title: input.title,
        outline: input.outline,
        mainText: input.mainText,
        userGlossary: input.userGlossary,
        sourceLang: input.sourceLang ? promptNameOf(input.sourceLang) : '',
        targetLangName: promptNameOf(input.targetLang),
      });
      let text = '';
      let usage: Usage = { input: 0, output: 0, cached: 0 };
      for await (const event of transport.stream(
        {
          model: models.brief,
          system: prompt.system,
          user: prompt.user,
          maxOutputTokens: MAX_OUTPUT_TOKENS,
          purpose: 'brief',
        },
        signal,
      )) {
        if (event.type === 'text') text += event.text;
        else usage = addUsage(usage, event.usage);
      }
      const brief = parseBrief(text);
      if (!brief) throw new EngineError('invalid_output', 'brief is not valid JSON', { usage });
      return { brief, usage };
    },

    async lookup(input, signal, onDraft) {
      const prompt = buildLookupPrompt({
        ...input,
        sourceLang: input.sourceLang ? promptNameOf(input.sourceLang) : '',
        targetLang: promptNameOf(input.targetLang ?? 'zh-CN'),
      });
      const stream = createLookupStream();
      let usage: Usage = { input: 0, output: 0, cached: 0 };
      for await (const event of transport.stream(
        {
          model: models.translate,
          system: prompt.system,
          user: prompt.user,
          maxOutputTokens: LOOKUP_MAX_OUTPUT_TOKENS,
          purpose: 'lookup',
        },
        signal,
      )) {
        if (event.type === 'text') {
          if (stream.push(event.text)) onDraft?.(stream.draft);
        } else usage = addUsage(usage, event.usage);
      }
      const entry = stream.end();
      if (!entry) throw new EngineError('invalid_output', 'lookup is not valid JSON', { usage });
      return { entry, usage };
    },

    async *link(input, signal) {
      const prompt = buildLinkPrompt({
        lines: input.lines,
        sourceLang: input.sourceLang ? promptNameOf(input.sourceLang) : '',
        targetLang: promptNameOf(input.targetLang),
      });
      let usage: Usage = { input: 0, output: 0, cached: 0 };
      let buffer = '';
      const take = (line: string): LinksEvent[] => {
        const parsed = parseLinkLine(line);
        return parsed ? [{ type: 'links', ...parsed }] : [];
      };
      for await (const event of transport.stream(
        {
          model: models.translate,
          system: prompt.system,
          user: prompt.user,
          maxOutputTokens: MAX_OUTPUT_TOKENS,
          purpose: 'lookup',
        },
        signal,
      )) {
        if (event.type === 'usage') {
          usage = addUsage(usage, event.usage);
          continue;
        }
        const lines = (buffer + event.text).split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) yield* take(line);
      }
      yield* take(buffer);
      const done: UsageEvent = { type: 'usage', usage };
      yield done;
    },

    async *translate(batch, signal) {
      const prompt = buildTranslatePrompt({
        ...(batch.medium ? { medium: batch.medium } : {}),
        segments: batch.segments,
        style: batch.style,
        firstMention: batch.firstMention ?? false,
        sourceLang: batch.sourceLang ? promptNameOf(batch.sourceLang) : '',
        targetLangName: promptNameOf(batch.targetLang),
        chineseTarget: isChinese(batch.targetLang),
        document: batch.document ?? { title: '', url: '', glossary: [], outline: [], mainText: '' },
        rolling: batch.rolling ?? { previous: [], annotated: [] },
        ...(batch.retryNote ? { retryNote: batch.retryNote } : {}),
      });
      const parser = createJsonlParser();
      let usage: Usage = { input: 0, output: 0, cached: 0 };
      let lastPartial = '';
      const toResult = (line: { id: string; t: string }): SegmentResult => ({
        id: line.id,
        translated: line.t,
        origin: 'llm',
      });

      for await (const event of transport.stream(
        {
          model: models.translate,
          system: prompt.system,
          context: prompt.context,
          user: prompt.user,
          maxOutputTokens: MAX_OUTPUT_TOKENS,
          purpose: 'translate',
        },
        signal,
      )) {
        if (event.type === 'usage') {
          usage = addUsage(usage, event.usage);
          continue;
        }
        for (const line of parser.push(event.text)) yield toResult(line);
        const pending = batch.partials ? parser.pending() : null;
        if (pending && pending.t !== lastPartial) {
          lastPartial = pending.t;
          const partial: PartialEvent = { type: 'partial', id: pending.id, text: pending.t };
          yield partial;
        }
      }
      for (const line of parser.end()) yield toResult(line);
      const done: UsageEvent = { type: 'usage', usage };
      yield done;
    },
  };
}
