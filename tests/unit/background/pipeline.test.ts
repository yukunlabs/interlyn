import { describe, expect, it, vi } from 'vitest';

import { EngineError } from '../../../src/background/engines/errors';
import { createMockEngine } from '../../../src/background/engines/mock';
import type {
  BatchInput,
  DocBrief,
  TranslationEngine,
} from '../../../src/background/engines/types';
import { createPipeline, type PipelineEvent } from '../../../src/background/pipeline';
import type { Logger } from '../../../src/shared/log';
import type { DocPayload } from '../../../src/shared/messages';
import type { SegmentPayload, SegmentResult } from '../../../src/shared/types';

const silent: Logger = { info: () => {}, warn: () => {} };
const tagged = (id: string): SegmentPayload => ({
  id,
  kind: 'block',
  source: `Read <g1>the guide</g1> about tools, then run <x1/> (${id}).`,
  placeholders: { g1: { kind: 'pair', tagName: 'a' }, x1: { kind: 'void', tagName: 'code' } },
});
const doc = (mainText = ''): DocPayload => ({
  url: 'https://x.dev/a',
  title: 'Agents',
  outline: [],
  mainText,
  lang: 'en',
});

/** An engine whose every translate() call is answered by the next function in `calls`. */
function scripted(
  calls: Array<(batch: BatchInput) => Array<SegmentResult | Error>>,
  base = createMockEngine(),
) {
  const seen: BatchInput[] = [];
  const engine: TranslationEngine = {
    ...base,
    async *translate(batch) {
      seen.push(batch);
      await Promise.resolve();
      const respond = calls.shift() ?? (() => []);
      for (const item of respond(batch)) {
        if (item instanceof Error) throw item;
        yield item;
      }
    },
  };
  return { engine, seen };
}

const ok = (s: SegmentPayload, prefix = 'Translated: ') => ({
  id: s.id,
  translated: prefix + s.source,
  origin: 'llm' as const,
});

async function run(
  engine: TranslationEngine,
  segments: SegmentPayload[],
  extra: Partial<Parameters<typeof createPipeline>[0]> = {},
) {
  const events: PipelineEvent[] = [];
  const pipeline = createPipeline({
    engine,
    doc: doc(),
    style: 'faithful',
    firstMention: false,
    log: silent,
    signal: new AbortController().signal,
    backoffMs: [0, 0],
    ...extra,
  });
  let thrown: unknown;
  await pipeline
    .translate(segments, 'viewport', (e) => events.push(e))
    .catch((e: unknown) => (thrown = e));
  return { events, thrown, pipeline };
}

describe('pipeline: validation, retry and fallback', () => {
  it('valid output is passed through', async () => {
    const s = tagged('a#0');
    const { engine } = scripted([(b) => b.segments.map((x) => ok(x))]);
    const { events } = await run(engine, [s]);
    expect(events).toEqual([
      {
        type: 'result',
        result: { id: 'a#0', translated: `Translated: ${s.source}`, origin: 'llm' },
      },
    ]);
  });

  it('level 1: a segment with broken tags is retried alone, with the error explained', async () => {
    const s = tagged('a#0');
    const { engine, seen } = scripted([
      () => [{ id: s.id, translated: 'Translated: Read the guide', origin: 'llm' }], // tags lost
      (b) => b.segments.map((x) => ok(x)),
    ]);
    const { events } = await run(engine, [s]);
    expect(seen).toHaveLength(2);
    expect(seen[1]!.segments.map((x) => x.id)).toEqual(['a#0']);
    expect(seen[1]!.retryNote).toContain('missing_tag');
    expect(events).toEqual([{ type: 'result', result: ok(s) }]);
  });

  it('level 2: still broken after the retry → plain text, marked plain_text_fallback', async () => {
    const s = tagged('a#0');
    const { engine } = scripted([
      () => [{ id: s.id, translated: '<g1>Invalid</g1><script>x</script>', origin: 'llm' }],
      () => [{ id: s.id, translated: 'Read <g1>the guide</g1> (no x1)', origin: 'llm' }],
    ]);
    const { events } = await run(engine, [s]);
    expect(events).toEqual([
      {
        type: 'result',
        result: {
          id: 'a#0',
          translated: 'Read the guide (no x1)',
          origin: 'llm',
          warnings: ['plain_text_fallback'],
        },
      },
    ]);
  });

  it('level 3: nothing usable → segment error (the page keeps the original)', async () => {
    const s = tagged('a#0');
    const missing = await run(scripted([() => [], () => []]).engine, [s]);
    expect(missing.events).toEqual([{ type: 'error', id: 'a#0', error: 'missing_segment' }]);

    const empty = await run(
      scripted([
        () => [{ id: s.id, translated: '<g9>', origin: 'llm' }],
        () => [{ id: s.id, translated: '<g1></g1>', origin: 'llm' }],
      ]).engine,
      [s],
    );
    expect(empty.events).toEqual([{ type: 'error', id: 'a#0', error: 'invalid_output' }]);
  });

  it('a soft glossary miss is reported as a warning, not rejected', async () => {
    const s: SegmentPayload = {
      id: 'a#0',
      kind: 'block',
      source: 'An agent remembers.',
      placeholders: {},
    };
    const { engine } = scripted([
      () => [{ id: s.id, translated: 'An agent remembers.', origin: 'llm' }],
    ]);
    const { events } = await run(engine, [s], { doc: doc('An agent remembers.') });
    expect(events[0]).toMatchObject({ type: 'result', result: { warnings: ['glossary_miss'] } });
  });
});

