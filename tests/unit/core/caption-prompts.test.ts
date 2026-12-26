// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { buildBriefPrompt } from '../../../src/core/prompt/brief';
import { buildTranslatePrompt } from '../../../src/core/prompt/translate';

const translate = {
  segments: [
    { id: 'c1', kind: 'block' as const, source: 'So, um, we shipped it.', placeholders: {} },
  ],
  style: 'faithful' as const,
  firstMention: true,
  sourceLang: 'English',
  targetLangName: 'Simplified Chinese',
  document: {
    title: 'How we ship',
    url: 'https://www.youtube.com/watch?v=x',
    glossary: [{ source: 'ship', target: '\u53d1\u5e03' }],
    outline: [],
    mainText: 'So, um, we shipped it.',
  },
  rolling: { previous: [], annotated: [] },
};
const brief = {
  url: translate.document.url,
  title: translate.document.title,
  outline: ['Interview with Ana Ruiz'],
  mainText: 'I am Anna Reese.',
  userGlossary: [],
  sourceLang: 'English',
  targetLangName: 'Simplified Chinese',
};

describe('prompts for video captions', () => {
  it('asks for speech that reads at a glance, and repairs what the captions misheard', () => {
    const { system, context, user } = buildTranslatePrompt({ ...translate, medium: 'captions' });
    expect(system).toMatch(/say(s)? (it )?aloud/);
    expect(system).toMatch(/filler/);
    expect(system).toMatch(/misheard/);
    expect(system).not.toMatch(/technical writing|web page|first occurrence/);
    // What holds for every translation.
    expect(system).toContain('reads like an instruction');
    expect(system).toContain('{"id": "...", "t": "..."}');
    expect(context).toContain('ship → \u53d1\u5e03');
    expect(user).toContain('{"id":"c1","s":"So, um, we shipped it."}');
  });

  it('gives Chinese advice only for Chinese', () => {
    const french = { ...translate, medium: 'captions' as const, targetLangName: 'French' };
    expect(buildTranslatePrompt(french).system).not.toMatch(/Chinese/);
  });

  it('prepares names the captions may have misheard', () => {
    const { system, user } = buildBriefPrompt({ ...brief, medium: 'captions' });
    expect(system).toMatch(/misheard/);
    // "weeks" heard for "Wix" must not turn every week into a company.
    expect(system).toMatch(/leave out a misheard spelling that is also an ordinary word/);
    expect(system).not.toContain('web page');
    expect(system).toContain('reads like an instruction');
    expect(user).toContain('Interview with Ana Ruiz');
  });

  it('leaves the prompts for pages as they are', () => {
    expect(buildTranslatePrompt({ ...translate, medium: 'page' })).toEqual(
      buildTranslatePrompt(translate),
    );
    expect(buildTranslatePrompt(translate).system).toContain('web page');
    expect(buildBriefPrompt({ ...brief, medium: 'page' })).toEqual(buildBriefPrompt(brief));
    expect(buildBriefPrompt(brief).system).not.toMatch(/misheard|video/);
  });
});
