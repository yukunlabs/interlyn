// @vitest-environment node
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

import { unsafeHtmlRestrictions } from '../../eslint.config.js';

/** Lints a snippet with only the "no HTML parsing" restrictions enabled. */
async function unsafeHtmlErrors(code: string): Promise<number> {
  const eslint = new ESLint({
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ['**/*.tsx'],
        languageOptions: {
          parser: tseslint.parser,
          parserOptions: { ecmaFeatures: { jsx: true } },
        },
        rules: { 'no-restricted-syntax': ['error', ...unsafeHtmlRestrictions] },
      },
    ],
  });
  const [result] = await eslint.lintText(code, { filePath: 'probe.tsx' });
  if (!result) throw new Error('no lint result');
  const fatal = result.messages.find((m) => m.fatal);
  if (fatal) throw new Error(`parse error: ${fatal.message}`);
  return result.messages.filter((m) => m.ruleId === 'no-restricted-syntax').length;
}

describe('ESLint: no HTML parsing', () => {
  it.each([
    'el.innerHTML = s;',
    'const html = el.innerHTML;',
    'el.outerHTML = s;',
    "el['innerHTML'] = s;",
    'const { innerHTML } = el;',
    "el.insertAdjacentHTML('beforeend', s);",
    'el.setHTMLUnsafe(s);',
    'Document.parseHTMLUnsafe(s);',
    'range.createContextualFragment(s);',
    'iframe.srcdoc = s;',
    "iframe.setAttribute('srcdoc', s);",
    'document.write(s);',
    'document.writeln(s);',
    'window.document.write(s);',
    'new DOMParser().parseFromString(s, "text/html");',
    'const a = <div dangerouslySetInnerHTML={{ __html: s }} />;',
    'const a = <iframe srcDoc={s} />;',
    'el[`innerHTML`] = s;',
    'Object.assign(el, { innerHTML: s });',
    'el.setHTML(s);',
    "iframe.setAttributeNS(null, 'srcdoc', s);",
    "document.execCommand('insertHTML', false, s);",
  ])('flags: %s', async (code) => {
    expect(await unsafeHtmlErrors(code)).toBe(1);
  });

  it.each([
    'el.textContent = s;',
    'el.append(document.createTextNode(s));',
    "el.setAttribute('title', s);",
    'writer.write(s);',
    'const a = <div title={s}>{s}</div>;',
  ])('allows: %s', async (code) => {
    expect(await unsafeHtmlErrors(code)).toBe(0);
  });
});