describe('pipeline: errors', () => {
  it('network/5xx errors are retried with backoff', async () => {
    const s = tagged('a#0');
    const { engine, seen } = scripted([
      () => [new EngineError('server', '503', { status: 503 })],
      () => [new EngineError('network', 'reset')],
      (b) => b.segments.map((x) => ok(x)),
    ]);
    const { events, thrown } = await run(engine, [s]);
    expect(thrown).toBeUndefined();
    expect(seen).toHaveLength(3);
    expect(events[0]).toMatchObject({ type: 'result' });
  });

  it('gives up after 2 retries and reports the segments as engine errors', async () => {
    const s = tagged('a#0');
    const { engine, seen } = scripted(
      [0, 1, 2].map(() => () => [new EngineError('server', '500')]),
    );
    const { events, thrown } = await run(engine, [s]);
    expect(seen).toHaveLength(3);
    expect(thrown).toMatchObject({ kind: 'server' });
    expect(events).toEqual([{ type: 'error', id: 'a#0', error: 'engine_error' }]);
  });

  it('429 / quota / auth are never retried: thrown at once', async () => {
    for (const kind of ['rate_limit', 'quota', 'auth'] as const) {
      const { engine, seen } = scripted([
        () => [new EngineError(kind, kind)],
        (b) => b.segments.map((x) => ok(x)),
      ]);
      const { thrown } = await run(engine, [tagged('a#0')]);
      expect(thrown).toMatchObject({ kind });
      expect(seen).toHaveLength(1);
    }
  });

  it('a fatal error stops the other batches at once (nothing more is sent)', async () => {
    let calls = 0;
    const engine: TranslationEngine = {
      ...createMockEngine(),
      async *translate(_batch, signal) {
        calls += 1;
        if (calls === 1) throw new EngineError('quota', 'quota');
        // The other batches are still being written: they must be cut off, not awaited.
        await new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(new EngineError('aborted', 'aborted'))),
        );
        yield* [];
      },
    };
    const many = Array.from({ length: 90 }, (_, i) => tagged(`s${i}#0`)); // 3 batches of ≤ 40
    const { thrown, events } = await run(engine, many);
    expect(thrown).toMatchObject({ kind: 'quota' });
    expect(events.every((e) => e.type === 'error' && e.error === 'stopped')).toBe(true);
    expect(events).toHaveLength(90);
  });

  it('abort stops quietly', async () => {
    const controller = new AbortController();
    const engine = createMockEngine({ delayMs: 1000 });
    const promise = run(engine, [tagged('a#0')], { signal: controller.signal });
    controller.abort();
    const { events, thrown } = await promise;
    expect(events).toEqual([]);
    expect(thrown).toMatchObject({ kind: 'aborted' });
  });
});

