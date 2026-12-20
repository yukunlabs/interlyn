/**
 * A fake LLM provider speaking both wire formats our engines use — OpenAI Chat Completions SSE
 * and Anthropic Messages SSE — so engines can be tested end to end (HTTP, streaming, parsing,
 * caching fields, errors) without calling a provider.
 *
 * Translation: every task line {"id","s"} becomes {"id","t":"[Model] "+s}. A brief request
 * (Pass 1) gets a fixed brief. The stream is cut into small pieces so JSONL lines span chunks.
 */

export const MODEL_PREFIX = '[Model] ';

export const FAKE_BRIEF = {
  domain: 'AI agents / LLM engineering',
  audience: 'engineers',
  tone: 'technical',
  summary:
    '\u672c\u6587\u4ecb\u7ecd\u667a\u80fd\u4f53\u8bb0\u5fc6\u7684\u7ec4\u6210\u90e8\u5206\u3002',
  glossary: [
    { source: 'agent memory', target: '\u667a\u80fd\u4f53\u8bb0\u5fc6' },
    { source: 'memory', target: '\u8bb0\u5fc6' },
  ],
  names: [],
};

export interface MockLlmOptions {
  /** Optional fixture translation for cases that require two different writing systems. */
  translate?: (source: string) => string;
  /** Dictionary entry for every word that is looked up, instead of {@link fakeEntry}. */
  entry?: ReturnType<typeof fakeEntry>;
  /** Respond with this HTTP status (and an error body) instead of a completion. */
  status?: number;
  errorCode?: string;
  /** Retry-After on simulated HTTP errors, in seconds. */
  retryAfterSeconds?: number;
  /** Characters per SSE text delta. */
  chunkSize?: number;
  /** Report this many cached input tokens (prompt-cache hit). */
  cachedTokens?: number;
}

export interface RecordedRequest {
  provider: 'openai' | 'anthropic';
  path: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function isBrief(system: string): boolean {
  return system.includes('Prepare a translation brief');
}

function isLookup(system: string): boolean {
  return system.includes('bilingual dictionary editor');
}

/** A realistic dictionary entry (src/core/prompt/lookup.ts) for the selected word. */
export function fakeEntry(user: string) {
  const word = /^Selected text: (.+)$/m.exec(user)?.[1]?.trim().toLowerCase() ?? 'provide';
  return {
    headword: word,
    phonetic: { uk: 'prəˈvaɪd', us: 'prəˈvaɪd' },
    senses: [
      {
        pos: 'v.',
        meanings: [
          '\u63d0\u4f9b\uff0c\u4f9b\u7ed9',
          '\u89c4\u5b9a\uff08\u6cd5\u5f8b\u3001\u5408\u540c\u7b49\uff09',
          '\u4e3a……\u4f5c\u51c6\u5907\uff08\u4e0e for \u8fde\u7528\uff09',
        ],
        key: [0],
      },
      { pos: 'v.', meanings: ['\u4f9b\u517b\uff0c\u629a\u517b'], key: [] },
    ],
    examples: [
      {
        en: 'The wiki provides the agent with links to related notes.',
        zh: '\u8fd9\u4e2a\u7ef4\u57fa\u4e3a\u667a\u80fd\u4f53\u63d0\u4f9b\u4e86\u6307\u5411\u76f8\u5173\u7b14\u8bb0\u7684\u94fe\u63a5\u3002',
      },
      {
        en: 'The hotel provides guests with free breakfast.',
        zh: '\u8fd9\u5bb6\u9152\u5e97\u4e3a\u4f4f\u5ba2\u63d0\u4f9b\u514d\u8d39\u65e9\u9910\u3002',
      },
    ],
    inContext: `\u8fd9\u91cc\u7684 ${word} \u610f\u4e3a"\u63d0\u4f9b"\uff0c\u7528\u7684\u662f provide A with B\uff08\u4e3a A \u63d0\u4f9b B\uff09\u7684\u7ed3\u6784\uff1a\u7b14\u8bb0\u4e4b\u95f4\u7684\u94fe\u63a5\u76f8\u5f53\u4e8e\u7ed9 Claude \u4e00\u5f20"\u5730\u56fe"\uff0c\u5e2e\u52a9\u5b83\u5728\u9700\u8981\u65f6\u5feb\u901f\u627e\u5230\u76f8\u5173\u8bb0\u5fc6\u3002`,
  };
}

/** What the model answers for this system + user prompt. */
function answer(system: string, user: string, options: MockLlmOptions): string {
  if (isBrief(system)) return JSON.stringify(FAKE_BRIEF);
  if (isLookup(system)) {
    // JSON Lines in reading order, as the lookup prompt asks (src/core/prompt/lookup.ts).
    const e = options.entry ?? fakeEntry(user);
    return [
      { headword: e.headword, ...e.phonetic },
      { inContext: e.inContext },
      ...e.senses,
      ...e.examples.map((x) => ({ example: x.en, translation: x.zh })),
    ]
      .map((line) => JSON.stringify(line))
      .join('\n');
  }
  return translateTask(user, options.translate);
}

function translateTask(user: string, translate = (s: string) => MODEL_PREFIX + s): string {
  return user
    .split('\n')
    .filter((line) => line.startsWith('{"id":'))
    .map((line) => {
      const { id, s } = JSON.parse(line) as { id: string; s: string };
      return JSON.stringify({ id, t: translate(s) });
    })
    .join('\n');
}

function pieces(text: string, size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

const sse = (event: string | null, data: unknown) =>
  `${event ? `event: ${event}\n` : ''}data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`;

export interface MockResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export function openAiResponse(
  body: Record<string, unknown>,
  options: MockLlmOptions = {},
): MockResponse {
  if (options.status && options.status >= 400) {
    return {
      status: options.status,
      headers: {
        'content-type': 'application/json',
        'retry-after': String(options.retryAfterSeconds ?? 7),
      },
      body: JSON.stringify({
        error: { message: `mock error ${options.status}`, code: options.errorCode ?? null },
      }),
    };
  }
  const messages = body.messages as Array<{ role: string; content: string }>;
  const system = messages.find((m) => m.role === 'system')?.content ?? '';
  const user = messages.find((m) => m.role === 'user')?.content ?? '';
  const text = answer(system, user, options);
  let out = '';
  for (const piece of pieces(text, options.chunkSize ?? 7)) {
    out += sse(null, { choices: [{ index: 0, delta: { content: piece } }] });
  }
  out += sse(null, {
    choices: [],
    usage: {
      prompt_tokens: 1000,
      completion_tokens: Math.ceil(text.length / 4),
      prompt_tokens_details: { cached_tokens: options.cachedTokens ?? 0 },
    },
  });
  out += sse(null, '[DONE]');
  return { status: 200, headers: { 'content-type': 'text/event-stream' }, body: out };
}

export function anthropicResponse(
  body: Record<string, unknown>,
  options: MockLlmOptions = {},
): MockResponse {
  if (options.status && options.status >= 400) {
    const type =
      options.status === 429
        ? 'rate_limit_error'
        : options.status === 401
          ? 'authentication_error'
          : 'api_error';
    return {
      status: options.status,
      headers: {
        'content-type': 'application/json',
        'retry-after': String(options.retryAfterSeconds ?? 7),
      },
      body: JSON.stringify({
        type: 'error',
        error: { type, message: `mock error ${options.status}` },
      }),
    };
  }
  const system = (body.system as Array<{ text: string }>).map((b) => b.text).join('\n');
  const messages = body.messages as Array<{ role: string; content: string }>;
  const user = messages.find((m) => m.role === 'user')?.content ?? '';
  const text = answer(system, user, options);
  const model = String(body.model);
  let out = sse('message_start', {
    type: 'message_start',
    message: {
      id: 'msg_mock',
      type: 'message',
      role: 'assistant',
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: {
        input_tokens: 200,
        output_tokens: 1,
        cache_read_input_tokens: options.cachedTokens ?? 0,
        cache_creation_input_tokens: 0,
      },
    },
  });
  out += sse('content_block_start', {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'text', text: '' },
  });
  for (const piece of pieces(text, options.chunkSize ?? 7)) {
    out += sse('content_block_delta', {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: piece },
    });
  }
  out += sse('content_block_stop', { type: 'content_block_stop', index: 0 });
  out += sse('message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: Math.ceil(text.length / 4) },
  });
  out += sse('message_stop', { type: 'message_stop' });
  return { status: 200, headers: { 'content-type': 'text/event-stream' }, body: out };
}

