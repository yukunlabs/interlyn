/** Streams validated translations by segment, reusing document briefs, glossary entries and cached results. */

import { buildBatches } from '../core/batching';
import { briefKey, translationKey } from '../core/cache-key';
import { DEFAULT_TARGET } from '../core/languages';
import {
  annotatedTerms,
  glossaryMisses,
  mergeGlossary,
  SEED_GLOSSARY,
  termsIn,
  type GlossaryTerm,
} from '../core/glossary';
import type { DocBrief } from '../core/prompt/brief';
import {
  escapeText,
  hasVisibleText,
  parseTranslation,
  toPlainText,
  visibleText,
} from '../core/serializer';
import type { Logger } from '../shared/log';
import type { TranslationCache, UserGlossary } from '../storage/stores';
import type {
  DocPayload,
  Medium,
  SegmentErrorCode,
  SegmentPayload,
  SegmentResult,
  SegmentWarning,
  Style,
} from '../shared/types';
import { endedBy, EngineError, isFatal, isTransient, toEngineError } from './engines/errors';
import {
  isPartialEvent,
  isUsageEvent,
  type DocumentContext,
  type TranslationEngine,
  type Usage,
} from './engines/types';

const FIRST_SCREEN_TIMEOUT_MS = 2_000;
/** Captions being spoken now wait only for a brief that is already in the cache. */
const CAPTION_BRIEF_WAIT_MS = 300;
const TRANSIENT_BACKOFF_MS = [1_000, 3_000];
/** A server may ask for a longer pause than a reader would wait: then the batch just fails. */
const MAX_BACKOFF_MS = 30_000;
/** Single tries in a row that came back without any answer before the rest is given up. */
const MAX_SILENT_RETRIES = 2;
const ROLLING_SEGMENTS = 3;

export type PipelineEvent =
  | { type: 'result'; result: SegmentResult }
  | { type: 'error'; id: string; error: SegmentErrorCode }
  /** The text so far of a segment being written (selection priority only; untrusted). */
  | { type: 'partial'; id: string; text: string };

/**
 * `selection`: a one-off selection the reader is waiting for — it skips the concurrency gate and
 * the wait for the brief, and streams its text as it is written.
 */
export type Priority = 'viewport' | 'background' | 'selection';

/** Concurrency gate; `signal` cancels the wait for a slot. */
export type Limit = <T>(
  priority: Priority,
  run: () => Promise<T>,
  signal?: AbortSignal,
) => Promise<T>;

/** Kept in place of a brief the model could not write, so that it is not paid for again. */
const UNUSABLE_BRIEF: DocBrief = {
  domain: '',
  audience: '',
  tone: '',
  summary: '',
  glossary: [],
  names: [],
};
const isUnusable = (brief: DocBrief) => !brief.domain && !brief.summary;
const isUnpromising = ({ kind }: EngineError) => kind === 'invalid_output' || kind === 'refusal';

export interface PipelineDeps {
  engine: TranslationEngine;
  doc: DocPayload;
  /** A page by default. Of a video's captions, those requested ahead wait for the brief. */
  medium?: Medium;
  style: Style;
  firstMention: boolean;
  log: Logger;
  signal: AbortSignal;
  /** Concurrency gate shared by all jobs of an engine. */
  limit?: Limit;
  /** The translation's language (default Simplified Chinese). */
  targetLang?: string;
  /** The user's terms for this document's site, and global ones. */
  userGlossary?: UserGlossary;
  /** No Pass 1 (e.g. a one-off selection translation: the paragraph is the context). */
  skipBrief?: boolean;
  /** Persistent cache; absent → nothing is cached. */
  cache?: TranslationCache;
  /** Engine + model identity, part of every cache key. */
  cacheId?: string;
  /** Runs before every engine call; throws a fatal EngineError (e.g. the daily limit). */
  beforeEngineCall?: () => Promise<void>;
  firstScreenTimeoutMs?: number;
  backoffMs?: number[];
  onUsage?: (usage: Usage, pass: 'brief' | 'translate') => void;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface Pipeline {
  /**
   * Translates segments; reports every one exactly once via `emit`. Throws fatal EngineErrors —
   * after stopping this call's other batches at once (never keep sending after a
   * 401 / 429). `signal` cancels just this call (e.g. the reader closed the selection bubble).
   */
  translate(
    segments: SegmentPayload[],
    priority: Priority,
    emit: (event: PipelineEvent) => void,
    options?: { signal?: AbortSignal },
  ): Promise<void>;
  readonly briefState: 'pending' | 'ready' | 'failed' | 'skipped';
}

const defaultSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(endedBy(signal));
    const onAbort = () => {
      clearTimeout(timer);
      reject(endedBy(signal));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });

