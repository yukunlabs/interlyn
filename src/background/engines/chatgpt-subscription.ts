/**
 * ChatGPT subscription transport: OpenAI Responses API paid by the user's
 * ChatGPT plan, authorized with the Sign in with ChatGPT access token (src/background/auth).
 *
 * Subscription request constraints:
 * - `POST /v1/responses` with `stream: true` and `store: false`; system text goes in
 *   `instructions` (system-role input items are rejected); no temperature / top_p /
 *   max_output_tokens / metadata / truncation / user / previous_response_id.
 * - Only `response.completed` counts as success; `response.failed` / `response.incomplete` /
 *   `error` events end the request.
 * - 401: the access token may just have expired → refresh once and retry; then "sign in again".
 *   429 `subscription_sharing_usage_limit_exceeded`: plan limit reached → stop, never retry.
 *   403 `subscription_sharing_user_not_eligible`: the account cannot use plan usage.
 *   503: transient (backoff in the pipeline).
 * - Reasoning effort keeps latency down: `low` for translation; dictionary lookups (short, the
 *   reader is waiting) try `none`, then `minimal`, then `low`. Models accept different levels
 *   and plan usage doesn't document them, so a 400 naming `reasoning` moves to the next level
 *   for that model (remembered), and finally sends no effort at all.
 * Prefix caching is automatic: `instructions` (rules + document context) is identical for every
 * batch of a document.
 */

import { RELOGIN_TEXT } from '../auth/chatgpt-auth';
import { endedBy, EngineError } from './errors';
import { createProviderFetch } from './provider-fetch';
import { sseData } from './sse';
import type { ChatEvent, ChatRequest, ChatTransport } from './types';

export interface ChatGptTransportConfig {
  /** e.g. https://api.openai.com/v1 */
  apiBase: string;
  accessToken(options?: { rejected?: string }): Promise<string>;
  fetch?: typeof fetch;
}

const USAGE_LIMIT_TEXT =
  'Your shared ChatGPT subscription usage limit has been reached. Check Usage in ChatGPT Settings for the reset time.';
const NOT_ELIGIBLE_TEXT =
  'This account cannot use ChatGPT subscription translation. It requires an eligible Plus or Pro plan in a supported region.';
const GRANT_TEXT = 'ChatGPT authorization is incomplete. Sign out in Settings, then sign in again.';

const EFFORTS: Record<ChatRequest['purpose'], readonly string[]> = {
  lookup: ['none', 'minimal', 'low'],
  translate: ['low'],
  brief: ['low'],
};

/** `model|effort` pairs the API rejected; shared by every transport instance. */
const rejectedEfforts = new Set<string>();

interface ErrorInfo {
  code?: string;
  message: string;
  param?: string;
}

async function readError(response: Response): Promise<ErrorInfo> {
  const info = await readErrorBody(response);
  // The docs ask to keep the request id for diagnostics (not a secret).
  const requestId =
    response.headers.get('openai-request-id') ?? response.headers.get('x-request-id');
  return requestId ? { ...info, message: `${info.message} (request id ${requestId})` } : info;
}

async function readErrorBody(response: Response): Promise<ErrorInfo> {
  let text = '';
  try {
    text = await response.text();
    const body = JSON.parse(text) as {
      error?: { code?: unknown; message?: unknown; param?: unknown };
      detail?: unknown;
    };
    const error = body.error;
    return {
      ...(typeof error?.code === 'string' ? { code: error.code } : {}),
      ...(typeof error?.param === 'string' ? { param: error.param } : {}),
      message:
        typeof error?.message === 'string'
          ? error.message
          : typeof body.detail === 'string'
            ? body.detail
            : response.statusText,
    };
  } catch {
    return { message: text.slice(0, 200) || response.statusText };
  }
}

