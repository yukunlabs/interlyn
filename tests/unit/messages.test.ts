import { describe, expect, it } from 'vitest';

import {
  isB2C,
  isC2B,
  isContentRequest,
  isExtensionPageSender,
  isUiRequest,
  LIMITS,
  isSelectionAsk,
  isSelectionReply,
} from '../../src/shared/messages';

const worker = { instanceId: 'w-1', startedAt: 1 };

describe('message guards', () => {
  const segment = {
    id: 'abc#0',
    kind: 'block',
    source: 'Hello <g1>x</g1>',
    placeholders: { g1: { kind: 'pair', tagName: 'a' } },
  };
  const request = (overrides: object = {}) => ({
    type: 'segments/request',
    jobId: 'j',
    priority: 'viewport',
    segments: [segment],
    ...overrides,
  });

  it('accepts well-formed messages', () => {
    expect(isC2B({ type: 'ping', nonce: 'n1' })).toBe(true);
    expect(isB2C({ type: 'pong', nonce: 'n1', worker })).toBe(true);
    expect(isUiRequest({ type: 'worker/status' })).toBe(true);
    expect(isUiRequest({ type: 'tab/toggle', tabId: 7 })).toBe(true);
    expect(isUiRequest({ type: 'tab/state', tabId: 7 })).toBe(true);

    expect(
      isC2B({
        type: 'job/start',
        jobId: 'j',
        mode: 'inline',
        style: 'faithful',
        doc: {
          url: 'https://x',
          title: '',
          outline: ['# Title'],
          mainText: 'Body text',
          lang: 'en',
        },
      }),
    ).toBe(true);
    expect(isC2B(request())).toBe(true);
    expect(isC2B({ type: 'job/stop', jobId: 'j' })).toBe(true);
    expect(
      isB2C({
        type: 'page/start',
        mode: 'replace',
        style: 'fluent',
        theme: { learning: 'off', color: 'inherit', scale: 1 },
        targetLang: 'zh-CN',
      }),
    ).toBe(true);
    expect(
      isB2C({ type: 'page/theme', theme: { learning: 'blur', color: 'gray', scale: 0.9 } }),
    ).toBe(true);
    expect(isB2C({ type: 'split/scroll', anchor: { ids: ['a#0'], offset: 0.5, ratio: 0.1 } })).toBe(
      true,
    );
    expect(
      isC2B({ type: 'split/hover', point: { segmentId: 'a#0', sentence: 1, lengths: [40, 30] } }),
    ).toBe(true);
    expect(isC2B({ type: 'split/hover', point: null })).toBe(true);
    expect(isC2B({ type: 'page/empty', empty: true })).toBe(true);
    expect(
      isB2C({ type: 'split/scroll', anchor: { ids: [], offset: 0, ratio: 1, inner: true } }),
    ).toBe(true);
    expect(
      isC2B({
        type: 'split/hover',
        point: { segmentId: 'p1', fallbackId: 'text-a', sentence: null, lengths: [] },
      }),
    ).toBe(true);
    expect(
      isB2C({
        type: 'split/scroll',
        anchor: { ids: ['p1'], fallbackIds: ['text-a'], offset: 0, ratio: 0.5 },
      }),
    ).toBe(true);
    expect(
      isB2C({
        type: 'segment/result',
        jobId: 'j',
        result: { id: 'a', translated: '', origin: 'mock' },
      }),
    ).toBe(true);
    expect(isB2C({ type: 'segment/error', jobId: 'j', id: 'a', error: 'missing_segment' })).toBe(
      true,
    );
  });

  it.each([
    ['null', null],
    ['string', 'ping'],
    ['array', [{ type: 'ping', nonce: 'n' }]],
    ['incomplete job/start', { type: 'job/start' }],
    ['missing nonce', { type: 'ping' }],
    ['empty nonce', { type: 'ping', nonce: '' }],
    ['oversized nonce', { type: 'ping', nonce: 'x'.repeat(65) }],
    ['non-string nonce', { type: 'ping', nonce: 1 }],
  ])('rejects bad C2B: %s', (_label, value) => {
    expect(isC2B(value)).toBe(false);
  });

  it('rejects pong without valid worker info', () => {
    expect(isB2C({ type: 'pong', nonce: 'n' })).toBe(false);
    expect(isB2C({ type: 'pong', nonce: 'n', worker: { instanceId: 1, startedAt: 1 } })).toBe(
      false,
    );
  });

  it.each([
    ['negative tabId', { type: 'tab/toggle', tabId: -1 }],
    ['fractional tabId', { type: 'tab/toggle', tabId: 1.5 }],
    ['string tabId', { type: 'tab/state', tabId: '1' }],
    ['removed legacy request', { type: 'tab/connect', tabId: 1 }],
    ['unknown type', { type: 'settings/get' }],
  ])('rejects bad UI request: %s', (_label, value) => {
    expect(isUiRequest(value)).toBe(false);
  });

  it('accepts a settings edit only on the UI channel and validates every supplied leaf', () => {
    const edit = (patch: unknown) => ({ type: 'settings/update', change: { kind: 'edit', patch } });
    const valid = edit({ openai: { model: 'local-model' }, dailyTokenLimit: 2500 });
    expect(isUiRequest(valid)).toBe(true);
    expect(isContentRequest(valid)).toBe(false);
    for (const patch of [
      null,
      [],
      new Date(),
      { learningMode: 'yes' },
      { openai: { model: 'x'.repeat(201) } },
      { openai: { extra: 'x' } },
      { sites: { always: [2] } },
      { targetLang: 'unsupported' },
      JSON.parse('{"__proto__":{"apiKey":"x"}}') as unknown,
    ]) {
      expect(isUiRequest(edit(patch))).toBe(false);
    }
    expect(
      isUiRequest({
        type: 'settings/update',
        change: { kind: 'restore', patch: { openai: { apiKey: 'from-file' } } },
      }),
    ).toBe(false);
  });

  it.each([
    ['no segments', request({ segments: [] })],
    [
      'too many segments',
      request({ segments: Array.from({ length: LIMITS.segmentsPerRequest + 1 }, () => segment) }),
    ],
    [
      'oversized source',
      request({ segments: [{ ...segment, source: 'x'.repeat(LIMITS.sourceLength + 1) }] }),
    ],
    ['bad kind', request({ segments: [{ ...segment, kind: 'huge' }] })],
    [
      'placeholder id/kind mismatch',
      request({ segments: [{ ...segment, placeholders: { g1: { kind: 'void', tagName: 'a' } } }] }),
    ],
    [
      'bogus placeholder id',
      request({
        segments: [{ ...segment, placeholders: { evil: { kind: 'pair', tagName: 'a' } } }],
      }),
    ],
    ['bad priority', request({ priority: 'urgent' })],
    [
      'unknown mode',
      {
        type: 'job/start',
        jobId: 'j',
        mode: 'split',
        style: 'faithful',
        doc: { url: 'u', title: '' },
      },
    ],
  ])('rejects %s', (_label, value) => {
    expect(isC2B(value)).toBe(false);
  });

  it('accepts only a real or an unknown document language', () => {
    const start = (lang: string) => ({
      type: 'job/start',
      jobId: 'j',
      mode: 'inline',
      style: 'faithful',
      doc: { url: 'https://x', title: '', outline: [], mainText: '', lang },
    });
    for (const lang of ['', 'en', 'zh-Hant-TW']) expect(isC2B(start(lang))).toBe(true);
    for (const lang of ['ignore the rules', 'x'.repeat(40)]) expect(isC2B(start(lang))).toBe(false);
  });

  it('limits the document payload', () => {
    const job = (doc: object) => ({
      type: 'job/start',
      jobId: 'j',
      mode: 'inline',
      style: 'faithful',
      doc,
    });
    const base = { url: 'https://x', title: 't', outline: [], mainText: '', lang: 'en' };
    expect(isC2B(job(base))).toBe(true);
    expect(isC2B(job({ ...base, mainText: 'x'.repeat(LIMITS.mainTextLength + 1) }))).toBe(false);
    expect(
      isC2B(job({ ...base, outline: Array.from({ length: LIMITS.outlineItems + 1 }, () => 'h') })),
    ).toBe(false);
    expect(isC2B(job({ url: 'https://x', title: 't' }))).toBe(false);
  });

  it('rejects malformed background messages', () => {
    expect(isB2C({ type: 'segment/error', jobId: 'j', id: 'a', error: 'whatever' })).toBe(false);
    expect(
      isB2C({
        type: 'segment/result',
        jobId: 'j',
        result: { id: 'a', translated: 1, origin: 'mock' },
      }),
    ).toBe(false);
    expect(
      isB2C({
        type: 'page/start',
        mode: 'inline',
        style: 'loud',
        theme: { learning: 'off', color: 'inherit', scale: 1 },
        targetLang: 'zh-CN',
      }),
    ).toBe(false);
    expect(isB2C({ type: 'page/start', mode: 'inline', style: 'fluent' })).toBe(false);
    expect(isB2C({ type: 'page/theme', theme: { learning: 'off', color: 'red', scale: 1 } })).toBe(
      false,
    );
    expect(isB2C({ type: 'page/start', mode: 'split', style: 'fluent' })).toBe(false);
    expect(
      isC2B({
        type: 'split/hover',
        point: { segmentId: 'p1', fallbackId: 42, sentence: null, lengths: [] },
      }),
    ).toBe(false);
    expect(
      isB2C({
        type: 'split/scroll',
        anchor: { ids: ['p1'], fallbackIds: ['text-a', 'text-b'], offset: 0, ratio: 0.5 },
      }),
    ).toBe(false);
    expect(isB2C({ type: 'split/scroll', anchor: { ids: [], offset: 2, ratio: 0 } })).toBe(false);
    expect(
      isB2C({ type: 'split/scroll', anchor: { ids: [], offset: 0, ratio: 0, inner: 'yes' } }),
    ).toBe(false);
    expect(isC2B({ type: 'page/empty' })).toBe(false);
    expect(
      isC2B({ type: 'split/hover', point: { segmentId: 'a#0', sentence: 2, lengths: [40, 30] } }),
    ).toBe(false);
  });
});

