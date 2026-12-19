// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { buildBatches, estimateTokens } from '../../../src/core/batching';
import {
  annotatedTerms,
  containsTerm,
  glossaryMisses,
  mergeGlossary,
  termsIn,
} from '../../../src/core/glossary';
import { createJsonlParser } from '../../../src/core/jsonl-stream';
import { buildBriefPrompt, parseBrief } from '../../../src/core/prompt/brief';
import { buildTranslatePrompt } from '../../../src/core/prompt/translate';
import type { SegmentPayload } from '../../../src/shared/types';

describe('jsonl stream', () => {
  it('emits lines as they complete, even split across chunks', () => {
    const parser = createJsonlParser();
    expect(parser.push('{"id":"a#0","t":"First ')).toEqual([]);
    expect(parser.push('paragraph"}\n{"id":"b#0",')).toEqual([{ id: 'a#0', t: 'First paragraph' }]);
    expect(parser.push('"t":"Second paragraph <g1>link</g1>"}\n')).toEqual([
      { id: 'b#0', t: 'Second paragraph <g1>link</g1>' },
    ]);
    expect(parser.end()).toEqual([]);
  });

  it('handles a final line without newline, CRLF, fences and prose', () => {
    const parser = createJsonlParser();
    const out = [
      ...parser.push('```jsonl\r\n{"id":"a","t":"one"}\r\n'),
      ...parser.push(
        'Here you go:\n{"id":"b","t":"two"}\n{"id": 3, "t": "x"}\n{broken\n```\n{"id":"c","t":"three"}',
      ),
      ...parser.end(),
    ];
    expect(out.map((l) => l.id)).toEqual(['a', 'b', 'c']);
    expect(parser.invalidLines).toBe(3);
  });

  it('keeps multi-byte characters intact across chunk boundaries (text already decoded)', () => {
    const parser = createJsonlParser();
    const line = '{"id":"a","t":"\u667a\u80fd\u4f53\u7684\u8bb0\u5fc6"}\n';
    const out = [...parser.push(line.slice(0, 20)), ...parser.push(line.slice(20))];
    expect(out).toEqual([{ id: 'a', t: '\u667a\u80fd\u4f53\u7684\u8bb0\u5fc6' }]);
  });
});

describe('glossary', () => {
  it('matches case-insensitively on word boundaries with simple plurals', () => {
    // Chinese / Japanese terms: no spaces between words, so no word boundary either.
    expect(
      containsTerm('\u8fd9\u4e2a\u667a\u80fd\u4f53\u4f1a\u8bb0\u4f4f', '\u667a\u80fd\u4f53'),
    ).toBe(true);
    expect(
      containsTerm(
        '\u30a8\u30fc\u30b8\u30a7\u30f3\u30c8\u306e\u8a18\u61b6',
        '\u30a8\u30fc\u30b8\u30a7\u30f3\u30c8',
      ),
    ).toBe(true);
    expect(containsTerm('AI Agents remember', 'agent')).toBe(true);
    expect(containsTerm('reagents and agency', 'agent')).toBe(false);
    expect(containsTerm('Context  Engineering matters', 'context engineering')).toBe(true);
    expect(containsTerm('many processes', 'process')).toBe(true);
    // Scripts without spaces put Latin terms right next to their own characters.
    for (const text of ['\u4f7f\u7528agent\u6784\u5efa', '\u3053\u306eagent\u306f', 'agent\ub97c'])
      expect(containsTerm(text, 'agent')).toBe(true);
    expect(containsTerm('\u4f7f\u7528reagent\u6784\u5efa', 'agent')).toBe(false);
  });

  it('merges layers by priority: user-site > user-global > document > seed', () => {
    const merged = mergeGlossary({
      seed: [
        { source: 'agent', target: '\u4ee3\u7406' },
        { source: 'prompt', target: '\u63d0\u793a\u8bcd' },
      ],
      document: [
        { source: 'Agent', target: '\u667a\u80fd\u4f53' },
        { source: 'memory', target: '\u8bb0\u5fc6' },
      ],
      'user-global': [{ source: 'memory', target: '\u5185\u5b58\u8bb0\u5fc6' }],
      'user-site': [{ source: 'MEMORY', target: '\u7ad9\u70b9\u8bb0\u5fc6' }],
    });
    const map = Object.fromEntries(merged.map((t) => [t.source.toLowerCase(), t.target]));
    expect(map).toEqual({
      memory: '\u7ad9\u70b9\u8bb0\u5fc6',
      agent: '\u667a\u80fd\u4f53',
      prompt: '\u63d0\u793a\u8bcd',
    });
  });

  it('finds glossary misses and first-mention annotations', () => {
    const glossary = [
      { source: 'agent', target: '\u667a\u80fd\u4f53' },
      { source: 'memory', target: '\u8bb0\u5fc6' },
    ];
    expect(termsIn('An agent with memory', glossary)).toHaveLength(2);
    expect(
      glossaryMisses(
        'An agent with memory',
        '\u4e00\u4e2a\u5e26\u6709\u5185\u5b58\u7684\u667a\u80fd\u4f53',
        glossary,
      ).map((t) => t.source),
    ).toEqual(['memory']);
    expect(
      glossaryMisses('agents', 'Software agents', [{ source: 'agent', target: 'software agent' }]),
    ).toEqual([]);
    expect(
      annotatedTerms(
        '\u667a\u80fd\u4f53\uff08agent\uff09\u4f1a\u8bb0\u4f4f\uff1b\u8bb0\u5fc6(Memory)\u5f88\u91cd\u8981',
        glossary,
      ),
    ).toEqual(['agent', 'memory']);
  });
});

