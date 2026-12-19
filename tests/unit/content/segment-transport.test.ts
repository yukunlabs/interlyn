import { expect, it } from 'vitest';

import { createSegmentTransport } from '../../../src/content/segment-transport';
import { parseTranslation } from '../../../src/core/serializer';
import { isC2B, LIMITS, type B2C, type C2B } from '../../../src/shared/messages';
import type { Placeholders, SegmentPayload } from '../../../src/shared/types';

type Reply = Extract<B2C, { type: 'segment/result' | 'segment/error' }>;
const paragraph = (source: string, placeholders: Placeholders = {}): SegmentPayload => ({
  source,
  placeholders,
  kind: 'block',
  id: 'p'.repeat(LIMITS.idLength),
});
const first = 'A'.repeat(11_000) + '.';
const second = 'B'.repeat(10_000) + '!';

function setup(beforePost?: (message: C2B) => void) {
  const sent: C2B[] = [];
  const replies: Reply[] = [];
  const transport = createSegmentTransport(
    (m) => {
      beforePost?.(m);
      sent.push(m);
    },
    (m) => replies.push(m),
  );
  const start = (jobId = 'job') =>
    transport.send({
      type: 'job/start',
      jobId,
      mode: 'inline',
      style: 'faithful',
      doc: { url: 'https://example.com', title: '', outline: [], mainText: '', lang: 'en' },
    });
  const request = (...segments: SegmentPayload[]) =>
    transport.send({ type: 'segments/request', jobId: 'job', priority: 'viewport', segments });
  const sentParts = () => sent.flatMap((m) => (m.type === 'segments/request' ? m.segments : []));
  const answer = (id: string, translated: string, jobId = 'job') =>
    transport.receive({ type: 'segment/result', jobId, result: { id, translated, origin: 'llm' } });
  start();
  return { transport, sent, replies, start, request, sentParts, answer };
}

it('returns one paragraph in sentence order and forwards an ordinary neighbor unchanged', () => {
  const t = setup();
  const long = paragraph(`${first} ${second}`);
  const short = { ...paragraph('Unrelated.'), id: '~part/my-logical-id' };
  t.request(long, short);
  const parts = t.sentParts();
  expect(t.sent.every(isC2B)).toBe(true);
  expect(parts.map((p) => p.source)).toEqual([first, second, 'Unrelated.']);
  expect(parts[2]).toEqual(short);
  t.answer(parts[1]!.id, 'Second!');
  t.answer(parts[1]!.id, 'Duplicate!');
  expect(t.replies).toHaveLength(0);
  t.answer(short.id, 'Other.');
  t.answer(parts[0]!.id, 'First.');
  t.answer(parts[0]!.id, 'Late.');
  expect(t.replies).toEqual([
    {
      type: 'segment/result',
      jobId: 'job',
      result: { id: short.id, translated: 'Other.', origin: 'llm' },
    },
    {
      type: 'segment/result',
      jobId: 'job',
      result: { id: long.id, translated: 'First. Second!', origin: 'llm' },
    },
  ]);
});

it('posts each piece once when a synchronous reconnect resumes the request being sent', () => {
  const long = paragraph(`${first} ${second}`);
  const neighbor = { ...paragraph('Neighbor.'), id: 'neighbor' };
  let reconnect: (() => void) | undefined;
  const t = setup((message) => {
    if (message.type === 'segments/request' && reconnect) {
      const resume = reconnect;
      reconnect = undefined;
      resume();
    }
  });
  reconnect = () => {
    t.start();
    t.request(long, neighbor);
  };
  t.request(long, neighbor);
  expect(t.sentParts().map((part) => part.source)).toEqual([first, second, 'Neighbor.']);
});

it('keeps balanced formatting, whitespace, UTF-16 pairs and escaped entities at a hard cut', () => {
  const t = setup();
  const longRun =
    'A'.repeat(LIMITS.sourceLength - 2) +
    '&lt;g3&gt; &amp; ' +
    'B'.repeat(LIMITS.sourceLength - 1) +
    '🌳!';
  const long = paragraph(`Before <g1><g2>${longRun}</g2> after <x1/></g1>\u00a0done.`, {
    g1: { kind: 'pair', tagName: 'a' },
    g2: { kind: 'pair', tagName: 'strong' },
    x1: { kind: 'void', tagName: 'code' },
  });
  t.request(long);
  expect(t.sent.every(isC2B)).toBe(true);
  const parts = t.sentParts();
  expect(parts.length).toBeGreaterThan(1);
  for (const part of parts.toReversed()) {
    expect(part.source.isWellFormed()).toBe(true);
    expect(part.source).not.toMatch(/&(?!(amp|lt|gt);)/);
    expect(parseTranslation(part.source, part.placeholders).ok).toBe(true);
    t.answer(part.id, part.source);
  }
  expect(t.replies).toEqual([
    {
      type: 'segment/result',
      jobId: 'job',
      result: { id: long.id, translated: long.source, origin: 'llm' },
    },
  ]);
});

