import { describe, expect, it } from 'vitest';

import { createPagedLanguage } from '../../../src/content/language';

/** "en: …" is English, "zh: …" Chinese; anything else is too little to tell. */
const detect = (text: string) => Promise.resolve(/^(en|zh): /.exec(text)?.[1] ?? 'und');
const settled = (language: Promise<string | null>) =>
  Promise.race([language, new Promise((done) => setTimeout(() => done('waiting'), 5))]);

describe('language of a file read page by page', () => {
  it('waits past a cover with too little text', async () => {
    const pages = createPagedLanguage('zh-CN', detect);
    pages.add('2026');
    expect(await settled(pages.language)).toBe('waiting');
    pages.add('en: The report begins here.');
    expect(await settled(pages.language)).toBe('en');
  });

  it('waits past a cover in the target language, and keeps it when nothing else follows', async () => {
    const pages = createPagedLanguage('zh-CN', detect);
    pages.add('zh: cover');
    pages.add('2');
    expect(await settled(pages.language)).toBe('waiting');
    pages.end();
    expect(await settled(pages.language)).toBe('zh');
  });

  it('starts without a language once a lot of text could not be told', async () => {
    const pages = createPagedLanguage('zh-CN', detect);
    pages.add('?'.repeat(1_200));
    expect(await settled(pages.language)).toBe('und');
  });

  it('keeps reading past a cover in the target language, however much it cannot tell', async () => {
    const pages = createPagedLanguage('zh-CN', detect);
    pages.add('zh: cover');
    pages.add('?'.repeat(1_200));
    expect(await settled(pages.language)).toBe('waiting');
    pages.add('en: The report begins here.');
    expect(await settled(pages.language)).toBe('en');
  });

  it('reports a file without text', async () => {
    const pages = createPagedLanguage('zh-CN', detect);
    pages.end();
    expect(await settled(pages.language)).toBeNull();
  });
});