const noLimit: Limit = (_priority, run) => run();

/** What is wrong with a translation, as a note for the model's second try; null if it is usable. */
function problemWith(translated: string, segment: SegmentPayload): string | null {
  const parsed = parseTranslation(translated, segment.placeholders);
  if (!parsed.ok)
    return `The last response had invalid placeholders (${parsed.error}: ${parsed.detail}). Preserve every <gN>…</gN> and <xN/> exactly. Return no other HTML.`;
  return hasVisibleText(translated)
    ? null
    : 'The last response was empty. Translate the text of this segment.';
}

export function createPipeline(deps: PipelineDeps): Pipeline {
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? defaultSleep;
  const limit = deps.limit ?? noLimit;
  const backoff = deps.backoffMs ?? TRANSIENT_BACKOFF_MS;
  const startedAt = now();
  const { doc, signal } = deps;
  const medium = deps.medium ?? 'page';
  const docText = `${doc.title}\n${doc.mainText}`;

  const userSite = deps.userGlossary?.site ?? [];
  const userGlobal = deps.userGlossary?.global ?? [];
  const userTerms = mergeGlossary({ 'user-site': userSite, 'user-global': userGlobal });
  const cacheId = deps.cacheId ?? deps.engine.id;
  const target = deps.targetLang ?? DEFAULT_TARGET;

  // ── Pass 1 (cached per document + engine: a reload costs no new brief) ──────
  let brief: DocBrief | undefined;
  let briefState: Pipeline['briefState'] = 'skipped';
  let briefPromise: Promise<void> | null = null;
  if (!deps.skipBrief && deps.engine.capabilities.supportsBrief && doc.mainText.trim().length > 0) {
    briefState = 'pending';
    const t0 = now();
    const key = briefKey({
      title: doc.title,
      mainText: doc.mainText,
      engine: cacheId,
      targetLang: target,
      medium,
    });
    briefPromise = (async () => {
      const cached = await deps.cache?.getBrief(key).catch(() => undefined);
      if (cached && isUnusable(cached)) throw new EngineError('invalid_output', 'failed before');
      if (cached) {
        brief = cached;
        briefState = 'ready';
        deps.log.info('brief from cache', { terms: cached.glossary.length });
        return;
      }
      await deps.beforeEngineCall?.();
      const result = await deps.engine.brief(
        {
          medium,
          url: doc.url,
          title: doc.title,
          outline: doc.outline,
          mainText: doc.mainText,
          userGlossary: termsIn(docText, userTerms),
          sourceLang: doc.lang,
          targetLang: target,
        },
        signal,
      );
      brief = result.brief;
      briefState = 'ready';
      deps.onUsage?.(result.usage, 'brief');
      deps.log.info('brief ready', { ms: now() - t0, terms: result.brief.glossary.length });
      await deps.cache?.putBrief(key, result.brief).catch(() => {});
    })().catch((error: unknown) => {
      briefState = 'failed';
      const engineError = toEngineError(error);
      if (engineError.usage) deps.onUsage?.(engineError.usage, 'brief');
      // A video asks again each time the worker has been stopped, for the same answer.
      if (medium === 'captions' && engineError.usage && isUnpromising(engineError))
        void deps.cache?.putBrief(key, UNUSABLE_BRIEF).catch(() => {});
      if (engineError.kind !== 'aborted')
        deps.log.warn('brief failed; continuing without it', { kind: engineError.kind });
    });
  }

  // ── Document context (computed once per state so the cached prefix stays byte-identical) ──
  // Only terms that occur in this document go into the prompt.
  const inDocument = (terms: GlossaryTerm[]) => termsIn(docText, terms);
  // The seed glossary is Simplified Chinese: only for that target.
  const seedTerms = target === 'zh-CN' ? inDocument([...SEED_GLOSSARY]) : [];
  let fullContext: DocumentContext | undefined;
  let provisionalContext: DocumentContext | undefined;
  const contextFor = (current: DocBrief | undefined): DocumentContext => {
    const glossary = mergeGlossary({
      'user-site': inDocument(userSite),
      'user-global': inDocument(userGlobal),
      document: current?.glossary ?? [],
      seed: seedTerms,
    });
    return {
      title: doc.title,
      url: doc.url,
      ...(current ? { brief: current } : {}),
      glossary,
      outline: doc.outline,
      mainText: doc.mainText,
    };
  };

  /** wait for the brief up to the first-screen timeout, then go with what we have. */
  const documentContext = async (priority: Priority): Promise<DocumentContext> => {
    if (briefState === 'pending' && briefPromise && medium === 'captions') {
      await (priority === 'background'
        ? briefPromise
        : Promise.race([briefPromise, sleep(CAPTION_BRIEF_WAIT_MS, signal).catch(() => {})]));
    } else if (priority !== 'selection' && briefState === 'pending' && briefPromise) {
      const remaining =
        (deps.firstScreenTimeoutMs ?? FIRST_SCREEN_TIMEOUT_MS) - (now() - startedAt);
      if (remaining > 0)
        await Promise.race([briefPromise, sleep(remaining, signal).catch(() => {})]);
    }
    if (brief) return (fullContext ??= contextFor(brief));
    return (provisionalContext ??= contextFor(undefined));
  };

  // ── Rolling context ──────────────────────────────────────────────────────
  const previous: Array<{ source: string; translation: string }> = [];
  const annotated = new Set<string>();
  const remember = (
    segment: SegmentPayload,
    translation: string,
    glossary: readonly GlossaryTerm[],
  ) => {
    previous.push({ source: segment.source, translation });
    if (previous.length > ROLLING_SEGMENTS) previous.shift();
    for (const term of annotatedTerms(translation, glossary)) annotated.add(term);
  };

  /** Runs one engine call with backoff on transient errors; returns raw results by id. */
  const callEngine = async (
    batch: SegmentPayload[],
    priority: Priority,
    context: DocumentContext,
    retryNote: string | undefined,
    onResult: (result: SegmentResult) => void,
    call: { signal: AbortSignal; onPartial?: (id: string, text: string) => void },
  ): Promise<void> => {
    const { onPartial } = call;
    const wanted = new Set(batch.map((s) => s.id));
    for (let attempt = 0; ; attempt++) {
      const remaining = batch.filter((s) => wanted.has(s.id));
      if (remaining.length === 0) return;
      try {
        await limit(
          priority,
          async () => {
            // Once it is this batch's turn: the ones before it have used tokens meanwhile.
            await deps.beforeEngineCall?.();
            const stream = deps.engine.translate(
              {
                medium,
                segments: remaining,
                style: deps.style,
                targetLang: target,
                sourceLang: doc.lang,
                document: context,
                rolling: { previous: [...previous], annotated: [...annotated] },
                firstMention: deps.firstMention,
                ...(retryNote ? { retryNote } : {}),
                ...(onPartial ? { partials: true } : {}),
              },
              call.signal,
            );
            for await (const item of stream) {
              if (isUsageEvent(item)) {
                deps.onUsage?.(item.usage, 'translate');
                continue;
              }
              if (isPartialEvent(item)) {
                if (wanted.has(item.id)) onPartial?.(item.id, item.text);
                continue;
              }
              if (!wanted.delete(item.id)) continue; // unknown or repeated id: engine output is untrusted
              onResult(item);
            }
          },
          call.signal,
        );
        return;
      } catch (error) {
        const engineError = toEngineError(error);
        if (call.signal.aborted) throw endedBy(call.signal);
        if (engineError.kind === 'aborted') throw engineError;
        if (!isTransient(engineError) || attempt >= backoff.length) throw engineError;
        deps.log.warn('transient engine error, backing off', {
          kind: engineError.kind,
          attempt: attempt + 1,
        });
        const wait = engineError.retryAfterMs ?? backoff[attempt]!;
        await sleep(Math.min(Math.max(wait, 0), MAX_BACKOFF_MS), call.signal);
      }
    }
  };

  const translateBatch = async (
    requested: SegmentPayload[],
    priority: Priority,
    emit: (event: PipelineEvent) => void,
    callSignal: AbortSignal,
  ) => {
    const context = await documentContext(priority);
    // Without the video's names and terms, a caption is good enough for now but not to keep.
    const keep = medium === 'page' || briefState !== 'pending';
    const keyOf = (segment: SegmentPayload) =>
      translationKey({
        source: segment.source,
        targetLang: target,
        style: deps.style,
        engine: cacheId,
        firstMention: deps.firstMention,
        medium,
        terms: termsIn(visibleText(segment.source), context.glossary),
      });
    const done = new Set<string>();
    const fresh: Array<{ key: string; translated: string }> = [];

    const accept = (
      segment: SegmentPayload,
      translated: string,
      warnings: SegmentWarning[] = [],
      origin: 'llm' | 'cache' = 'llm',
    ) => {
      const misses = glossaryMisses(
        visibleText(segment.source),
        visibleText(translated),
        context.glossary,
      );
      const all: SegmentWarning[] = [
        ...warnings,
        ...(misses.length > 0 ? (['glossary_miss'] as const) : []),
      ];
      done.add(segment.id);
      // A selection is not part of the page's flow: it doesn't feed the rolling context.
      if (priority !== 'selection') remember(segment, translated, context.glossary);
      // Plain-text fallbacks are not cached: next time the model gets another chance.
      if (origin === 'llm' && deps.cache && keep && warnings.length === 0)
        fresh.push({ key: keyOf(segment), translated });
      emit({
        type: 'result',
        result: {
          id: segment.id,
          translated,
          origin,
          ...(all.length > 0 ? { warnings: all } : {}),
        },
      });
    };

    // cached segments are answered at once; only the rest goes to the engine.
    let batch = requested;
    if (deps.cache) {
      const keys = requested.map(keyOf);
      const hits = await deps.cache.get(keys).catch(() => new Map<string, string>());
      if (hits.size > 0) {
        requested.forEach((segment, i) => {
          const cached = hits.get(keys[i]!);
          if (cached !== undefined && hasVisibleText(cached)) accept(segment, cached, [], 'cache');
        });
        batch = requested.filter((segment) => !done.has(segment.id));
      }
    }
    const byId = new Map(batch.map((s) => [s.id, s]));
    const needRetry = new Map<string, string>(); // id → note for the retry
    const store = () => deps.cache?.put(fresh.splice(0)).catch(() => {});
    if (batch.length === 0) return;

    try {
      await translateMisses();
    } finally {
      await store();
    }

    async function translateMisses() {
      await callEngine(
        batch,
        priority,
        context,
        undefined,
        (result) => {
          const segment = byId.get(result.id)!;
          const problem = problemWith(result.translated, segment);
          if (problem === null) accept(segment, result.translated);
          else needRetry.set(segment.id, problem);
        },
        {
          signal: callSignal,
          ...(priority === 'selection'
            ? { onPartial: (id: string, text: string) => emit({ type: 'partial', id, text }) }
            : {}),
        },
      );
      for (const segment of batch) {
        if (!done.has(segment.id) && !needRetry.has(segment.id)) {
          needRetry.set(
            segment.id,
            'The last response omitted this segment. Include it in the requested format.',
          );
        }
      }

      // one single-segment retry each, with the error explained.
      let silent = 0;
      for (const [id, note] of needRetry) {
        if (silent >= MAX_SILENT_RETRIES) {
          emit({ type: 'error', id, error: 'missing_segment' });
          continue;
        }
        const segment = byId.get(id)!;
        let output: string | undefined;
        await callEngine(
          [segment],
          priority,
          context,
          note,
          (result) => {
            output = result.translated;
          },
          { signal: callSignal },
        );
        if (output === undefined) {
          silent += 1;
          emit({ type: 'error', id, error: 'missing_segment' });
          continue;
        }
        silent = 0;
        if (problemWith(output, segment) === null) {
          accept(segment, output);
          continue;
        }
        // Still serialized text (escaped), like every translation: whoever shows it decodes it.
        if (hasVisibleText(output))
          accept(segment, escapeText(toPlainText(output)), ['plain_text_fallback']);
        else emit({ type: 'error', id, error: 'invalid_output' });
      }
    }
  };

  return {
    get briefState() {
      return briefState;
    },
    async translate(segments, priority, emit, options = {}) {
      const batches = buildBatches(segments);
      const stopBatches = new AbortController();
      const callSignal = AbortSignal.any([
        signal,
        stopBatches.signal,
        ...(options.signal ? [options.signal] : []),
      ]);
      let fatal: EngineError | null = null;
      const reported = new Set<string>();
      const track = (event: PipelineEvent) => {
        if (event.type === 'partial') {
          if (!reported.has(event.id)) emit(event);
          return;
        }
        const id = event.type === 'result' ? event.result.id : event.id;
        if (reported.has(id)) return;
        reported.add(id);
        emit(event);
      };
      const results = await Promise.allSettled(
        batches.map((batch) =>
          translateBatch(batch, priority, track, callSignal).catch((error: unknown) => {
            const engineError = toEngineError(error);
            if (isFatal(engineError) && !fatal) {
              fatal = engineError;
              stopBatches.abort(); // in flight and still queued: stop now, don't send more
            }
            throw error;
          }),
        ),
      );
      const failure = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (failure) {
        const error = fatal ?? toEngineError(failure.reason);
        if (error.kind !== 'aborted') {
          for (const segment of segments)
            if (!reported.has(segment.id))
              track({
                type: 'error',
                id: segment.id,
                error: isFatal(error) ? 'stopped' : 'engine_error',
              });
        }
        throw error;
      }
    },
  };
}
