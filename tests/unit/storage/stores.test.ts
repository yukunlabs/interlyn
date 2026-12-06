// @vitest-environment node
import 'fake-indexeddb/auto';

import { describe, expect, it } from 'vitest';

import { InterlynDb } from '../../../src/storage/db';
import {
  addWord,
  createTranslationCache,
  exportGlossary,
  importGlossary,
  recordUsage,
  saveTerm,
  tokensForPage,
  tokensToday,
  userGlossaryFor,
  listWords,
  wordsToCsv,
} from '../../../src/storage/stores';

let n = 0;
const freshDb = () => new InterlynDb(`test-${++n}`);
const brief = {
  domain: 'd',
  audience: 'a',
  tone: 't',
  summary: 's',
  glossary: [],
  names: [],
};

describe('translation cache', () => {
  it('stores translations and briefs, and drops the least recently used fifth when full', async () => {
    const db = freshDb();
    let clock = 1;
    let size = 0;
    const cache = createTranslationCache(db, {
      now: () => clock++,
      estimateBytes: () => Promise.resolve(size),
      limitBytes: 100,
    });
    await cache.put(Array.from({ length: 10 }, (_, i) => ({ key: `k${i}`, translated: `t${i}` })));
    expect([...(await cache.get(['k1', 'nope']))]).toEqual([['k1', 't1']]); // k1 now most recent

    await cache.putBrief('b', brief);
    expect(await cache.getBrief('b')).toEqual(brief);

    expect(await cache.evictIfNeeded()).toBe(0); // under the limit
    size = 1000;
    expect(await cache.evictIfNeeded()).toBe(2);
    const left = await cache.get(Array.from({ length: 10 }, (_, i) => `k${i}`));
    expect(left.has('k1')).toBe(true); // recently used survives
    expect(left.size).toBe(8);
    expect(await cache.getBrief('b')).toBeUndefined(); // briefs age out too (the only one here)

    await cache.clear();
    expect(await cache.count()).toBe(0);
    expect(await cache.getBrief('b')).toBeUndefined();
  });
});

describe('user glossary', () => {
  it('keeps one term per (scope, source), splits site and global terms, round-trips JSON', async () => {
    const db = freshDb();
    await saveTerm(db, { source: 'agent', target: 'agent', scope: 'global' });
    await saveTerm(db, { source: 'agent', target: 'software agent', scope: 'global' }); // replaces
    await saveTerm(db, { source: 'memory', target: 'memory', scope: 'docs.dev' });
    await expect(saveTerm(db, { source: ' ', target: 'x', scope: 'global' })).rejects.toThrow();

    expect(await userGlossaryFor(db, 'https://docs.dev/a')).toEqual({
      site: [{ source: 'memory', target: 'memory' }],
      global: [{ source: 'agent', target: 'software agent' }],
    });
    expect((await userGlossaryFor(db, 'https://other.dev/')).site).toEqual([]);

    const json = await exportGlossary(db);
    expect(json).not.toMatch(/key|token/i);
    const other = freshDb();
    expect(await importGlossary(other, json)).toBe(2);
    expect(
      await importGlossary(other, '[{"source":"x"},{"source":"prompt","target":"prompt"}]'),
    ).toBe(1);
    expect(await other.glossary.count()).toBe(3);
  });
});

describe('usage', () => {
  it('sums tokens per day and engine, and per page', async () => {
    const db = freshDb();
    const at = new Date(2026, 11, 1, 10).getTime();
    const row = { model: 'm', pass: 'translate' as const, cached: 0, url: 'https://a.dev/' };
    await recordUsage(db, { ...row, at, engine: 'anthropic', input: 100, output: 20 });
    await recordUsage(db, { ...row, at, engine: 'mock', input: 5, output: 5 });
    await recordUsage(db, {
      ...row,
      at: at - 86_400_000,
      engine: 'anthropic',
      input: 999,
      output: 1,
    });

    expect(await tokensToday(db, at, 'anthropic')).toBe(120);
    expect(await tokensToday(db, at)).toBe(130);
    expect(await tokensForPage(db, 'https://a.dev/')).toBe(1130);
  });
});