export function modelsResponse(provider: 'openai' | 'anthropic'): MockResponse {
  const ids =
    provider === 'openai' ? ['gpt-mock-mini', 'gpt-mock'] : ['claude-haiku-5-5', 'claude-opus-5-5'];
  const body =
    provider === 'openai'
      ? { object: 'list', data: ids.map((id) => ({ id, object: 'model' })) }
      : {
          data: ids.map((id) => ({
            id,
            type: 'model',
            display_name: id,
            created_at: '2026-01-01T00:00:00Z',
          })),
          has_more: false,
          first_id: ids[0],
          last_id: ids[ids.length - 1],
        };
  return {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  };
}

/** Routes one request (path decides the provider). Shared by the fake fetch and the HTTP server. */
export function mockLlmRoute(
  method: string,
  path: string,
  bodyText: string,
  options: MockLlmOptions,
): { provider: 'openai' | 'anthropic'; response: MockResponse; body: Record<string, unknown> } {
  const body = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {};
  if (path.endsWith('/chat/completions'))
    return { provider: 'openai', response: openAiResponse(body, options), body };
  if (path.endsWith('/v1/messages'))
    return { provider: 'anthropic', response: anthropicResponse(body, options), body };
  if (method === 'GET' && path.endsWith('/v1/models') && !path.includes('openai')) {
    return { provider: 'anthropic', response: modelsResponse('anthropic'), body };
  }
  if (method === 'GET' && path.endsWith('/models'))
    return { provider: 'openai', response: modelsResponse('openai'), body };
  return { provider: 'openai', response: { status: 404, headers: {}, body: '{}' }, body };
}

/** A `fetch` implementation backed by the mock provider; records every request. */
export function createMockFetch(options: MockLlmOptions = {}) {
  const requests: RecordedRequest[] = [];
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const bodyText = request.method === 'GET' ? '' : await request.text();
    const { provider, response, body } = mockLlmRoute(
      request.method,
      url.pathname,
      bodyText,
      options,
    );
    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => (headers[key] = value));
    requests.push({ provider, path: url.pathname, headers, body });
    return new Response(response.body, { status: response.status, headers: response.headers });
  };
  return { fetch: fetchImpl, requests };
}
