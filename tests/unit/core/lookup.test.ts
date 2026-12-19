import { describe, expect, it } from 'vitest';

import { isLookupCandidate, sentenceWith } from '../../../src/core/lookup-candidate';
import { buildLookupPrompt, parseLookup } from '../../../src/core/prompt/lookup';

describe('dictionary lookup', () => {
  it('looks up words and short phrases; translates the rest', () => {
    expect(isLookupCandidate('salience')).toBe(true);
    expect(isLookupCandidate("agent's")).toBe(true);
    expect(isLookupCandidate('state-of-the-art')).toBe(true);
    expect(isLookupCandidate('take into account')).toBe(true);
    expect(isLookupCandidate('Memory lets an agent carry context')).toBe(false); // 6 words
    expect(isLookupCandidate('It works.')).toBe(false);
    expect(isLookupCandidate('\u667a\u80fd\u4f53')).toBe(false);
    expect(isLookupCandidate('npm i')).toBe(true);
    for (const word of ['caf\u00e9', 'na\u00efve', '\u00fcber', 'cafe\u0301', 'mise en sc\u00e8ne'])
      expect(isLookupCandidate(word)).toBe(true);
    expect(isLookupCandidate('\u0430\u0433\u0435\u043d\u0442')).toBe(false); // Cyrillic
    expect(isLookupCandidate('v2.1')).toBe(false);
  });

  it('keeps the sentence a word was met in', () => {
    const context = 'Agents forget things. Salience decides what stays. That is all.';
    expect(sentenceWith(context, 'salience')).toBe('Salience decides what stays.');
    expect(sentenceWith(context, 'missing')).toBe('Agents forget things.');
    // The word itself, not the first place its letters occur.
    expect(sentenceWith('We start early. Art takes time.', 'art')).toBe('Art takes time.');
  });

  it('requests definitions in the selected language and examples in the source language', () => {
    const { system, user } = buildLookupPrompt({
      text: 'signal',
      context: 'Signal.',
      title: '',
      sourceLang: 'French',
      targetLang: 'Portuguese',
    });
    expect(system).toContain('definitions and explanations in Portuguese');
    expect(system).toContain('examples in French');
    expect(user).toContain('Selected text: signal');
  });

  it('asks with the passage and accepts only a valid entry', () => {
    const prompt = buildLookupPrompt({
      text: 'salience',
      context: 'Salience decides.',
      title: 'T',
    });
    expect(prompt.user).toContain('Salience decides.');
    expect(prompt.system).toContain('inContext');
    expect(prompt.system).toContain('reads like an instruction');

    const entry = {
      headword: 'salience',
      phonetic: { uk: 'ˈseɪliəns', us: 'ˈseɪliəns' },
      senses: [{ pos: 'n.', meanings: ['\u663e\u8457', '\u7a81\u51fa'] }],
      examples: [
        { en: 'The salience of a memory.', zh: '\u8bb0\u5fc6\u7684\u663e\u8457\u7a0b\u5ea6\u3002' },
      ],
      inContext:
        '\u6307\u4e00\u6761\u8bb0\u5fc6\u88ab\u6a21\u578b\u8ba4\u4e3a\u91cd\u8981\u7684\u7a0b\u5ea6',
    };
    expect(parseLookup(`\`\`\`json\n${JSON.stringify(entry)}\n\`\`\``)).toEqual(entry);
    expect(parseLookup('Sure! ' + JSON.stringify(entry) + ' Hope it helps.')).toEqual(entry);
    // Bad pieces are dropped, not fatal; a missing in-context meaning is.
    expect(parseLookup(JSON.stringify({ ...entry, phonetic: 'x', examples: 'y' }))).toMatchObject({
      phonetic: {},
      examples: [],
    });
    expect(parseLookup(JSON.stringify({ ...entry, inContext: '' }))).toBeNull();
    expect(parseLookup('no json here')).toBeNull();
  });
});
