// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { createSegmentIdAllocator, cyrb53, sourceKey } from '../../../src/core/segment-id';
import { classifyKind, skipReason } from '../../../src/core/text-filters';

describe('segment ids', () => {
  it('hashes deterministically and distinguishes texts', () => {
    expect(cyrb53('hello')).toBe(cyrb53('hello'));
    expect(cyrb53('hello')).not.toBe(cyrb53('hello!'));
    expect(sourceKey('See <g1>the docs</g1>')).toMatch(/^[0-9a-f]{14}$/);
  });

  it('numbers repeated texts by occurrence', () => {
    const ids = createSegmentIdAllocator();
    const a0 = ids.next('Read more');
    const b0 = ids.next('Something else');
    const a1 = ids.next('Read more');
    expect(a0.endsWith('#0')).toBe(true);
    expect(b0.endsWith('#0')).toBe(true);
    expect(a1).toBe(a0.replace('#0', '#1'));
  });

  it('gives the same ids to two independently loaded copies of a page', () => {
    const texts = ['Intro', 'Body <g1>link</g1>', 'Intro', 'Outro'];
    const left = createSegmentIdAllocator();
    const right = createSegmentIdAllocator();
    expect(texts.map((s) => left.next(s))).toEqual(texts.map((s) => right.next(s)));
  });
});

describe('text filters', () => {
  it.each([
    ['', 'too_short'],
    ['a', 'too_short'],
    ['  1,234.56  ', 'no_letters'],
    ['→ © 2026 —', 'no_letters'],
    ['\u200B\u200B', 'no_letters'],
    ['\u200B1\u200D2', 'no_letters'],
    ['https://example.com/docs', 'url'],
    ['www.example.com', 'url'],
    ['someone@example.com', 'email'],
    [
      '\u667a\u80fd\u4f53\u7684\u8bb0\u5fc6\u7531\u591a\u4e2a\u90e8\u5206\u7ec4\u6210',
      'already_target_language',
    ],
    ['\u4f7f\u7528 React \u6784\u5efa\u754c\u9762', 'already_target_language'],
  ])('skips %j (%s)', (text, reason) => {
    expect(skipReason(text)).toBe(reason);
  });

  it.each([
    'Agent memory',
    'OK',
    'Read the docs at https://x.dev first',
    'React \u5165\u95e8 guide for engineers',
  ])('keeps %j', (text) => {
    expect(skipReason(text)).toBeNull();
  });

  it('classifies short vs block', () => {
    expect(classifyKind('Docs', false)).toBe('short');
    expect(classifyKind('The components of agent memory', false)).toBe('short');
    expect(classifyKind('x'.repeat(40), false)).toBe('block');
    expect(classifyKind('two\nlines', true)).toBe('block');
  });
});
