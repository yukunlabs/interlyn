// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { buildLinkPrompt, isPairs, parseLinkLine } from '../../../src/core/prompt/links';
import { linkedTo, linksWithin, resolveLinks } from '../../../src/core/word-links';

const named = (source: string, translation: string, pairs: Array<[string, string]>) =>
  resolveLinks(source, translation, pairs).map((link) => [
    source.slice(...link.source),
    translation.slice(...link.target),
    link.source[0],
  ]);

describe('linking words to their translation', () => {
  it('finds whole words, in order, and leaves out what is not there', () => {
    const source = 'Start with art, then more art.';
    const target = 'Beginne mit Kunst, dann mehr Kunst.';
    expect(
      named(source, target, [
        ['Start', 'Beginne'],
        ['art', 'Kunst'],
        ['missing', 'dann'],
        ['more', 'nowhere'],
        ['art', 'Kunst'],
      ]),
    ).toEqual([
      ['Start', 'Beginne', 0],
      ['art', 'Kunst', 11],
      ['art', 'Kunst', 26],
    ]);
  });

  it('finds parts of a text without spaces', () => {
    const source = 'the bread oven';
    const target = '\u9762\u5305\u70e4\u7bb1\u5f88\u5927';
    expect(named(source, target, [['bread oven', target.slice(0, 4)]])).toEqual([
      ['bread oven', target.slice(0, 4), 4],
    ]);
  });

  it('lights up words that became one expression together, from either side', () => {
    const links = resolveLinks('look it up now', 'jetzt nachschlagen', [
      ['look', 'nachschlagen'],
      ['up', 'nachschlagen'],
      ['now', 'jetzt'],
    ]);
    const all = {
      source: [
        [0, 4],
        [8, 10],
      ],
      target: [
        [6, 18],
        [6, 18],
      ],
    };
    expect(linkedTo(links, 'source', [0, 4])).toEqual(all);
    expect(linkedTo(links, 'target', [6, 18])).toEqual(all);
    expect(linkedTo(links, 'source', [5, 7])).toBeNull();
  });

  it('keeps to what is on screen', () => {
    const links = resolveLinks('one two three', 'eins zwei drei', [
      ['one', 'eins'],
      ['three', 'drei'],
    ]);
    expect(linksWithin(links, [8, 13], [10, 14])).toEqual([{ source: [0, 5], target: [0, 4] }]);
  });
});

describe('the answer of the model', () => {
  it('is read line by line, and only in the right form', () => {
    expect(parseLinkLine('{"id":"c1","p":[["a","b"]]}')).toEqual({ id: 'c1', pairs: [['a', 'b']] });
    for (const line of [
      '',
      '```',
      '{"id":"c1"}',
      '{"id":1,"p":[]}',
      '{"id":"c1","p":[["a"]]}',
      '{',
    ])
      expect(parseLinkLine(line)).toBeNull();
    expect(isPairs(Array.from({ length: 81 }, () => ['a', 'b']))).toBe(false);
  });

  it('is asked for with each line as data', () => {
    const { user } = buildLinkPrompt({
      lines: [{ id: 'c1', source: 'Say "hi"', translation: 'Sag' }],
      targetLang: 'German',
    });
    expect(JSON.parse(user)).toEqual({ id: 'c1', s: 'Say "hi"', t: 'Sag' });
  });
});
