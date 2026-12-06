/**
 * OpenAI-compatible Chat Completions transport: OpenAI, DeepSeek, OpenRouter,
 * local Ollama, … anything that speaks `POST {baseUrl}/chat/completions` with SSE streaming.
 * Plain fetch on purpose: it is the lowest common denominator of that ecosystem.
 *
 * Prefix caching is automatic on OpenAI: the system message (rules + document context) is
 * identical for every batch of a document, so batches 2+ hit the cache once it is long enough.
 */

import { EngineError } from './errors';
import { createProviderFetch } from './provider-fetch';
import { sseData } from './sse';
import type { ChatEvent, ChatRequest, ChatTransport } from './types';

export interface OpenAiCompatibleConfig {
  baseUrl: string;
  /** Optional: local servers (Ollama) need none. */
  apiKey: string;
  fetch?: typeof fetch;
}

function endpoint(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}${path}`;
}

function retryAfterMs(response: Response): number | undefined {
  const value = response.headers.get('retry-after');
  if (!value) return undefined;
  const seconds = Number(value);
  return Number.isFinite(seconds) ? seconds * 1000 : undefined;
}

async function errorFrom(response: Response): Promise<EngineError> {
  let code: unknown;
  let message = response.statusText;
  try {
    const body = (await response.json()) as { error?: { code?: unknown; message?: unknown } };
    code = body.error?.code;
    if (typeof body.error?.message === 'string') message = body.error.message;
  } catch {
    // non-JSON error body
  }
  const status = response.status;
  const options = { status, retryAfterMs: retryAfterMs(response) };
  if (status === 401 || status === 403) return new EngineError('auth', message, options);
  if (status === 429)
    return new EngineError(
      code === 'insufficient_quota' ? 'quota' : 'rate_limit',
      message,
      options,
    );
  if (status === 402) return new EngineError('quota', message, options);
  if (status >= 500) return new EngineError('server', message, options);
  return new EngineError('bad_request', message, options);
}

interface ChunkShape {
  choices?: Array<{ delta?: { content?: string | null } }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  } | null;
  error?: { message?: string };
}

export function createOpenAiCompatibleTransport(config: OpenAiCompatibleConfig): ChatTransport {
  const doFetch = createProviderFetch(config.baseUrl, config.fetch);
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (config.apiKey) headers.authorization = `Bearer ${config.apiKey}`;

  const call = async (url: string, init: RequestInit): Promise<Response> => {
    let response: Response;
    try {
      response = await doFetch(url, init);
    } catch (error) {
      if (init.signal?.aborted) throw new EngineError('aborted', 'aborted');
      throw new EngineError('network', error instanceof Error ? error.message : String(error));
    }
    if (!response.ok) throw await errorFrom(response);
    return response;
  };

  return {
    id: 'openai-compatible',
    promptCaching: 'auto',

    async *stream(request: ChatRequest, signal: AbortSignal): AsyncGenerator<ChatEvent> {
      const system = request.context ? `${request.system}\n\n${request.context}` : request.system;
      const response = await call(endpoint(config.baseUrl, '/chat/completions'), {
        method: 'POST',
        headers,
        signal,
        body: JSON.stringify({
          model: request.model,
          stream: true,
          stream_options: { include_usage: true },
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: request.user },
          ],
        }),
      });
      if (!response.body) throw new EngineError('server', 'empty response body');

      let usage = { input: 0, output: 0, cached: 0 };
      try {
        for await (const data of sseData(response.body)) {
          if (data === '[DONE]') break;
          let chunk: ChunkShape;
          try {
            chunk = JSON.parse(data) as ChunkShape;
          } catch {
            continue; // keep-alive comments or partial garbage
          }
          if (chunk.error) throw new EngineError('server', chunk.error.message ?? 'stream error');
          const text = chunk.choices?.[0]?.delta?.content;
          if (text) yield { type: 'text', text };
          if (chunk.usage) {
            usage = {
              input: chunk.usage.prompt_tokens ?? 0,
              output: chunk.usage.completion_tokens ?? 0,
              cached: chunk.usage.prompt_tokens_details?.cached_tokens ?? 0,
            };
          }
        }
      } catch (error) {
        if (signal.aborted) throw new EngineError('aborted', 'aborted');
        if (error instanceof EngineError) throw error;
        throw new EngineError('network', error instanceof Error ? error.message : String(error));
      }
      yield { type: 'usage', usage };
    },

    async listModels(signal) {
      const response = await call(endpoint(config.baseUrl, '/models'), { headers, signal });
      const body = (await response.json()) as { data?: Array<{ id?: unknown }> };
      return (body.data ?? [])
        .map((m) => m.id)
        .filter((id): id is string => typeof id === 'string')
        .sort();
    },
  };
}
