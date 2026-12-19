import { describe, expect, it } from 'vitest';

import { createJsonlParser } from '../../../src/core/jsonl-stream';
import { isKeyMeaning } from '../../../src/core/key-meaning';
import { createLookupStream } from '../../../src/core/prompt/lookup';

const LINES = [
  '{"headword": "provide", "uk": "prəˈvaɪd", "us": "prəˈvaɪd"}',
  '{"inContext": "\u8fd9\u91cc\u610f\u4e3a\\"\u63d0\u4f9b\\"\u3002"}',
  '{"pos": "v.", "meanings": ["\u63d0\u4f9b", "\u89c4\u5b9a"]}',
  '{"example": "It provides links.", "translation": "\u5b83\u63d0\u4f9b\u94fe\u63a5\u3002"}',
];

describe('streamed dictionary entry', () => {
  it('grows a draft line by line, even across chunk boundaries', () => {
    const stream = createLookupStream();
    const text = LINES.join('\n');
    const cut = text.indexOf('inContext') + 5;
    expect(stream.push(text.slice(0, cut))).toBe(true); // the headword line completed
    expect(stream.draft).toMatchObject({ headword: 'provide', phonetic: { uk: 'prəˈvaɪd' } });
    expect(stream.draft.inContext).toBeUndefined();
    stream.push(text.slice(cut));
    expect(stream.draft.inContext).toBe('\u8fd9\u91cc\u610f\u4e3a"\u63d0\u4f9b"\u3002');
    expect(stream.end()).toEqual({
      headword: 'provide',
      phonetic: { uk: 'prəˈvaɪd', us: 'prəˈvaɪd' },
      inContext: '\u8fd9\u91cc\u610f\u4e3a"\u63d0\u4f9b"\u3002',
      senses: [{ pos: 'v.', meanings: ['\u63d0\u4f9b', '\u89c4\u5b9a'] }],
      examples: [{ en: 'It provides links.', zh: '\u5b83\u63d0\u4f9b\u94fe\u63a5\u3002' }],
    });
  });

  it('reads an entry whose parts share a line', () => {
    const stream = createLookupStream();
    stream.push('{"headword": "agent", "inContext": "x", "pos": "n.", "meanings": ["y"]}\n');
    stream.push('{"example": "An agent.", "translation": "z"}');
    expect(stream.end()).toMatchObject({
      headword: 'agent',
      inContext: 'x',
      senses: [{ pos: 'n.', meanings: ['y'] }],
      examples: [{ en: 'An agent.', zh: 'z' }],
    });
  });

  it('marks the meanings worth learning; older entries: the first of each part of speech', () => {
    const stream = createLookupStream();
    stream.push(
      [
        '{"headword": "acquisition"}',
        '{"inContext": "\u6536\u8d2d"}',
        '{"pos": "n.", "meanings": ["\u83b7\u5f97", "\u6536\u8d2d", "\u91c7\u96c6"], "key": [0, 1]}',
        '{"pos": "n.", "meanings": ["\u8d2d\u7f6e\u7269"], "key": [9]}',
      ].join('\n'),
    );
    const [common, rare] = stream.end()!.senses;
    expect([0, 1, 2].map((i) => isKeyMeaning(common!, i))).toEqual([true, true, false]);
    expect(rare!.key).toBeUndefined(); // out-of-range marks are dropped → the older rule
    expect(isKeyMeaning({}, 0)).toBe(true);
    expect(isKeyMeaning({}, 1)).toBe(false);
    expect(isKeyMeaning({ key: [] }, 0)).toBe(false);
  });

  it('ignores junk lines and still accepts a single JSON object', () => {
    const junk = createLookupStream();
    junk.push('```jsonl\nnot json\n{"pos": "n."}\n');
    expect(junk.end()).toBeNull();

    const object = createLookupStream();
    object.push(
      JSON.stringify({
        headword: 'agent',
        phonetic: {},
        senses: [],
        examples: [],
        inContext: '\u667a\u80fd\u4f53',
      }),
    );
    expect(object.end()).toMatchObject({ headword: 'agent', inContext: '\u667a\u80fd\u4f53' });
  });

  it("exposes a translation's text while its line is still being written", () => {
    const parser = createJsonlParser();
    parser.push('{"id": "selection#0", "t": "\u667a\u80fd\u4f53\\n\u4f1a\u9057\u5fd8\\');
    expect(parser.pending()).toEqual({
      id: 'selection#0',
      t: '\u667a\u80fd\u4f53\n\u4f1a\u9057\u5fd8',
    });
    parser.push('u3002');
    expect(parser.pending()?.t).toBe('\u667a\u80fd\u4f53\n\u4f1a\u9057\u5fd8\u3002');
    expect(parser.push('"}\n')).toEqual([
      { id: 'selection#0', t: '\u667a\u80fd\u4f53\n\u4f1a\u9057\u5fd8\u3002' },
    ]);
    expect(parser.pending()).toBeNull();
  });
});
