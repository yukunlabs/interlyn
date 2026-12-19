// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  createAnthropicTransport,
  supportsEffort,
  supportsServerFallback,
} from '../../../src/background/engines/anthropic';
import { createLlmEngine } from '../../../src/background/engines/llm-engine';
import { createOpenAiCompatibleTransport } from '../../../src/background/engines/openai-compatible';
import type { ChatTransport, TranslationEngine } from '../../../src/background/engines/types';
import type { SegmentPayload } from '../../../src/shared/types';
import { createMockFetch, FAKE_BRIEF, MODEL_PREFIX } from '../../support/mock-llm';

const segments: SegmentPayload[] = [
  {
    id: 'a#0',
    kind: 'block',
    source: 'Memory lets an <g1>agent</g1> carry context.',
    placeholders: { g1: { kind: 'pair', tagName: 'a' } },
  },
  {
    id: 'b#0',
    kind: 'block',
    source: 'Second paragraph with "quotes" and \u4e2d\u6587.',
    placeholders: {},
  },
];
const document = {
  title: 'Agent memory',
  url: 'https://x.dev/',
  glossary: [{ source: 'agent', target: '\u667a\u80fd\u4f53' }],
  outline: [],
  mainText: 'Memory lets an agent carry context.',
};

async function translateAll(engine: TranslationEngine) {
  const out = [];
  for await (const item of engine.translate(
    { segments, style: 'faithful', targetLang: 'zh-CN', document },
    new AbortController().signal,
  )) {
    out.push(item);
  }
  return out;
}

const transports: Array<[string, (f: typeof fetch) => ChatTransport, string]> = [
  [
    'openai-compatible',
    (f) =>
      createOpenAiCompatibleTransport({
        baseUrl: 'https://llm.test/v1',
        apiKey: 'sk-test',
        fetch: f,
      }),
    'gpt-mock',
  ],
  [
    'anthropic',
    (f) =>
      createAnthropicTransport({ apiKey: 'sk-ant-test', baseUrl: 'https://llm.test', fetch: f }),
    'claude-haiku-5-5',
  ],
];

