import { describe, expect, it, vi } from 'vitest';

import { createPageSession, type PageSessionDeps } from '../../../src/content/page-session';
import type { Logger } from '../../../src/shared/log';
import type { C2B } from '../../../src/shared/messages';
import { loadHtml } from '../helpers/dom';

/** Manually driven IntersectionObserver: nothing is "visible" until the test says so. */
class FakeIntersectionObserver {
  static last: FakeIntersectionObserver | undefined;
  readonly observed = new Set<Element>();
  constructor(private readonly callback: IntersectionObserverCallback) {
    FakeIntersectionObserver.last = this;
  }
  observe(el: Element) {
    this.observed.add(el);
  }
  unobserve(el: Element) {
    this.observed.delete(el);
  }
  disconnect() {
    this.observed.clear();
  }
  takeRecords() {
    return [];
  }
  reveal(elements: Element[] = [...this.observed]) {
    const entries = elements.map(
      (target) => ({ target, isIntersecting: true }) as IntersectionObserverEntry,
    );
    this.callback(entries, this as unknown as IntersectionObserver);
  }
}

const silent: Logger = { info: () => {}, warn: () => {} };

function setup(html: string, overrides: Partial<PageSessionDeps> = {}) {
  const doc = loadHtml(html);
  const sent: C2B[] = [];
  const session = createPageSession({
    document: doc,
    send: (m) => sent.push(structuredClone(m)),
    log: silent,
    newJobId: () => 'job-1',
    IntersectionObserverImpl: FakeIntersectionObserver as unknown as typeof IntersectionObserver,
    MutationObserverImpl: (
      doc.defaultView as unknown as { MutationObserver: typeof MutationObserver }
    ).MutationObserver,
    debounceMs: 5,
    batchDelayMs: 0,
    ...overrides,
  });
  const io = () => FakeIntersectionObserver.last!;
  const requests = () =>
    sent.filter(
      (m): m is Extract<C2B, { type: 'segments/request' }> => m.type === 'segments/request',
    );
  const answer = (translate = (s: string) => `[translated] ${s}`) => {
    for (const request of requests()) {
      for (const segment of request.segments) {
        session.handle({
          type: 'segment/result',
          jobId: request.jobId,
          result: { id: segment.id, translated: translate(segment.source), origin: 'mock' },
        });
      }
    }
  };
  const translations = () => [...doc.querySelectorAll('interlyn-tr')].map((n) => n.textContent);
  return { doc, sent, session, io, requests, answer, translations };
}

const PAGE =
  '<h1>Agent memory</h1><p>Memory lets an <a href="#a">agent</a> carry context across turns.</p>';

describe('inline session', () => {
  it('discards an in-flight result when source text changes before mutation delivery', async () => {
    const t = setup('<p id="comment-42">A draft of the original forum comment.</p>', {
      debounceMs: 250,
    });
    const paragraph = t.doc.querySelector('p')!;
    const writes: string[] = [];
    const observer = new t.doc.defaultView!.MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes)
          if ((node as Element).localName === 'interlyn-tr') writes.push(node.textContent ?? '');
    });
    observer.observe(paragraph, { childList: true });
    t.session.start('inline', 'faithful');
    const reference = t.session.boxes().find(({ box }) => box === paragraph)!.id;
    t.io().reveal();
    await vi.waitFor(() => expect(t.requests()).toHaveLength(1));
    (paragraph.firstChild as Text).data = 'The author revised this comment.';
    t.answer();
    await vi.waitFor(() => expect(t.io().observed.has(paragraph)).toBe(true));
    t.io().reveal();
    await vi.waitFor(() => expect(t.requests()).toHaveLength(2));
    t.answer();
    await vi.waitFor(() =>
      expect(t.translations()).toEqual(['[translated] The author revised this comment.']),
    );
    expect(writes).toEqual(['[translated] The author revised this comment.']);
    expect(t.session.locate(paragraph.firstChild!)?.segmentId).toBe(reference);
    t.session.stop();
    observer.disconnect();
  });
  it('after a reconnect, re-announces the job and re-requests unanswered segments', async () => {
    const t = setup(PAGE);
    t.session.start('inline', 'faithful');
    t.io().reveal();
    await vi.waitFor(() => expect(t.requests()).toHaveLength(1));
    // the worker died before answering; the Port reconnected
    t.session.resume();
    expect(t.sent.filter((m) => m.type === 'job/start')).toHaveLength(2);
    expect(t.requests()).toHaveLength(2);
    expect(t.requests()[1]!.segments).toHaveLength(2);
  });

  it('ignores the older response when the same paragraph remounts while its request is pending', async () => {
    const t = setup('<p id="comment">A comment awaiting its translation.</p>');
    t.session.start('inline', 'faithful');
    t.io().reveal();
    await vi.waitFor(() => expect(t.requests()).toHaveLength(1));
    const p = t.doc.querySelector('p')!;
    const copy = p.cloneNode(true) as Element;
    p.replaceWith(copy);
    await vi.waitFor(() => expect(t.io().observed.has(copy)).toBe(true));
    t.io().reveal();
    await vi.waitFor(() => expect(t.requests()).toHaveLength(2));
    const [oldRequest, currentRequest] = t.requests();
    for (const [request, translated] of [
      [currentRequest!, 'Current answer'],
      [oldRequest!, 'Obsolete answer'],
    ] as const) {
      t.session.handle({
        type: 'segment/result',
        jobId: request.jobId,
        result: {
          id: request.segments[0]!.id,
          translated,
          origin: 'mock',
        },
      });
    }
    await vi.waitFor(() => expect(t.translations()).toEqual(['Current answer']));
    t.session.stop();
  });
});

