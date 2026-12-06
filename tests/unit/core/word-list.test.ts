import { describe, expect, it } from 'vitest';

import { searchWords, sectionWords, type ListedWord } from '../../../src/core/word-list';

const at = (iso: string) => new Date(iso).getTime();
const word = (headword: string, addedAt: number, meanings: string[] = []): ListedWord => ({
  key: headword.toLowerCase(),
  addedAt,
  entry: { headword, senses: [{ meanings }] },
});

describe('vocabulary list', () => {
  const now = at('2026-12-01T15:00:00');
  const words = [
    word('sift', at('2026-12-01T09:00:00'), ['\u7b5b\u9009']),
    word('Acquisition', at('2026-11-30T20:00:00'), ['\u6536\u8d2d', '\u83b7\u5f97']),
    word('agent', at('2026-03-05T10:00:00'), ['\u667a\u80fd\u4f53']),
    word('ablate', at('2025-12-01T10:00:00')),
    word('3D', at('2026-12-01T10:00:00')),
  ];

  it('sections by day, newest first', () => {
    const sections = sectionWords(words, 'recent', now);
    expect(sections.map((s) => [s.title, s.words.map((w) => w.key)])).toEqual([
      ['Today', ['3d', 'sift']],
      ['Yesterday', ['acquisition']],
      ['Mar 5', ['agent']],
      ['Dec 1, 2025', ['ablate']],
    ]);
  });

  it('sections by letter, A–Z, anything else last', () => {
    const sections = sectionWords(words, 'alpha', now);
    expect(sections.map((s) => [s.title, s.words.map((w) => w.key)])).toEqual([
      ['A', ['ablate', 'acquisition', 'agent']],
      ['S', ['sift']],
      ['#', ['3d']],
    ]);
  });

  it('searches headwords and meanings', () => {
    expect(searchWords(words, ' AG ').map((w) => w.key)).toEqual(['agent']);
    expect(searchWords(words, '\u6536\u8d2d').map((w) => w.key)).toEqual(['acquisition']);
    expect(searchWords(words, '')).toHaveLength(5);
  });
});