describe.each(transports)('%s transport', (_name, make, model) => {
  it('refuses automatic redirects for model discovery and translation', async () => {
    const local = createMockFetch();
    const redirects: RequestRedirect[] = [];
    const transport = make((input, init) => {
      redirects.push(new Request(input, init).redirect);
      return local.fetch(input, init);
    });
    await transport.listModels(new AbortController().signal);
    await translateAll(createLlmEngine(transport, { translate: model, brief: model }));
    expect(redirects).toEqual(['error', 'error']);
  });

  it('streams a batch: one result per JSONL line (lines split across SSE chunks), then usage', async () => {
    const mock = createMockFetch({ chunkSize: 5, cachedTokens: 800 });
    const engine = createLlmEngine(make(mock.fetch), { translate: model, brief: model });
    const out = await translateAll(engine);
    expect(out.slice(0, 2)).toEqual([
      { id: 'a#0', translated: `${MODEL_PREFIX}${segments[0]!.source}`, origin: 'llm' },
      { id: 'b#0', translated: `${MODEL_PREFIX}${segments[1]!.source}`, origin: 'llm' },
    ]);
    expect(out[2]).toMatchObject({ type: 'usage', usage: { cached: 800 } });
  });

  it('produces a validated brief', async () => {
    const mock = createMockFetch();
    const engine = createLlmEngine(make(mock.fetch), { translate: model, brief: model });
    const { brief } = await engine.brief(
      {
        url: 'https://x.dev/',
        title: 'T',
        outline: [],
        mainText: 'text',
        userGlossary: [],
        sourceLang: 'en',
        targetLang: 'zh-CN',
      },
      new AbortController().signal,
    );
    expect(brief).toEqual(FAKE_BRIEF);
  });

  it('parses a streamed dictionary entry for the selected headword', async () => {
    const mock = createMockFetch({ chunkSize: 5 });
    const engine = createLlmEngine(make(mock.fetch), { translate: model, brief: model });
    const { entry } = await engine.lookup(
      {
        text: 'supply',
        context: 'These notes supply useful context.',
        title: 'Notes',
        sourceLang: 'en',
        targetLang: 'zh-CN',
      },
      new AbortController().signal,
    );
    expect(entry.headword).toBe('supply');
    expect(entry.inContext).toContain('supply');
    expect(entry.examples).toHaveLength(2);
  });

  it.each([
    [401, undefined, 'auth'],
    [429, undefined, 'rate_limit'],
    [500, undefined, 'server'],
    [404, undefined, 'bad_request'],
  ])('classifies HTTP %i as %s', async (status, errorCode, kind) => {
    const mock = createMockFetch({ status, ...(errorCode ? { errorCode } : {}) });
    const engine = createLlmEngine(make(mock.fetch), { translate: model, brief: model });
    await expect(translateAll(engine)).rejects.toMatchObject({ kind });
  });

  it('counts the tokens of a dictionary answer that could not be read', async () => {
    const engine = createLlmEngine(
      {
        ...createOpenAiCompatibleTransport({ baseUrl: 'https://x.dev/v1', apiKey: 'k' }),
        async *stream() {
          await Promise.resolve();
          yield { type: 'text', text: 'no entry' };
          yield { type: 'usage', usage: { input: 30, output: 4, cached: 0 } };
        },
      },
      { translate: 'm', brief: 'm' },
    );
    await expect(
      engine.lookup({ text: 'agent', context: '', title: '' }, new AbortController().signal),
    ).rejects.toMatchObject({ kind: 'invalid_output', usage: { input: 30, output: 4 } });
  });

  it('classifies a network failure as transient', async () => {
    const failing = (() => Promise.reject(new TypeError('Failed to fetch'))) as typeof fetch;
    const engine = createLlmEngine(make(failing), { translate: model, brief: model });
    await expect(translateAll(engine)).rejects.toMatchObject({ kind: 'network' });
  });

  it('lists models', async () => {
    const mock = createMockFetch();
    const models = await make(mock.fetch).listModels(new AbortController().signal);
    expect(models.length).toBeGreaterThan(0);
  });
});

describe('openai-compatible request shape', () => {
  it('sends rules + document context as one stable system message, the batch as the user message', async () => {
    const mock = createMockFetch();
    await translateAll(
      createLlmEngine(
        createOpenAiCompatibleTransport({
          baseUrl: 'https://llm.test/v1/',
          apiKey: 'sk-test',
          fetch: mock.fetch,
        }),
        { translate: 'gpt-mock', brief: 'gpt-mock' },
      ),
    );
    const [request] = mock.requests;
    expect(request!.path).toBe('/v1/chat/completions');
    expect(request!.headers.authorization).toBe('Bearer sk-test');
    const body = request!.body as {
      stream: boolean;
      messages: Array<{ role: string; content: string }>;
      temperature?: number;
    };
    expect(body.stream).toBe(true);
    expect(body.temperature).toBeUndefined();
    expect(body.messages.map((m) => m.role)).toEqual(['system', 'user']);
    expect(body.messages[0]!.content).toContain('# Document context');
    expect(body.messages[1]!.content).toContain('"id":"a#0"');
  });

  it('treats 429 insufficient_quota as quota (not a rate limit)', async () => {
    const mock = createMockFetch({ status: 429, errorCode: 'insufficient_quota' });
    const engine = createLlmEngine(
      createOpenAiCompatibleTransport({
        baseUrl: 'https://llm.test/v1',
        apiKey: 'k',
        fetch: mock.fetch,
      }),
      { translate: 'm', brief: 'm' },
    );
    await expect(translateAll(engine)).rejects.toMatchObject({ kind: 'quota', retryAfterMs: 7000 });
  });

  it('works without an API key for local servers', async () => {
    const mock = createMockFetch();
    await translateAll(
      createLlmEngine(
        createOpenAiCompatibleTransport({
          baseUrl: 'http://localhost:11434/v1',
          apiKey: '',
          fetch: mock.fetch,
        }),
        { translate: 'llama', brief: 'llama' },
      ),
    );
    expect(mock.requests[0]!.headers.authorization).toBeUndefined();
  });
});

