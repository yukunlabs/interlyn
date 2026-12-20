import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { languageNames, readRelease, readShortcuts } from '../../../site/facts';

const CHANGELOG = `# Changelog

All notable changes.

## 0.3.0

- Not released yet.

## 0.2.0 (2027-01-15)

Faster on long pages.

### Reading

- Tables keep their layout.
- A second change
  that continues on the next line.

### Engines

- One more engine.

## 0.1.0 (2026-12-19)

The first public version.
`;

describe('readRelease', () => {
  it('reads the section of the given version, not the one on top', () => {
    expect(readRelease(CHANGELOG, '0.2.0')).toEqual({
      version: '0.2.0',
      date: '2027-01-15',
      intro: 'Faster on long pages.',
      groups: [
        {
          title: 'Reading',
          items: ['Tables keep their layout.', 'A second change that continues on the next line.'],
        },
        { title: 'Engines', items: ['One more engine.'] },
      ],
    });
  });

  it('keeps changes that stand under no heading', () => {
    const fix = '## 0.1.1 (2026-12-28)\n\n- Pages with frames.\n- Long words.\n';
    expect(readRelease(fix, '0.1.1')).toMatchObject({
      intro: '',
      groups: [{ title: '', items: ['Pages with frames.', 'Long words.'] }],
    });
  });

  it('refuses a version without a section or without a date', () => {
    expect(() => readRelease(CHANGELOG, '0.4.0')).toThrow('0.4.0');
    expect(() => readRelease(CHANGELOG, '0.3.0')).toThrow('0.3.0');
    expect(() => readRelease(CHANGELOG, '0.2')).toThrow('0.2');
  });

  it('finds the version that package.json names in the real changelog', () => {
    const read = (name: string) =>
      readFileSync(resolve(import.meta.dirname, '../../..', name), 'utf8');
    const { version } = JSON.parse(read('package.json')) as { version: string };
    expect(readRelease(read('CHANGELOG.md'), version).version).toBe(version);
  });
});

it('reads the shortcuts that Chrome sets by itself', () => {
  expect(
    readShortcuts({
      'toggle-split': { suggested_key: { default: 'Alt+S' }, description: 'Split' },
      'translate-selection': { description: 'No key' },
    }),
  ).toEqual([{ command: 'toggle-split', keys: ['Alt', 'S'] }]);
});

it('names every target language in that language', () => {
  const names = Object.fromEntries(languageNames().map(({ code, name }) => [code, name]));
  expect(names).toMatchObject({
    'zh-CN': '\u7b80\u4f53\u4e2d\u6587',
    'zh-TW': '\u7e41\u9ad4\u4e2d\u6587',
    en: 'English',
    fr: 'Fran\u00e7ais',
    ja: '\u65e5\u672c\u8a9e',
  });
});