it('partitions dense inline formatting even when the text fits in one message', () => {
  const t = setup();
  const placeholders: Placeholders = {};
  let source = '';
  for (let i = 1; i <= LIMITS.placeholdersPerSegment + 1; i++) {
    source += `<g${i}>term</g${i}> `;
    placeholders[`g${i}`] = { kind: 'pair', tagName: 'em' };
  }
  const dense = paragraph(source.trimEnd(), placeholders);
  t.request(dense);
  expect(t.sent.every(isC2B)).toBe(true);
  for (const part of t.sentParts()) t.answer(part.id, part.source);
  expect(t.replies).toMatchObject([{ result: { id: dense.id, translated: dense.source } }]);
});

it('retains reader-only placeholder identifiers that exceed the wire format', () => {
  const t = setup();
  const long = paragraph('See <g10000>the final link</g10000> here.', {
    g10000: { kind: 'pair', tagName: 'a' },
  });
  t.request(long);
  expect(t.sent.every(isC2B)).toBe(true);
  for (const part of t.sentParts()) t.answer(part.id, part.source);
  expect(t.replies).toMatchObject([{ result: { id: long.id, translated: long.source } }]);
  expect(parseTranslation(long.source, long.placeholders).ok).toBe(true);
});

it('preserves literal markup-shaped text even when two responses meet inside a tag', () => {
  const t = setup();
  const long = paragraph(`${first} ${second}`);
  t.request(long);
  const parts = t.sentParts();
  t.answer(parts[0]!.id, 'Use <g1');
  t.answer(parts[1]!.id, '> here.');
  expect(t.replies).toMatchObject([{ result: { translated: 'Use &lt;g1 &gt; here.' } }]);
});

it('recovers only missing pieces, rejects foreign markup and ignores late replies after retry or stop', () => {
  const t = setup();
  const long = paragraph(`${first} ${second}`);
  t.request(long);
  const old = t.sentParts();
  expect(old).toHaveLength(2);
  t.answer(old[0]!.id, 'First.');
  t.start(); // same job after a Port reconnect
  t.sent.length = 0;
  t.request(long);
  const missing = t.sentParts();
  expect(missing.map((p) => p.source)).toEqual([second]);
  t.answer(old[1]!.id, 'Obsolete.');
  expect(t.replies).toHaveLength(0);
  t.answer(missing[0]!.id, '<img src=x>');
  expect(t.replies).toEqual([
    { type: 'segment/error', jobId: 'job', id: long.id, error: 'invalid_output' },
  ]);
  t.sent.length = 0;
  t.request(long); // user retries after the error
  const retry = t.sentParts();
  t.answer(missing[0]!.id, 'Still obsolete.');
  t.transport.receive({
    type: 'segment/error',
    jobId: 'job',
    id: retry[0]!.id,
    error: 'engine_error',
  });
  expect(t.replies[1]).toEqual({
    type: 'segment/error',
    jobId: 'job',
    id: long.id,
    error: 'engine_error',
  });
  t.sent.length = 0;
  t.request(long);
  const last = t.sentParts();
  t.transport.send({ type: 'job/stop', jobId: 'job' });
  t.start('next-job');
  for (const part of [...retry, ...last]) t.answer(part.id, 'Late.');
  expect(t.replies).toHaveLength(2);
});

it('keeps a long paragraph when one piece came back as plain text', () => {
  const t = setup();
  const source = `<g1>${first}</g1> ${second}`;
  t.request(paragraph(source, { g1: { kind: 'pair', tagName: 'a' } }));
  const parts = t.sentParts();
  t.transport.receive({
    type: 'segment/result',
    jobId: 'job',
    result: {
      id: parts[0]!.id,
      translated: 'One &lt;b&gt;',
      origin: 'llm',
      warnings: ['plain_text_fallback'],
    },
  });
  for (const part of parts.slice(1)) t.answer(part.id, part.source);
  expect(t.replies).toMatchObject([
    { type: 'segment/result', result: { warnings: ['plain_text_fallback'] } },
  ]);
  const reply = t.replies[0]!;
  expect(reply.type === 'segment/result' && reply.result.translated).toContain('One &lt;b&gt;');
});
