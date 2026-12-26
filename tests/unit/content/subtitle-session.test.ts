import { describe, expect, it } from 'vitest';

import { createSubtitleSession } from '../../../src/content/video/subtitle-session';
import { isVideoUp } from '../../../src/shared/messages/guards';
import type { VideoUp } from '../../../src/shared/messages/types';

/** One sentence every five seconds. */
const setUp = (count: number, text = (i: number) => `Sentence number ${i}.`) => {
  const sentences = Array.from({ length: count }, (_, i) => ({
    text: text(i),
    start: i * 5_000,
    end: i * 5_000 + 4_000,
    words: [],
  }));
  const sent: VideoUp[] = [];
  let jobs = 0;
  const session = createSubtitleSession(
    {
      url: 'https://www.youtube.com/watch?v=abc',
      title: 'A video',
      description: 'About it\n\nChapters',
      lang: 'en',
      sentences,
    },
    (message) => sent.push(message),
    () => `job${++jobs}`,
  );
  const requests = () =>
    sent.flatMap((m) =>
      m.type === 'segments/request'
        ? [{ priority: m.priority, ids: m.segments.map((s) => Number(s.id.slice(1))) }]
        : [],
    );
  const answer = (id: number, jobId = `job${jobs}`) =>
    session.receive({
      type: 'segment/result',
      jobId,
      result: { id: `c${id}`, translated: `T${id} &amp; more`, origin: 'llm' },
    });
  return { session, sent, requests, answer };
};
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

describe('subtitle session', () => {
  it('asks for what is spoken next at once, then three minutes ahead, and no more', () => {
    const { session, sent, requests } = setUp(200);
    session.follow(0);
    expect(sent[0]).toMatchObject({
      type: 'job/start',
      doc: { outline: ['About it', 'Chapters'] },
    });
    expect(requests()).toEqual([
      { priority: 'viewport', ids: range(0, 6) },
      { priority: 'background', ids: range(6, 36) },
    ]);
    expect(sent.every(isVideoUp)).toBe(true);
    // Paused, or playing with enough prepared: nothing more is sent.
    session.follow(0);
    session.follow(3_000);
    expect(requests()).toHaveLength(2);
  });

  it('refills in large requests while the video plays', () => {
    const { session, requests, answer } = setUp(200);
    session.follow(0);
    range(0, 36).forEach((i) => answer(i));
    for (let t = 0; t <= 120_000; t += 1_000) session.follow(t);
    const more = requests().slice(2);
    expect(more.length).toBeLessThanOrEqual(2);
    expect(more[0]!.ids[0]).toBe(36);
    expect(more.every((r) => r.priority === 'background' && r.ids.length >= 10)).toBe(true);
  });

  it('starts from the new position after a jump, and keeps what is translated', () => {
    const { session, requests, answer } = setUp(200);
    session.follow(0);
    answer(0);
    session.follow(500_000);
    expect(requests().at(-2)).toEqual({ priority: 'viewport', ids: range(100, 106) });
    session.follow(0);
    expect(session.translation(0)).toBe('T0 & more');
    expect(session.translation(1)).toBeUndefined();
  });

  it('asks again, for half a minute at once, when a sentence is about to be spoken untranslated', () => {
    const { session, requests } = setUp(200);
    session.follow(0);
    session.follow(20_000);
    expect(requests().at(-1)).toEqual({ priority: 'viewport', ids: range(6, 10) });
    // Both answers arrive: the second does not change what is on screen.
    const result = (translated: string) =>
      session.receive({
        type: 'segment/result',
        jobId: 'job1',
        result: { id: 'c6', translated, origin: 'llm' },
      });
    result('First');
    result('Second');
    expect(session.translation(6)).toBe('First');
  });

  it('tries a failed sentence once more, then leaves it in the original', () => {
    const { session, requests } = setUp(3);
    const fail = () =>
      session.receive({ type: 'segment/error', jobId: 'job1', id: 'c1', error: 'invalid_output' });
    session.follow(0);
    fail();
    session.follow(0);
    expect(requests().at(-1)!.ids).toEqual([1]);
    fail();
    session.follow(0);
    expect(requests()).toHaveLength(2);
  });

  it('starts over with the background after it went away, only for what is missing', () => {
    const { session, sent, requests, answer } = setUp(3);
    session.follow(0);
    answer(0);
    session.disconnected();
    session.follow(0);
    expect(sent.filter((m) => m.type === 'job/start')).toHaveLength(2);
    expect(requests().at(-1)!.ids).toEqual([1, 2]);
    answer(1, 'job1'); // too late: it belongs to the old job
    expect(session.translation(1)).toBeUndefined();
  });

  it('sends nothing after a fatal error or the end', () => {
    const { session, sent } = setUp(50);
    session.follow(0);
    const before = sent.length;
    session.receive({ type: 'video/stopped', message: 'Daily limit reached' });
    session.follow(200_000);
    expect(sent).toHaveLength(before);
  });

  it('reads a long video in chapters, each within the size a job may have', () => {
    const { session, sent, requests, answer } = setUp(400, (i) => `${i} ${'word '.repeat(60)}.`);
    session.follow(0);
    const late = 395 * 5_000;
    session.follow(late);
    const starts = sent.flatMap((m) => (m.type === 'job/start' ? [m] : []));
    expect(starts).toHaveLength(2);
    expect(starts[1]!.doc.mainText).toContain('395 word');
    expect(starts[1]!.doc.mainText).not.toContain('\n5 word');
    expect(sent.every(isVideoUp)).toBe(true);
    expect(requests().at(-1)!.ids).toEqual(range(395, 400));
    answer(395);
    expect(session.translation(395)).toBeDefined();
  });

  it('asks for the word links of what is translated and near, a few sentences at a time', () => {
    const { session, sent, answer } = setUp(200);
    const asked = () =>
      sent.flatMap((m) => (m.type === 'links/request' ? [m.lines.map((l) => l.id)] : []));
    session.follow(0);
    answer(0);
    session.follow(0);
    expect(asked()).toEqual([]); // its neighbours are on the way
    range(1, 36).forEach((i) => answer(i));
    session.follow(0);
    session.follow(1_000);
    expect(asked()).toEqual([range(0, 15).map((i) => `c${i}`)]);
    expect(sent.every(isVideoUp)).toBe(true);

    session.receive({ type: 'links/result', jobId: 'job1', id: 'c2', pairs: [['number', 'T2']] });
    expect(session.links(2)).toEqual([{ source: [9, 15], target: [0, 2] }]);
    expect(session.links(3)).toBeUndefined();
    // The background restarted: only what is missing is asked again.
    session.disconnected();
    session.follow(150_000);
    session.follow(0);
    expect(asked().at(-1)).not.toContain('c2');
  });
});