describe('anthropic request shape', () => {
  async function bodyFor(model: string) {
    const mock = createMockFetch();
    await translateAll(
      createLlmEngine(
        createAnthropicTransport({
          apiKey: 'sk-ant-test',
          baseUrl: 'https://llm.test',
          fetch: mock.fetch,
        }),
        { translate: model, brief: model },
      ),
    );
    return mock.requests[0]!;
  }

  it('caches the document context and uses low effort; never sends sampling params', async () => {
    const request = await bodyFor('claude-haiku-5-5');
    const body = request.body as {
      system: Array<{ text: string; cache_control?: unknown }>;
      output_config?: { effort: string };
      temperature?: number;
      fallbacks?: unknown;
    };
    expect(request.headers.authorization).toBe('Bearer sk-ant-test'); // SDK 1.x sends keys as Bearer
    expect(body.system).toHaveLength(2);
    expect(body.system[0]!.cache_control).toBeUndefined();
    expect(body.system[1]!.cache_control).toEqual({ type: 'ephemeral' });
    expect(body.system[1]!.text).toContain('# Document context');
    expect(body.output_config).toEqual({ effort: 'low' });
    expect(body.temperature).toBeUndefined();
    expect(body.fallbacks).toBeUndefined(); // Haiku: no server-side fallback
  });

  it('enables the server-side refusal fallback on models that support it', async () => {
    const request = await bodyFor('claude-opus-5-5');
    expect((request.body as { fallbacks?: unknown }).fallbacks).toBe('default');
    expect(request.headers['anthropic-beta']).toContain('server-side-fallback-2026-07-01');
  });

  it('knows which models accept effort / fallbacks', () => {
    expect(supportsEffort('claude-haiku-5-5')).toBe(true);
    expect(supportsEffort('claude-haiku-4-5')).toBe(false);
    expect(supportsServerFallback('claude-sonnet-5-5')).toBe(true);
    expect(supportsServerFallback('claude-haiku-5-5')).toBe(false);
  });
});

const encoder = new TextEncoder();
/** An SSE answer of these `data:` payloads, left open or closed at the end. */
const sseResponse = (payloads: unknown[], onCancel?: () => void) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const data of payloads)
          controller.enqueue(
            encoder.encode(`data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`),
          );
        if (!onCancel) controller.close();
      },
      ...(onCancel ? { cancel: onCancel } : {}),
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );
const openAi = (answer: (body: Record<string, unknown>) => Response | Promise<Response>) =>
  createOpenAiCompatibleTransport({
    baseUrl: 'https://llm.test/v1',
    apiKey: 'k',
    fetch: (_input, init) =>
      Promise.resolve(
        answer(JSON.parse((init?.body as string) || '{}') as Record<string, unknown>),
      ),
  });
const request = {
  model: 'm',
  system: 's',
  user: 'u',
  maxOutputTokens: 100,
  purpose: 'translate' as const,
};
async function textOf(transport: ChatTransport, signal = new AbortController().signal) {
  let text = '';
  for await (const event of transport.stream(request, signal))
    if (event.type === 'text') text += event.text;
  return text;
}
const delta = (content: string, finish?: string) => ({
  choices: [{ delta: { content }, finish_reason: finish ?? null }],
});

