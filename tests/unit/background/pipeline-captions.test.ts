import { describe, expect, it } from 'vitest';

import { createMockEngine } from '../../../src/background/engines/mock';
import { EngineError } from '../../../src/background/engines/errors';
import type {
  BatchInput,
  BriefInput,
  TranslationEngine,
} from '../../../src/background/engines/types';
import { createPipeline } from '../../../src/background/pipeline';
import { briefKey, translationKey } from '../../../src/core/cache-key';
import type { DocBrief } from '../../../src/core/prompt/brief';
import type { Medium, SegmentPayload } from '../../../src/shared/types';

const line = (id: string): SegmentPayload => ({
  id,
  kind: 'block',
  source: `Sentence ${id} of the video.`,
  placeholders: {},
});

function setUp(medium: Medium, briefs = new Map<string, DocBrief>(), broken = false) {
  const base = createMockEngine();
  let finishBrief = () => {};
  const gate = new Promise<void>((resolve) => (finishBrief = resolve));
  const batches: BatchInput[] = [];
  const asked: BriefInput[] = [];
  const engine: TranslationEngine = {
    ...base,
    async brief(input, signal) {
      asked.push(input);
      if (broken)
        throw new EngineError('invalid_output', 'not JSON', {
          usage: { input: 9, output: 9, cached: 0 },
        });
      await gate;
      return base.brief(input, signal);
    },
    translate(batch, signal) {
      batches.push(batch);
      return base.translate(batch, signal);
    },
  };
  const stored: string[] = [];
  const pipeline = createPipeline({
    engine,
    medium,
    doc: {
      url: 'https://www.youtube.com/watch?v=abc',
      title: 'A video',
      outline: [],
      mainText: 'What is said in it. '.repeat(200),
      lang: 'en',
    },
    style: 'fluent',
    firstMention: false,
    log: { info: () => {}, warn: () => {} },
    signal: new AbortController().signal,
    firstScreenTimeoutMs: 0,
    cache: {
      getBrief: (key) => Promise.resolve(briefs.get(key)),
      putBrief: (key, brief) => Promise.resolve(void briefs.set(key, brief)),
      get: () => Promise.resolve(new Map()),
      put: (entries: Array<{ translated: string }>) =>
        Promise.resolve(void stored.push(...entries.map((entry) => entry.translated))),
    },
  });
  return { pipeline, batches, asked, stored, finishBrief };
}

describe('pipeline: captions of a video', () => {
  it('translates what is spoken now at once, but does not keep it', async () => {
    const { pipeline, batches, asked, stored } = setUp('captions');
    const results: string[] = [];
    await pipeline.translate([line('c0')], 'viewport', (event) => {
      if (event.type === 'result') results.push(event.result.id);
    });
    expect(results).toEqual(['c0']);
    expect(batches[0]!.medium).toBe('captions');
    expect(asked[0]!.medium).toBe('captions');
    expect(stored).toEqual([]);
  });

  it('lets what comes later wait until the video was read through, and keeps it', async () => {
    const { pipeline, batches, stored, finishBrief } = setUp('captions');
    const ahead = pipeline.translate([line('c9')], 'background', () => {});
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(batches).toHaveLength(0);
    finishBrief();
    await ahead;
    expect(batches).toHaveLength(1);
    expect(batches[0]!.document?.brief).toBeDefined();
    expect(stored).toHaveLength(1);
  });

  it('pays once for a video the model cannot sum up, and translates it all the same', async () => {
    const briefs = new Map<string, DocBrief>();
    const first = setUp('captions', briefs, true);
    await first.pipeline.translate([line('c9')], 'background', () => {});
    expect(first.asked).toHaveLength(1);
    expect(first.batches[0]!.document?.brief).toBeUndefined();
    // Chrome stopped the worker: a new job for the same video.
    const second = setUp('captions', briefs, true);
    await second.pipeline.translate([line('c10')], 'background', () => {});
    expect(second.asked).toHaveLength(0);
    expect(second.batches[0]!.document?.brief).toBeUndefined();
  });

  it('does not make a page wait like that', async () => {
    const { pipeline, batches, stored } = setUp('page');
    await pipeline.translate([line('p0')], 'background', () => {});
    expect(batches).toHaveLength(1);
    expect(stored).toHaveLength(1);
  });

  it('never takes a page translation for a caption, or the other way round', () => {
    const translation = {
      source: 'Hello',
      targetLang: 'zh-CN',
      style: 'fluent' as const,
      engine: 'e',
      firstMention: false,
      terms: [],
    };
    expect(translationKey({ ...translation, medium: 'captions' })).not.toBe(
      translationKey(translation),
    );
    expect(translationKey({ ...translation, medium: 'page' })).toBe(translationKey(translation));
    const brief = {
      title: 'T',
      url: 'https://x.dev/',
      outline: [],
      mainText: 'M',
      lang: 'en',
      engine: 'e',
      targetLang: 'zh-CN',
    };
    const key = (medium?: Medium) => briefKey({ ...brief, ...(medium ? { medium } : {}) });
    expect(key('captions')).not.toBe(key());
    expect(key('page')).toBe(key());
  });
});