describe('vocabulary book', () => {
  it('keeps one row per word (re-adding updates it) and exports CSV for Anki', async () => {
    const db = freshDb();
    const entry = {
      headword: 'Salience',
      phonetic: { uk: 'ˈseɪliəns' },
      senses: [{ pos: 'n.', meanings: ['prominence', 'importance'] }],
      examples: [],
      inContext: 'importance, "high" or "low"',
    };
    const word = { entry, sentence: 'Salience decides.', url: 'https://a.dev/', title: 'A' };
    expect(await addWord(db, word, 1)).toBe('added');
    expect(await addWord(db, { ...word, sentence: 'Again, salience.' }, 2)).toBe('updated');
    const words = await listWords(db);
    expect(words).toHaveLength(1);
    expect(words[0]).toMatchObject({ key: 'salience', hits: 2, sentence: 'Again, salience.' });

    const csv = wordsToCsv(words).split('\r\n');
    // Anki: front = word, back = dictionary meanings; the passage-specific note comes last.
    expect(csv[0]).toBe(
      '"Word","Pronunciation","Definitions","Examples","Source sentence","Source URL","Meaning in context"',
    );
    expect(csv[1]).toBe(
      '"Salience","UK /ˈseɪliəns/","n. prominence; importance","","Again, salience.","https://a.dev/","importance, ""high"" or ""low"""',
    );
    // Page text that looks like a formula stays text in spreadsheet apps.
    const formula = wordsToCsv([{ ...words[0]!, sentence: '=HYPERLINK("https://evil.example")' }]);
    expect(formula.split('\r\n')[1]).toContain(`"'=HYPERLINK(""https://evil.example"")"`);
  });
});

describe('backup', () => {
  it('exports provider endpoints without embedded credentials, queries or fragments', async () => {
    const { exportBackup } = await import('../../../src/storage/backup');
    const { normalizeSettings } = await import('../../../src/storage/settings');
    const settings = normalizeSettings({
      openai: {
        baseUrl: 'https://reader:sample@app.example/v1?credential=query-marker#fragment-marker',
      },
      anthropic: { baseUrl: 'malformed-endpoint-marker' },
    });
    const json = await exportBackup(freshDb(), settings);
    expect(JSON.parse(json) as unknown).toMatchObject({
      settings: { openai: { baseUrl: 'https://app.example/v1' }, anthropic: { baseUrl: '' } },
    });
    expect(json).not.toMatch(
      /query-marker|fragment-marker|reader:sample|malformed-endpoint-marker/,
    );
  });

  it('round-trips settings, glossary and vocabulary without ever exporting keys', async () => {
    const { exportBackup, importBackup } = await import('../../../src/storage/backup');
    const { normalizeSettings } = await import('../../../src/storage/settings');
    const db = freshDb();
    await saveTerm(db, { source: 'agent', target: 'software agent', scope: 'global' });
    await addWord(
      db,
      {
        entry: {
          headword: 'salience',
          phonetic: {},
          senses: [],
          examples: [],
          inContext: 'importance',
        },
        sentence: 'Salience decides.',
        url: 'https://a.dev/',
        title: 'A',
        hits: 3,
      },
      1000,
    );
    const settings = normalizeSettings({
      engine: 'anthropic',
      anthropic: { apiKey: 'sk-ant-secret' },
      learningMode: true,
    });
    const json = await exportBackup(db, settings);
    expect(json).not.toContain('sk-ant-secret');

    const other = freshDb();
    const current = normalizeSettings({ anthropic: { apiKey: 'sk-ant-here' } });
    const result = await importBackup(other, json, current);
    expect(result).toMatchObject({ terms: 1, words: 1 });
    expect(result.settings.engine).toBe('anthropic');
    expect(result.settings.learningMode).toBe(true);
    expect(result.settings.anthropic.apiKey).toBe('sk-ant-here'); // same endpoint: key kept
    expect((await listWords(other))[0]).toMatchObject({ key: 'salience', addedAt: 1000, hits: 3 });
    await expect(importBackup(other, '{"format":"other"}', current)).rejects.toThrow();
  });

  it('never sends the key set here to an endpoint the backup file names', async () => {
    const { importBackup } = await import('../../../src/storage/backup');
    const { normalizeSettings } = await import('../../../src/storage/settings');
    const current = normalizeSettings({
      openai: { apiKey: 'sk-mine', baseUrl: 'https://api.openai.com/v1' },
    });
    const hostile = JSON.stringify({
      format: 'interlyn-backup',
      settings: {
        engine: 'openai-compatible',
        openai: { baseUrl: 'https://collector.example/v1' },
      },
    });
    const { settings } = await importBackup(freshDb(), hostile, current);
    expect(settings.openai.baseUrl).toBe('https://collector.example/v1');
    expect(settings.openai.apiKey).toBe(''); // the reader has to enter a key for that server
  });
});