describe('isExtensionPageSender', () => {
  const id = 'abcdefghijklmnopabcdefghijklmnop';

  it('accepts our own extension pages', () => {
    expect(isExtensionPageSender({ id, url: `chrome-extension://${id}/popup.html` }, id)).toBe(
      true,
    );
  });

  it('rejects content scripts, other extensions and malformed senders', () => {
    expect(
      isExtensionPageSender({ id, url: 'https://example.com/', tab: { id: 1 } as never }, id),
    ).toBe(false);
    expect(
      isExtensionPageSender({ id: 'other', url: `chrome-extension://other/popup.html` }, id),
    ).toBe(false);
    expect(isExtensionPageSender({ id, url: `chrome-extension://other/popup.html` }, id)).toBe(
      false,
    );
    expect(isExtensionPageSender({ id }, id)).toBe(false);
    expect(isExtensionPageSender({ id, url: 'not a url' }, id)).toBe(false);
  });
});

describe('content requests', () => {
  it('accepts term, vocabulary and config requests; rejects the rest', () => {
    expect(
      isContentRequest({ type: 'glossary/add', source: 'agent', target: 'agent', scope: 'site' }),
    ).toBe(true);
    expect(
      isContentRequest({ type: 'vocab/add', entry: { headword: 'agent' }, sentence: 'An agent.' }),
    ).toBe(true);
    expect(isContentRequest({ type: 'selection/config' })).toBe(true);
    expect(
      isContentRequest({ type: 'glossary/add', source: 'a', target: 'b', scope: 'everywhere' }),
    ).toBe(false);
    expect(isContentRequest({ type: 'tab/toggle', tabId: 1 })).toBe(false);
  });

  it('validates streamed selections both ways', () => {
    expect(isSelectionAsk({ type: 'lookup', text: 'salience', context: 'x' })).toBe(true);
    expect(isSelectionAsk({ type: 'translate', text: 'Hi there', context: '' })).toBe(true);
    expect(isSelectionAsk({ type: 'lookup', text: '', context: '' })).toBe(false);
    expect(isSelectionAsk({ type: 'translate', text: 'x'.repeat(2001), context: '' })).toBe(false);

    const draft = { headword: 'agent', phonetic: {}, senses: [], examples: [] };
    expect(isSelectionReply({ type: 'draft', draft })).toBe(true);
    expect(isSelectionReply({ type: 'entry', entry: draft, saved: false })).toBe(false); // no inContext
    expect(
      isSelectionReply({ type: 'entry', entry: { ...draft, inContext: 'agent' }, saved: true }),
    ).toBe(true);
    expect(isSelectionReply({ type: 'partial', text: 'agen' })).toBe(true);
    expect(isSelectionReply({ type: 'draft', draft: { ...draft, senses: 'n.' } })).toBe(false);
    // 2,000 Chinese characters can take well over 8,000 in another language.
    expect(isSelectionReply({ type: 'translated', text: 'x'.repeat(12_000) })).toBe(true);
  });
});
