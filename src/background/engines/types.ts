/**
 * Shared contract for document briefs, translation batches and dictionary lookups.
 */

import type { GlossaryTerm } from '../../core/glossary';
import type { DocBrief } from '../../core/prompt/brief';
import type { LinkLine } from '../../core/prompt/links';
import type { LookupDraft, LookupEntry } from '../../core/prompt/lookup';
import type { WordPair } from '../../core/word-links';
import type { Medium, SegmentPayload, SegmentResult, Style } from '../../shared/types';

export type { DocBrief, GlossaryTerm };

export type EngineId = 'mock' | 'openai-compatible' | 'anthropic' | 'chatgpt-subscription';

export interface Usage {
  input: number;
  output: number;
  /** Input tokens served from the provider's prompt cache. */
  cached: number;
}

export interface UsageEvent {
  type: 'usage';
  usage: Usage;
}

export interface BriefInput {
  /** A page by default. */
  medium?: Medium;
  url: string;
  title: string;
  outline: string[];
  mainText: string;
  userGlossary: GlossaryTerm[];
  sourceLang: string;
  targetLang: string;
}

/** Document-level context shared by every batch of one document (cacheable prefix). */
export interface DocumentContext {
  title: string;
  url: string;
  brief?: DocBrief;
  glossary: GlossaryTerm[];
  outline: string[];
  mainText: string;
}

export interface BatchInput {
  /** A page by default. */
  medium?: Medium;
  segments: SegmentPayload[];
  style: Style;
  targetLang: string;
  document?: DocumentContext;
  rolling?: { previous: Array<{ source: string; translation: string }>; annotated: string[] };
  /** Annotate a term's original spelling at its first mention. */
  firstMention?: boolean;
  /** Set when re-asking for one segment whose previous output was invalid. */
  retryNote?: string;
  /** The page's detected language ('' = unknown). */
  sourceLang?: string;
  /** Also yield the text of a segment while it is being written (selection translation). */
  partials?: boolean;
}

/** A segment's translation so far (only with `partials`); untrusted, shown as plain text. */
export interface PartialEvent {
  type: 'partial';
  id: string;
  text: string;
}

export interface TranslationEngine {
  readonly id: EngineId;
  readonly capabilities: {
    contextWindowTokens: number;
    streaming: boolean;
    promptCaching: 'auto' | 'explicit' | 'none';
    supportsBrief: boolean;
  };
  brief(input: BriefInput, signal: AbortSignal): Promise<{ brief: DocBrief; usage: Usage }>;
  /** Yields one (untrusted) result per segment as soon as it is ready, then usage. */
  translate(
    batch: BatchInput,
    signal: AbortSignal,
  ): AsyncIterable<SegmentResult | UsageEvent | PartialEvent>;
  /**
   * Dictionary entry for a selected word / phrase in its passage; `onDraft`
   * sees the entry grow while it streams.
   */
  lookup(
    input: LookupInput,
    signal: AbortSignal,
    onDraft?: (draft: LookupDraft) => void,
  ): Promise<{ entry: LookupEntry; usage: Usage }>;
  /** Links the words of sentences to their translations: (untrusted) pairs per line, then usage. */
  link(
    input: { lines: readonly LinkLine[]; sourceLang?: string; targetLang: string },
    signal: AbortSignal,
  ): AsyncIterable<LinksEvent | UsageEvent>;
}

export interface LinksEvent {
  type: 'links';
  id: string;
  pairs: WordPair[];
}

export interface LookupInput {
  text: string;
  /** The paragraph around the selection. */
  context: string;
  /** For a word in a subtitle: the translation shown beneath it. */
  translation?: string;
  title: string;
  /** Language codes ('' source = unknown). */
  sourceLang?: string;
  targetLang?: string;
}

export function isUsageEvent(
  value: SegmentResult | UsageEvent | PartialEvent,
): value is UsageEvent {
  return 'type' in value && value.type === 'usage';
}

export function isPartialEvent(
  value: SegmentResult | UsageEvent | PartialEvent,
): value is PartialEvent {
  return 'type' in value && value.type === 'partial';
}

// ─── Chat transports (what an LLM provider must offer) ──────────────────────

export interface ChatRequest {
  model: string;
  /** Static rules (identical for every request of the same kind). */
  system: string;
  /** Per-document context, identical across a document's batches (cache it). */
  context?: string;
  /** The varying part: rolling context + this batch. */
  user: string;
  maxOutputTokens: number;
  purpose: 'brief' | 'translate' | 'lookup';
}

export type ChatEvent = { type: 'text'; text: string } | UsageEvent;

export interface ChatTransport {
  readonly id: EngineId;
  readonly promptCaching: 'auto' | 'explicit' | 'none';
  /** Streams text deltas, then exactly one usage event. Throws EngineError. */
  stream(request: ChatRequest, signal: AbortSignal): AsyncIterable<ChatEvent>;
  listModels(signal: AbortSignal): Promise<string[]>;
}
