/**
 * OpenAI-compatible Chat Completions transport: OpenAI, DeepSeek, OpenRouter,
 * local Ollama, … anything that speaks `POST {baseUrl}/chat/completions` with SSE streaming.
 * Plain fetch on purpose: it is the lowest common denominator of that ecosystem.
 *
 * Prefix caching is automatic on OpenAI: the system message (rules + document context) is
 * identical for every batch of a document, so batches 2+ hit the cache once it is long enough.
 */

import { endedBy, EngineError } from './errors';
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

function classify(
  status: number,
  code: unknown,
  message: string,
  retryAfter?: number,
): EngineError {
  const options = { status, ...(retryAfter === undefined ? {} : { retryAfterMs: retryAfter }) };
  if (code === 'insufficient_quota' || status === 402)
    return new EngineError('quota', message, options);
  if (code === 'rate_limit_exceeded' || status === 429)
    return new EngineError('rate_limit', message, options);
  if (status === 401 || status === 403) return new EngineError('auth', message, options);
  if (status >= 500) return new EngineError('server', message, options);
  return new EngineError('bad_request', message, options);
}

async function errorFrom(response: Response): Promise<EngineError> {
  let code: unknown;
  let message = response.statusText;
  try {
    const text = await response.text();
    const body = JSON.parse(text) as { error?: { code?: unknown; message?: unknown } };
    code = body.error?.code;
    message = typeof body.error?.message === 'string' ? body.error.message : text;
  } catch {
    // non-JSON error body
  }
  return classify(response.status, code, message, retryAfterMs(response));
}

/** Errors inside a stream carry no HTTP status; some gateways put it in `code`. */
function streamError({ code, message }: { code?: unknown; message?: string }): EngineError {
  const status = Number(code);
  return classify(status >= 400 && status < 600 ? status : 500, code, message ?? 'stream error');
}

const NOT_AN_API_TEXT =
  'This address did not answer like a model service. Check the base URL in Settings.';
const notAnApi = (response: Response) =>
  new EngineError('bad_request', 'not an API response', {
    status: response.status,
    userText: NOT_AN_API_TEXT,
  });

interface ChunkShape {
  choices?: Array<{ delta?: { content?: string | null }; finish_reason?: string | null }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  } | null;
  error?: { code?: unknown; message?: string };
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
      if (init.signal?.aborted) throw endedBy(init.signal);
      throw new EngineError('network', error instanceof Error ? error.message : String(error));
    }
    if (!response.ok) throw await errorFrom(response);
    // A web page (wrong path, sign-in wall): every batch would come back empty.
    if (response.headers.get('content-type')?.includes('text/html')) throw notAnApi(response);
    return response;
  };

  /** Older servers reject the field that asks for token counts. */
  let askForUsage = true;

  return {
    id: 'openai-compatible',
    promptCaching: 'auto',

    async *stream(request: ChatRequest, signal: AbortSignal): AsyncGenerator<ChatEvent> {
      const system = request.context ? `${request.system}\n\n${request.context}` : request.system;
      const send = () =>
        call(endpoint(config.baseUrl, '/chat/completions'), {
          method: 'POST',
          headers,
          signal,
          body: JSON.stringify({
            model: request.model,
            stream: true,
            ...(askForUsage ? { stream_options: { include_usage: true } } : {}),
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: request.user },
            ],
          }),
        });
      const response = await send().catch((error: unknown) => {
        const unsupported =
          error instanceof EngineError &&
          error.kind === 'bad_request' &&
          error.message.includes('stream_options');
        if (!askForUsage || !unsupported) throw error;
        askForUsage = false;
        return send();
      });
      if (!response.body) throw new EngineError('server', 'empty response body');

      let usage = { input: 0, output: 0, cached: 0 };
      let ended = false;
      try {
        for await (const data of sseData(response.body)) {
          if (data === '[DONE]') {
            ended = true;
            break;
          }
          let chunk: ChunkShape;
          try {
            chunk = JSON.parse(data) as ChunkShape;
          } catch {
            continue; // keep-alive comments or partial garbage
          }
          if (chunk.error) throw streamError(chunk.error);
          if (chunk.choices?.[0]?.finish_reason) ended = true;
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
        if (signal.aborted) throw endedBy(signal);
        if (error instanceof EngineError) throw error;
        throw new EngineError('network', error instanceof Error ? error.message : String(error));
      }
      // Cut off: the pipeline asks again for what is missing, as one batch.
      if (!ended) throw new EngineError('server', 'stream ended early');
      yield { type: 'usage', usage };
    },

    async listModels(signal) {
      const response = await call(endpoint(config.baseUrl, '/models'), { headers, signal });
      const body = (await response.json().catch(() => null)) as { data?: unknown } | null;
      if (!Array.isArray(body?.data)) throw notAnApi(response);
      return body.data
        .map((m: { id?: unknown } | null) => m?.id)
        .filter((id): id is string => typeof id === 'string')
        .sort();
    },
  };
}
