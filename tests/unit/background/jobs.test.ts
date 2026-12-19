import { describe, expect, it, vi } from 'vitest';

import { createMockEngine } from '../../../src/background/engines/mock';
import type { TranslationEngine } from '../../../src/background/engines/types';
import { createJobManager } from '../../../src/background/job-manager';
import type { Logger } from '../../../src/shared/log';
import type { B2C } from '../../../src/shared/messages';
import type { SegmentPayload } from '../../../src/shared/types';

const silent: Logger = { info: () => {}, warn: () => {} };
const seg = (id: string, source = `Source ${id}`): SegmentPayload => ({
  id,
  kind: 'block',
  source,
  placeholders: {},
});
const start = {
  type: 'job/start' as const,
  jobId: 'j1',
  mode: 'inline' as const,
  style: 'faithful' as const,
  doc: { url: 'https://x.dev/', title: 'X', outline: [], mainText: '', lang: 'en' },
};
const request = (segments: SegmentPayload[], priority: 'viewport' | 'background' = 'viewport') => ({
  type: 'segments/request' as const,
  jobId: 'j1',
  segments,
  priority,
});

describe('job manager', () => {
  const run = async (engine: TranslationEngine, segments: SegmentPayload[]) => {
    const jobs = createJobManager({ engine: () => engine, log: silent, backoffMs: [0, 0] });
    const sent: B2C[] = [];
    jobs.start(1, start);
    await jobs.request(1, request(segments), (m) => sent.push(m));
    return sent;
  };

  it('reports a segment the engine keeps leaving out; retries transient failures', async () => {
    const missing = await run(createMockEngine({ omit: (s) => s.id === 'b' }), [
      seg('a'),
      seg('b'),
    ]);
    expect(missing.at(-1)).toEqual({
      type: 'segment/error',
      jobId: 'j1',
      id: 'b',
      error: 'missing_segment',
    });
    // A transient failure after 1 segment: the backoff retry of the remaining one succeeds.
    const recovered = await run(createMockEngine({ error: new Error('boom'), failAfter: 1 }), [
      seg('a'),
      seg('b'),
    ]);
    expect(recovered.map((m) => m.type)).toEqual(['segment/result', 'segment/result']);
  });

  it('ignores ids the engine invents or repeats (engine output is untrusted)', async () => {
    const rogue: TranslationEngine = {
      ...createMockEngine(),
      async *translate() {
        await Promise.resolve(); // a real engine awaits the network here
        yield { id: 'a', translated: 'ok', origin: 'llm' as const };
        yield { id: 'a', translated: 'again', origin: 'llm' as const };
        yield { id: 'zzz', translated: 'invented', origin: 'llm' as const };
      },
    };
    const sent = await run(rogue, [seg('a')]);
    expect(sent).toEqual([
      { type: 'segment/result', jobId: 'j1', result: { id: 'a', translated: 'ok', origin: 'llm' } },
    ]);
  });

  it('runs at most N batches at once, viewport requests first', async () => {
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const engine: TranslationEngine = {
      ...createMockEngine(),
      async *translate(batch) {
        order.push(batch.segments[0]!.id);
        await gate;
        for (const s of batch.segments)
          yield { id: s.id, translated: s.source, origin: 'mock' as const };
      },
    };
    const jobs = createJobManager({ engine: () => engine, log: silent, maxConcurrentBatches: 1 });
    jobs.start(1, start);
    const noop = () => {};
    const p1 = jobs.request(1, request([seg('first')]), noop);
    await vi.waitFor(() => expect(order).toEqual(['first']));
    const p2 = jobs.request(1, request([seg('bg')], 'background'), noop);
    const p3 = jobs.request(1, request([seg('vp')], 'viewport'), noop);
    await new Promise((r) => setTimeout(r, 10)); // both now queued behind "first"
    release();
    await Promise.all([p1, p2, p3]);
    expect(order).toEqual(['first', 'vp', 'bg']);
  });

  it('a selection on a translating page stops when the reader closes the bubble', async () => {
    const jobs = createJobManager({ engine: () => createMockEngine({ hang: true }), log: silent });
    jobs.start(1, start); // the page's own job (its pipeline is reused for the selection)
    const closed = new AbortController();
    const answer = jobs.translateSelection(
      1,
      { text: 'Agents forget.', context: '', url: 'https://x.dev/', title: 'X' },
      { signal: closed.signal },
    );
    setTimeout(() => closed.abort(), 10);
    expect(await answer).toMatchObject({ ok: false, error: { kind: 'aborted' } });
  });

  it('says so when a selection runs out of time', async () => {
    const jobs = createJobManager({ engine: () => createMockEngine({ hang: true }), log: silent });
    jobs.start(1, start);
    const answer = jobs.translateSelection(
      1,
      { text: 'Agents forget.', context: '', url: 'https://x.dev/', title: 'X' },
      { signal: AbortSignal.timeout(10) },
    );
    expect(await answer).toMatchObject({ ok: false, error: { kind: 'network' } });
  });

  it('a resumed job (same id) is kept; a new job replaces the old one', () => {
    const jobs = createJobManager({ engine: () => createMockEngine(), log: silent });
    jobs.start(1, start);
    jobs.start(1, start);
    expect(jobs.has(1)).toBe(true);
    jobs.start(1, { ...start, jobId: 'j2' });
    expect(jobs.has(1)).toBe(true);
  });
});