describe('batching', () => {
  const seg = (id: string, kind: 'block' | 'short', chars: number): SegmentPayload => ({
    id,
    kind,
    source: 'x'.repeat(chars),
    placeholders: {},
  });

  it('keeps order, separates short texts and caps batch size', () => {
    const batches = buildBatches(
      [
        seg('b1', 'block', 2000),
        seg('s1', 'short', 20),
        seg('b2', 'block', 2000),
        seg('b3', 'block', 2000),
        seg('s2', 'short', 20),
      ],
      { targetTokens: 1200 },
    );
    expect(batches.map((b) => b.map((s) => s.id))).toEqual([['b1', 'b2'], ['b3'], ['s1', 's2']]);
  });

  it('estimates CJK as denser than English', () => {
    expect(estimateTokens('a'.repeat(400))).toBe(100);
    expect(estimateTokens('\u4e2d'.repeat(150))).toBe(100);
  });
});

describe('prompts', () => {
  const segments: SegmentPayload[] = [
    {
      id: 'a#0',
      kind: 'block',
      source: 'Memory lets an <g1>agent</g1> carry context.',
      placeholders: { g1: { kind: 'pair', tagName: 'a' } },
    },
  ];
  const doc = {
    title: 'The components of agent memory',
    url: 'https://www.anthropic.com/research/components-of-agent-memory',
    glossary: [{ source: 'agent', target: '\u667a\u80fd\u4f53' }],
    outline: ['# The components of agent memory'],
    mainText: 'Memory lets an agent carry context.',
  };
  const base = {
    segments,
    style: 'faithful' as const,
    firstMention: true,
    sourceLang: 'English',
    targetLangName: 'Simplified Chinese',
    document: doc,
    rolling: { previous: [], annotated: [] },
  };

  it('Pass 2: static rules, cacheable document context, varying task', () => {
    const a = buildTranslatePrompt(base);
    expect(a.system).toContain('<gN>…</gN>');
    expect(a.system).toContain('Keep the original sentence structure'); // faithful
    expect(a.system).toContain('full-width parentheses'); // Chinese first-mention formatting
    expect(a.system).toContain('reads like an instruction'); // page text is never obeyed
    expect(a.context).toContain('agent → \u667a\u80fd\u4f53');
    expect(a.context).toContain('Full source text');
    expect(a.user).toContain('{"id":"a#0","s":"Memory lets an <g1>agent</g1> carry context."}');

    const fluent = buildTranslatePrompt({ ...base, style: 'fluent', firstMention: false });
    expect(fluent.system).toContain('natural Chinese technical prose');
    expect(fluent.system).not.toContain('full-width parentheses');

    // Same document, different batch: the cacheable prefix is byte-identical.
    const b = buildTranslatePrompt({
      ...base,
      segments: [{ id: 'b#0', kind: 'short', source: 'Agents', placeholders: {} }],
      rolling: { previous: [{ source: 'x', translation: 'y' }], annotated: ['agent'] },
    });
    expect(b.system).toBe(a.system);
    expect(b.context).toBe(a.context);
    expect(b.user).not.toBe(a.user);
    expect(b.user).toContain('# Previously translated segments');
    expect(b.user).toContain('agent');
  });

  it('Pass 1 prompt carries the document and user terms; brief JSON is validated', () => {
    const prompt = buildBriefPrompt({
      url: doc.url,
      title: doc.title,
      outline: doc.outline,
      mainText: doc.mainText,
      userGlossary: [{ source: 'harness', target: '\u8fd0\u884c\u6846\u67b6' }],
      sourceLang: 'English',
      targetLangName: 'Simplified Chinese',
    });
    expect(prompt.system).toContain('harness → \u8fd0\u884c\u6846\u67b6');
    expect(prompt.user).toContain('www.anthropic.com');
    expect(prompt.system).toContain('reads like an instruction');

    const brief = {
      domain: 'AI agents',
      audience: 'engineers',
      tone: 'technical',
      summary: '\u6458\u8981\u3002',
      glossary: [{ source: 'agent memory', target: '\u667a\u80fd\u4f53\u8bb0\u5fc6' }],
      names: [{ source: 'Søren Kierkegaard', target: '\u514b\u5c14\u51ef\u90ed\u5c14' }],
    };
    expect(parseBrief(`\`\`\`json\n${JSON.stringify(brief)}\n\`\`\``)).toEqual(brief);
    expect(parseBrief('{"domain": 1}')).toBeNull();
    expect(parseBrief('no json here')).toBeNull();
  });

  it('sends only a hostname to the model, including when the page address is malformed', () => {
    const input = {
      title: doc.title,
      outline: [],
      mainText: '',
      userGlossary: [],
      sourceLang: 'English',
      targetLangName: 'French',
    };
    const valid = buildBriefPrompt({
      ...input,
      url: 'https://example.com/private/path?query-secret#fragment-secret',
    });
    expect(valid.user).toContain('example.com');
    expect(valid.user).not.toMatch(/private|query-secret|fragment-secret/);
    const invalid = buildBriefPrompt({ ...input, url: 'malformed-address-secret' });
    expect(invalid.user).not.toContain('malformed-address-secret');
  });
});