describe('pipeline: brief and first screen', () => {
  const brief: DocBrief = {
    domain: 'AI agents',
    audience: 'engineers',
    tone: 'technical',
    summary: 'About agent memory.',
    glossary: [{ source: 'memory', target: 'memory' }],
    names: [],
  };

  function briefEngine(delayMs: number) {
    const base = createMockEngine();
    const { engine, seen } = scripted(
      [(b) => b.segments.map((x) => ok(x)), (b) => b.segments.map((x) => ok(x))],
      {
        ...base,
        brief: vi.fn(
          () =>
            new Promise<{
              brief: DocBrief;
              usage: { input: number; output: number; cached: number };
            }>((resolve) =>
              setTimeout(
                () => resolve({ brief, usage: { input: 100, output: 50, cached: 0 } }),
                delayMs,
              ),
            ),
        ),
      },
    );
    return { engine, seen };
  }

  it('uses the brief (and its glossary) when it arrives within the timeout', async () => {
    const { engine, seen } = briefEngine(5);
    const onUsage = vi.fn();
    await run(engine, [tagged('a#0')], {
      doc: doc('Agents need memory.'),
      firstScreenTimeoutMs: 1000,
      onUsage,
    });
    expect(seen[0]!.document?.brief).toEqual(brief);
    expect(seen[0]!.document?.glossary.map((t) => t.source)).toEqual(
      expect.arrayContaining(['memory', 'agent']),
    );
    expect(onUsage).toHaveBeenCalledWith({ input: 100, output: 50, cached: 0 }, 'brief');
  });

  it('does not wait past the timeout: the first batch goes with provisional context', async () => {
    const { engine, seen } = briefEngine(200);
    const pipeline = createPipeline({
      engine,
      doc: doc('Agents need memory.'),
      style: 'faithful',
      firstMention: false,
      log: silent,
      signal: new AbortController().signal,
      firstScreenTimeoutMs: 20,
    });
    const t0 = Date.now();
    await pipeline.translate([tagged('a#0')], 'viewport', () => {});
    expect(Date.now() - t0).toBeLessThan(150);
    expect(seen[0]!.document?.brief).toBeUndefined();
    expect(pipeline.briefState).toBe('pending');

    await vi.waitFor(() => expect(pipeline.briefState).toBe('ready'));
    await pipeline.translate([tagged('b#0')], 'viewport', () => {});
    expect(seen[1]!.document?.brief).toEqual(brief); // later batches get the full brief
  });

  it('carries rolling context and annotated terms into later batches', async () => {
    const first: SegmentPayload = {
      id: 'a#0',
      kind: 'block',
      source: 'An agent remembers.',
      placeholders: {},
    };
    const second: SegmentPayload = {
      id: 'b#0',
      kind: 'block',
      source: 'The agent forgets.',
      placeholders: {},
    };
    const { engine, seen } = scripted([
      () => [{ id: 'a#0', translated: 'The agent (agent) remembers.', origin: 'llm' }],
      () => [{ id: 'b#0', translated: 'The agent forgets.', origin: 'llm' }],
    ]);
    const pipeline = createPipeline({
      engine,
      doc: doc('An agent remembers. The agent forgets.'),
      style: 'faithful',
      firstMention: true,
      log: silent,
      signal: new AbortController().signal,
      firstScreenTimeoutMs: 0,
    });
    await pipeline.translate([first], 'viewport', () => {});
    await pipeline.translate([second], 'viewport', () => {});
    expect(seen[1]!.rolling?.previous).toEqual([
      { source: 'An agent remembers.', translation: 'The agent (agent) remembers.' },
    ]);
    expect(seen[1]!.rolling?.annotated).toEqual(['agent']);
    expect(seen[1]!.firstMention).toBe(true);
  });
});