describe('incomplete and foreign answers', () => {
  it('accepts a finished stream with either end marker', async () => {
    expect(await textOf(openAi(() => sseResponse([delta('a'), '[DONE]'])))).toBe('a');
    expect(await textOf(openAi(() => sseResponse([delta('a'), delta('', 'stop')])))).toBe('a');
  });

  it('reports a stream cut off before its end as retryable', async () => {
    await expect(textOf(openAi(() => sseResponse([delta('a')])))).rejects.toMatchObject({
      kind: 'server',
    });
  });

  it('stops with an explanation when the address serves a web page', async () => {
    const page = () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } });
    for (const call of [
      textOf(openAi(page)),
      openAi(page).listModels(new AbortController().signal),
    ])
      await expect(call).rejects.toMatchObject({
        kind: 'bad_request',
        userText: expect.stringContaining('base URL') as string,
      });
  });

  it('closes the connection when it stops reading early', async () => {
    let cancelled = false;
    const stream = sseResponse([delta('a'), '[DONE]'], () => (cancelled = true));
    expect(await textOf(openAi(() => stream))).toBe('a');
    expect(cancelled).toBe(true);
  });

  it('classifies errors that arrive inside a stream', async () => {
    const failing = (error: unknown) => textOf(openAi(() => sseResponse([{ error }])));
    await expect(failing({ code: 429, message: 'slow down' })).rejects.toMatchObject({
      kind: 'rate_limit',
    });
    await expect(failing({ code: 'insufficient_quota' })).rejects.toMatchObject({ kind: 'quota' });
    await expect(failing({ message: 'boom' })).rejects.toMatchObject({ kind: 'server' });
  });

  it('works with servers that reject stream_options', async () => {
    const seen: boolean[] = [];
    const transport = openAi((body) => {
      seen.push('stream_options' in body);
      return 'stream_options' in body
        ? Response.json({ error: { message: 'stream_options: extra fields' } }, { status: 422 })
        : sseResponse([delta('a'), '[DONE]']);
    });
    expect(await textOf(transport)).toBe('a');
    expect(await textOf(transport)).toBe('a');
    expect(seen).toEqual([true, false, false]);
  });

  it('retries an overloaded Anthropic stream instead of stopping the page', async () => {
    const failing = (type: string) =>
      textOf(
        createAnthropicTransport({
          apiKey: 'k',
          baseUrl: 'https://llm.test',
          fetch: () =>
            Promise.resolve(
              new Response(
                `event: error\ndata: ${JSON.stringify({ type: 'error', error: { type, message: 'x' } })}\n\n`,
                { headers: { 'content-type': 'text/event-stream' } },
              ),
            ),
        }),
      );
    await expect(failing('overloaded_error')).rejects.toMatchObject({ kind: 'server' });
    await expect(failing('rate_limit_error')).rejects.toMatchObject({ kind: 'rate_limit' });
  });
});

describe('servers that never answer', () => {
  it('gives up waiting for response headers', async () => {
    const { createProviderFetch } = await import('../../../src/background/engines/provider-fetch');
    const hang: typeof fetch = (_input, init) =>
      new Promise((_, reject) =>
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error)),
      );
    const send = createProviderFetch('https://llm.test', hang, 20);
    await expect(send('https://llm.test/v1')).rejects.toMatchObject({ kind: 'network' });
  });

  it.each(transports)('%s: a time limit is not a cancellation', async (_name, make) => {
    const hang: typeof fetch = (_input, init) =>
      new Promise((_, reject) =>
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error)),
      );
    await expect(textOf(make(hang), AbortSignal.timeout(20))).rejects.toMatchObject({
      kind: 'network',
    });
    const closed = new AbortController();
    const reading = textOf(make(hang), closed.signal);
    closed.abort();
    await expect(reading).rejects.toMatchObject({ kind: 'aborted' });
  });
});

describe('stalled streams', () => {
  it('a stream that goes quiet is cut off as a (retryable) network error', async () => {
    const { sseData } = await import('../../../src/background/engines/sse');
    const silent = new ReadableStream<Uint8Array>({ start() {} }); // never sends anything
    const read = (async () => {
      for await (const _ of sseData(silent, 20)) void _;
    })();
    await expect(read).rejects.toMatchObject({ kind: 'network' });
  });
});