/** Maps a plan-usage error (HTTP status + error.code) to an EngineError. */
function planError(status: number, info: ErrorInfo): EngineError {
  const message = info.message.slice(0, 300);
  const options = { status };
  switch (info.code) {
    case 'subscription_sharing_usage_limit_exceeded':
      return new EngineError('quota', message, { ...options, userText: USAGE_LIMIT_TEXT });
    case 'subscription_sharing_user_not_eligible':
      return new EngineError('auth', message, { ...options, userText: NOT_ELIGIBLE_TEXT });
    case 'subscription_sharing_invalid_user':
      return new EngineError('auth', message, { ...options, userText: RELOGIN_TEXT });
    case 'chatpass_v2_scope_not_authorized':
    case 'chatpass_v2_invalid_authorization_context':
      return new EngineError('auth', message, { ...options, userText: GRANT_TEXT });
    case 'subscription_sharing_usage_unavailable':
    case 'subscription_sharing_user_unavailable':
      return new EngineError('server', message, options);
  }
  if (status === 401)
    return new EngineError('auth', message, { ...options, userText: RELOGIN_TEXT });
  if (status === 403) return new EngineError('auth', message, { ...options, userText: GRANT_TEXT });
  if (status === 429) return new EngineError('rate_limit', message, options);
  if (status >= 500) return new EngineError('server', message, options);
  return new EngineError('bad_request', message, options);
}

/** Errors that arrive inside a stream have a code but no HTTP status. */
function streamError(info: ErrorInfo): EngineError {
  switch (info.code) {
    case 'rate_limit_exceeded':
      return planError(429, info);
    case 'context_length_exceeded':
      return planError(400, info);
    case 'invalid_prompt': // the model's policy turned down this passage, not the whole page
      return new EngineError('refusal', info.message.slice(0, 300));
    default:
      return planError(500, info);
  }
}

interface StreamEvent {
  type?: string;
  delta?: string;
  code?: string;
  message?: string;
  param?: string;
  response?: {
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      input_tokens_details?: { cached_tokens?: number };
    };
    error?: { code?: string; message?: string } | null;
    incomplete_details?: { reason?: string } | null;
  };
}

/**
 * Plan-usage model list: `{ models: [{ slug, display_name, visibility }] }`, showing the ones
 * with `visibility: "list"`; also accepts the standard `{ data: [{ id }] }` shape. Server order is
 * kept (it reflects OpenAI's ordering); if nothing is marked "list", every model is offered.
 */
export function modelIds(body: unknown): string[] {
  if (typeof body !== 'object' || body === null) return [];
  const { models, data } = body as { models?: unknown; data?: unknown };
  const strings = (values: unknown[]) => [
    ...new Set(values.filter((v): v is string => typeof v === 'string' && v.length > 0)),
  ];
  if (Array.isArray(models)) {
    const entries = models.filter(
      (m): m is { slug?: unknown; id?: unknown; visibility?: unknown } =>
        typeof m === 'object' && m !== null,
    );
    const listed = entries.filter((m) => m.visibility === 'list');
    return strings((listed.length > 0 ? listed : entries).map((m) => m.slug ?? m.id));
  }
  if (Array.isArray(data))
    return strings(
      data.map((m: unknown) =>
        typeof m === 'object' && m !== null ? (m as { id?: unknown }).id : undefined,
      ),
    );
  return [];
}