describe('split view sessions', () => {
  it('uses unique content when copies generated different IDs and rejects an ambiguous fallback', () => {
    const text = 'The author added a new forum comment.';
    const left = setup(`<p id="client-left">${text}</p>`);
    const right = setup(`<p id="client-right">${text}</p>`);
    const repeated = setup(`<p id="first">${text}</p><p id="second">${text}</p>`);
    for (const t of [left, right, repeated]) t.session.start('source', 'faithful');
    const point = left.session.locate(left.doc.querySelector('p')!.firstChild!)!;
    expect(right.session.textNodes(point.segmentId, 'source')).toEqual([]);
    expect(right.session.textNodes(point.fallbackId!, 'source')).toEqual([
      right.doc.querySelector('p')!.firstChild,
    ]);
    expect(repeated.session.textNodes(point.fallbackId!, 'source')).toEqual([]);
    expect(
      repeated.session.locate(repeated.doc.querySelector('p')!.firstChild!)?.fallbackId,
    ).toBeUndefined();
    for (const t of [left, right, repeated]) t.session.stop();
  });

  it('keeps identical unanchored paragraphs locally addressable without pairing the wrong one', () => {
    const html = '<p>A repeated forum comment.</p><p>A repeated forum comment.</p>';
    const left = setup(html);
    const right = setup(html);
    left.session.start('source', 'faithful');
    right.session.start('source', 'faithful');
    for (const p of left.doc.querySelectorAll('p')) {
      const { segmentId } = left.session.locate(p.firstChild!)!;
      expect(left.session.textNodes(segmentId, 'source')).toEqual([p.firstChild]);
      expect(right.session.textNodes(segmentId, 'source')).toEqual([]);
    }
    left.session.stop();
    right.session.stop();
  });
  it('replace mode (right tab) writes into the page and survives a framework reset', async () => {
    const t = setup(PAGE);
    const p = t.doc.querySelector('p')!;
    t.session.start('replace', 'fluent', { source: 'en', target: 'en' });
    expect(t.sent[0]).toMatchObject({ type: 'job/start', mode: 'split', style: 'fluent' });
    t.io().reveal();
    await vi.waitFor(() => expect(t.requests()).toHaveLength(1));
    t.answer((s) =>
      s.includes('<g1>') ? 'Memory helps an <g1>agent</g1> retain context.' : 'Memoria del agente',
    );
    await vi.waitFor(() => expect(p.textContent).toBe('Memory helps an agent retain context.'));
    expect(t.translations()).toEqual([]); // nothing inserted
    expect(t.session.locate(p.firstChild!)).toMatchObject({ side: 'translation' });

    // A framework re-render puts the English back: the translation is written again, no request.
    (p.firstChild as Text).data = 'Memory lets an ';
    await vi.waitFor(() => expect(p.textContent).toBe('Memory helps an agent retain context.'));
    expect(t.requests()).toHaveLength(1);

    t.session.stop();
    expect(p.textContent).toBe('Memory lets an agent carry context across turns.');
  });
});
