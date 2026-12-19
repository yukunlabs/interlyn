/**
 * Anthropic Messages transport using the official SDK.
 *
 * - Prompt caching is explicit: the document context goes in its own system block marked
 *   `cache_control: ephemeral`, so every batch of a document after the first reads the
 *   rules + context prefix from the cache (`usage.cache_read_input_tokens`).
 * - No `temperature`/`top_p` (rejected by the current API version) and no thinking settings:
 *   current models think adaptively; `effort: 'low'` keeps translation latency down.
 * - SDK retries are disabled (`maxRetries: 0`): the pipeline owns retries so that 429s are
 *   reported immediately.
 * - On models that support it, server-side refusal fallback is enabled (`fallbacks: 'default'`).
 * - `dangerouslyAllowBrowser`: the key is the user's own, stored only in this extension; the
 *   flag just adds the header Anthropic requires for requests carrying a browser Origin.
 */

import Anthropic from '@anthropic-ai/sdk';

import { ANTHROPIC_DEFAULT_BASE_URL } from '../../shared/settings';
import { createProviderFetch } from './provider-fetch';
import { endedBy, EngineError } from './errors';
import { withIdleLimit } from './sse';
import type { ChatEvent, ChatRequest, ChatTransport } from './types';

export interface AnthropicConfig {
  apiKey: string;
  /** Optional override (proxies, tests). Defaults to https://api.anthropic.com. */
  baseUrl?: string;
  fetch?: typeof fetch;
}

/** Current-generation models accept `output_config.effort`; older ones (e.g. Haiku 4.5) reject it. */
export function supportsEffort(model: string): boolean {
  return (
    /^claude-(fable|mythos|opus|sonnet|haiku)-5/.test(model) ||
    /^claude-(opus-4-[678]|sonnet-4-6)/.test(model)
  );
}

/** Models with server-side refusal fallback (`fallbacks: 'default'`, beta server-side-fallback-2026-07-01). */
export function supportsServerFallback(model: string): boolean {
  return [
    'claude-fable-5-2',
    'claude-fable-5-1',
    'claude-opus-5-5',
    'claude-opus-5',
    'claude-sonnet-5-5',
  ].includes(model);
}

function toEngineError(error: unknown): EngineError {
  if (error instanceof Anthropic.APIUserAbortError) return new EngineError('aborted', 'aborted');
  if (
    error instanceof Anthropic.AuthenticationError ||
    error instanceof Anthropic.PermissionDeniedError
  ) {
    return new EngineError('auth', error.message, { status: error.status });
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new EngineError('rate_limit', error.message, { status: 429 });
  }
  if (error instanceof Anthropic.APIConnectionError)
    return new EngineError('network', error.message);
  if (error instanceof Anthropic.InternalServerError)
    return new EngineError('server', error.message, { status: error.status });
  if (error instanceof Anthropic.APIError) {
    const raw: unknown = error.status;
    const status = typeof raw === 'number' ? raw : undefined;
    if (status !== undefined && status >= 500)
      return new EngineError('server', error.message, { status }); // incl. 529 overloaded
    // An error event inside a stream has no status, only a type.
    if (status === undefined)
      return new EngineError(
        error.type === 'rate_limit_error' ? 'rate_limit' : 'server',
        error.message,
      );
    return new EngineError('bad_request', error.message, { status });
  }
  if (error instanceof EngineError) return error;
  return new EngineError('server', error instanceof Error ? error.message : String(error));
}

export function createAnthropicTransport(config: AnthropicConfig): ChatTransport {
  const client = new Anthropic({
    apiKey: config.apiKey,
    baseURL: config.baseUrl || ANTHROPIC_DEFAULT_BASE_URL,
    fetch: createProviderFetch(config.baseUrl || ANTHROPIC_DEFAULT_BASE_URL, config.fetch),
    dangerouslyAllowBrowser: true,
    maxRetries: 0,
    timeout: 120_000,
  });

  return {
    id: 'anthropic',
    promptCaching: 'explicit',

    async *stream(request: ChatRequest, signal: AbortSignal): AsyncGenerator<ChatEvent> {
      const system: Anthropic.TextBlockParam[] = [{ type: 'text', text: request.system }];
      if (request.context) {
        system.push({ type: 'text', text: request.context, cache_control: { type: 'ephemeral' } });
      }
      const params = {
        model: request.model,
        max_tokens: request.maxOutputTokens,
        system,
        messages: [{ role: 'user' as const, content: request.user }],
        ...(supportsEffort(request.model) ? { output_config: { effort: 'low' as const } } : {}),
      };

      try {
        const stream = supportsServerFallback(request.model)
          ? client.beta.messages.stream(
              { ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' },
              { signal },
            )
          : client.messages.stream(params, { signal });
        for await (const event of withIdleLimit<
          Anthropic.RawMessageStreamEvent | Anthropic.Beta.BetaRawMessageStreamEvent
        >(stream)) {
          if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
            yield { type: 'text', text: event.delta.text };
          }
        }
        const message = await stream.finalMessage();
        if (message.stop_reason === 'refusal')
          throw new EngineError('refusal', 'the model declined this request');
        const usage = message.usage;
        yield {
          type: 'usage',
          usage: {
            input:
              (usage.input_tokens ?? 0) +
              (usage.cache_read_input_tokens ?? 0) +
              (usage.cache_creation_input_tokens ?? 0),
            output: usage.output_tokens ?? 0,
            cached: usage.cache_read_input_tokens ?? 0,
          },
        };
      } catch (error) {
        if (signal.aborted) throw endedBy(signal);
        throw toEngineError(error);
      }
    },

    async listModels(signal) {
      try {
        const ids: string[] = [];
        for await (const model of client.models.list({ limit: 100 }, { signal }))
          ids.push(model.id);
        return ids;
      } catch (error) {
        if (signal.aborted) throw endedBy(signal);
        throw toEngineError(error);
      }
    },
  };
}