export function createChatGptTransport(config: ChatGptTransportConfig): ChatTransport {
  const doFetch = createProviderFetch(config.apiBase, config.fetch);
  const url = (path: string) => `${config.apiBase.replace(/\/+$/, '')}${path}`;

  /** One authorized request; refreshes the token once on 401. Returns the OK response. */
  const send = async (
    path: string,
    init: { method: string; body?: string; signal: AbortSignal },
  ): Promise<{ response: Response } | { error: EngineError; info: ErrorInfo }> => {
    let rejected: string | undefined;
    for (let attempt = 0; ; attempt++) {
      const token = await config.accessToken(rejected === undefined ? {} : { rejected });
      let response: Response;
      try {
        response = await doFetch(url(path), {
          method: init.method,
          headers: {
            authorization: `Bearer ${token}`,
            accept: init.method === 'POST' ? 'text/event-stream' : 'application/json',
            ...(init.body ? { 'content-type': 'application/json' } : {}),
          },
          ...(init.body ? { body: init.body } : {}),
          signal: init.signal,
        });
      } catch (error) {
        if (init.signal.aborted) throw endedBy(init.signal);
        throw new EngineError('network', error instanceof Error ? error.message : String(error));
      }
      if (response.ok) return { response };
      const info = await readError(response);
      if (
        response.status === 401 &&
        attempt === 0 &&
        info.code !== 'subscription_sharing_invalid_user'
      ) {
        rejected = token;
        continue;
      }
      return { error: planError(response.status, info), info };
    }
  };

  return {
    id: 'chatgpt-subscription',
    promptCaching: 'auto',

    async *stream(request: ChatRequest, signal: AbortSignal): AsyncGenerator<ChatEvent> {
      const instructions = request.context
        ? `${request.system}\n\n${request.context}`
        : request.system;
      const body = (effort: string | undefined) =>
        JSON.stringify({
          model: request.model,
          instructions,
          input: [{ role: 'user', content: request.user }],
          stream: true,
          store: false,
          ...(effort ? { reasoning: { effort } } : {}),
        });
      const nextEffort = () =>
        EFFORTS[request.purpose].find((e) => !rejectedEfforts.has(`${request.model}|${e}`));

      let effort = nextEffort();
      let result = await send('/responses', { method: 'POST', body: body(effort), signal });
      while (
        'error' in result &&
        effort !== undefined &&
        result.error.kind === 'bad_request' &&
        (result.info.param?.startsWith('reasoning') || /reasoning/i.test(result.info.message))
      ) {
        rejectedEfforts.add(`${request.model}|${effort}`);
        effort = nextEffort();
        result = await send('/responses', { method: 'POST', body: body(effort), signal });
      }
      if ('error' in result) throw result.error;
      const response = result.response;
      if (!response.body) throw new EngineError('server', 'empty response body');

      let completed = false;
      try {
        for await (const data of sseData(response.body)) {
          let event: StreamEvent;
          try {
            event = JSON.parse(data) as StreamEvent;
          } catch {
            continue;
          }
          switch (event.type) {
            case 'response.output_text.delta':
              if (event.delta) yield { type: 'text', text: event.delta };
              break;
            case 'response.completed': {
              const usage = event.response?.usage;
              completed = true;
              yield {
                type: 'usage',
                usage: {
                  input: usage?.input_tokens ?? 0,
                  output: usage?.output_tokens ?? 0,
                  cached: usage?.input_tokens_details?.cached_tokens ?? 0,
                },
              };
              break;
            }
            case 'response.failed': {
              const error = event.response?.error;
              throw streamError({
                ...(error?.code ? { code: error.code } : {}),
                message: error?.message ?? 'response failed',
              });
            }
            case 'response.incomplete':
              throw new EngineError(
                'server',
                `response incomplete: ${event.response?.incomplete_details?.reason ?? 'unknown'}`,
              );
            case 'error':
              throw streamError({
                ...(event.code ? { code: event.code } : {}),
                message: event.message ?? 'stream error',
                ...(event.param ? { param: event.param } : {}),
              });
          }
          if (completed) break;
        }
      } catch (error) {
        if (signal.aborted) throw endedBy(signal);
        if (error instanceof EngineError) throw error;
        throw new EngineError('network', error instanceof Error ? error.message : String(error));
      }
      if (!completed) throw new EngineError('server', 'stream ended before response.completed');
    },

    async listModels(signal) {
      const result = await send('/models', { method: 'GET', signal });
      if ('error' in result) throw result.error;
      return modelIds(await result.response.json().catch(() => null));
    },
  };
}