describe('persistent cache', () => {
  /** In-memory TranslationCache. */
  function memoryCache() {
    const translations = new Map<string, string>();
    const briefs = new Map<string, DocBrief>();
    return {
      translations,
      cache: {
        get: (keys: string[]) =>
          Promise.resolve(
            new Map(keys.filter((k) => translations.has(k)).map((k) => [k, translations.get(k)!])),
          ),
        put: (entries: Array<{ key: string; translated: string }>) =>
          Promise.resolve(void entries.forEach((e) => translations.set(e.key, e.translated))),
        getBrief: (key: string) => Promise.resolve(briefs.get(key)),
        putBrief: (key: string, brief: DocBrief) => Promise.resolve(void briefs.set(key, brief)),
      },
    };
  }
  const plain = (id: string, source: string): SegmentPayload => ({
    id,
    kind: 'block',
    source,
    placeholders: {},
  });
  const page = [
    plain('a', 'The agent keeps notes.'),
    plain('b', 'Memory decays over time.'),
    plain('c', 'Tools extend reach.'),
  ];

  it('a second visit is served from the cache: no engine call, no brief', async () => {
    const { cache } = memoryCache();
    const first = createMockEngine();
    const brief = vi.spyOn(first, 'brief');
    const translate = vi.spyOn(first, 'translate');
    await run(first, page, { cache, cacheId: 'mock|m', doc: doc('The agent keeps notes.') });
    expect(brief).toHaveBeenCalledTimes(1);
    expect(translate).toHaveBeenCalled();

    const second = createMockEngine();
    const brief2 = vi.spyOn(second, 'brief');
    const translate2 = vi.spyOn(second, 'translate');
    const again = await run(second, page, {
      cache,
      cacheId: 'mock|m',
      doc: doc('The agent keeps notes.'),
    });
    expect(brief2).not.toHaveBeenCalled();
    expect(translate2).not.toHaveBeenCalled();
    expect(again.events.map((e) => e.type === 'result' && e.result.origin)).toEqual([
      'cache',
      'cache',
      'cache',
    ]);

    // Another target language: its own brief (its terms are written in that language).
    const third = createMockEngine();
    const brief3 = vi.spyOn(third, 'brief');
    await run(third, page, {
      cache,
      cacheId: 'mock|m',
      doc: doc('The agent keeps notes.'),
      targetLang: 'ja',
    });
    expect(brief3).toHaveBeenCalledTimes(1);
  });

  it('a changed term re-translates only the segments containing it; site terms win', async () => {
    const { cache } = memoryCache();
    const options = (glossary: {
      site: { source: string; target: string }[];
      global: { source: string; target: string }[];
    }) => ({
      cache,
      cacheId: 'mock|m',
      skipBrief: true,
      doc: doc(page.map((s) => s.source).join('\n')),
      userGlossary: glossary,
    });
    await run(
      createMockEngine(),
      page,
      options({ site: [], global: [{ source: 'agent', target: 'agent' }] }),
    );

    const { engine, seen } = scripted([(batch) => batch.segments.map((s) => ok(s))]);
    await run(
      engine,
      page,
      options({
        site: [{ source: 'agent', target: 'software agent' }],
        global: [{ source: 'agent', target: 'agent' }],
      }),
    );
    expect(seen.map((b) => b.segments.map((s) => s.id))).toEqual([['a']]);
    expect(seen[0]!.document!.glossary).toContainEqual({
      source: 'agent',
      target: 'software agent',
    });
  });

  it('the daily limit stops the job before the engine is called; cached segments still show', async () => {
    const { cache } = memoryCache();
    await run(createMockEngine(), [page[0]!], { cache, cacheId: 'mock|m', skipBrief: true });
    const translate = vi.fn();
    const limited = { ...createMockEngine(), translate } as unknown as TranslationEngine;
    const result = await run(limited, page, {
      cache,
      cacheId: 'mock|m',
      skipBrief: true,
      beforeEngineCall: () => Promise.reject(new EngineError('quota', 'daily limit')),
    });
    expect(translate).not.toHaveBeenCalled();
    expect(result.thrown).toMatchObject({ kind: 'quota' });
    expect(result.events.find((e) => e.type === 'result')).toMatchObject({
      result: { id: 'a', origin: 'cache' },
    });
  });
});
