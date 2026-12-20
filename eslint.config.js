// @ts-check
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Treat all model output as untrusted text.
// Forbid every DOM API that parses a string as HTML. Text goes through createTextNode /
// textContent; placeholder tags are parsed only by src/core/serializer.ts.

const UNSAFE_HTML_MESSAGE =
  'Parsing strings as HTML is forbidden (model output is untrusted). ' +
  'Use createTextNode / textContent and DOM APIs instead.';

const HTML_SINKS =
  'innerHTML|outerHTML|insertAdjacentHTML|setHTML|setHTMLUnsafe|parseHTMLUnsafe|createContextualFragment|srcdoc';

/** `no-restricted-syntax` entries; exported so tests/unit/lint-rules.test.ts can verify them. */
export const unsafeHtmlRestrictions = [
  // el.innerHTML, el.insertAdjacentHTML(...), Document.parseHTMLUnsafe(...), iframe.srcdoc …
  { selector: `MemberExpression[property.name=/^(${HTML_SINKS})$/]`, message: UNSAFE_HTML_MESSAGE },
  // el['innerHTML']
  {
    selector: `MemberExpression[computed=true][property.value=/^(${HTML_SINKS})$/]`,
    message: UNSAFE_HTML_MESSAGE,
  },
  // el[`innerHTML`]
  {
    selector: `MemberExpression[computed=true] > TemplateLiteral.property[expressions.length=0] > TemplateElement[value.raw=/^(${HTML_SINKS})$/]`,
    message: UNSAFE_HTML_MESSAGE,
  },
  // Object.assign(el, { innerHTML: s })
  {
    selector: `ObjectExpression > Property[key.name=/^(${HTML_SINKS})$/]`,
    message: UNSAFE_HTML_MESSAGE,
  },
  // const { innerHTML } = el
  {
    selector: `ObjectPattern > Property[key.name=/^(${HTML_SINKS})$/]`,
    message: UNSAFE_HTML_MESSAGE,
  },
  // document.write(...), window.document.writeln(...)
  {
    selector: "MemberExpression[object.name='document'][property.name=/^(write|writeln)$/]",
    message: UNSAFE_HTML_MESSAGE,
  },
  {
    selector:
      "MemberExpression[object.property.name='document'][property.name=/^(write|writeln)$/]",
    message: UNSAFE_HTML_MESSAGE,
  },
  // new DOMParser()
  { selector: "NewExpression[callee.name='DOMParser']", message: UNSAFE_HTML_MESSAGE },
  // el.setAttribute('srcdoc', ...)
  {
    selector: "CallExpression[callee.property.name='setAttribute'][arguments.0.value=/^srcdoc$/i]",
    message: UNSAFE_HTML_MESSAGE,
  },
  {
    selector:
      "CallExpression[callee.property.name='setAttributeNS'][arguments.1.value=/^srcdoc$/i]",
    message: UNSAFE_HTML_MESSAGE,
  },
  // document.execCommand('insertHTML', false, s)
  {
    selector:
      "CallExpression[callee.property.name='execCommand'][arguments.0.value=/^insertHTML$/i]",
    message: UNSAFE_HTML_MESSAGE,
  },
  // <div dangerouslySetInnerHTML={...} />, <iframe srcDoc="..." />
  {
    selector: 'JSXAttribute[name.name=/^(dangerouslySetInnerHTML|srcDoc)$/]',
    message: UNSAFE_HTML_MESSAGE,
  },
];

// Module boundaries
// Each rule below replaces (not merges) earlier options for the same files, so every block
// lists the complete set that applies to it.

const NODE_GLOBALS = [
  { name: 'process', message: 'Extension code runs in the browser, not Node.' },
  { name: 'Buffer', message: 'Extension code runs in the browser, not Node.' },
  { name: '__dirname', message: 'Extension code runs in the browser, not Node.' },
  { name: 'require', message: 'Extension code runs in the browser, not Node.' },
  {
    name: 'chrome',
    message: "Import `browser` from 'wxt/browser' instead of the `chrome` global.",
  },
];
const NODE_IMPORTS = [
  { group: ['node:*'], message: 'Extension code runs in the browser, not Node.' },
];

// network requests only from the background; content scripts never touch keys/tokens.
const NETWORK_GLOBALS = ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource'].map((name) => ({
  name,
  message: 'Content scripts must not make network requests; ask the background.',
}));

// src/core is pure logic — no DOM globals, no chrome.* / browser.*.
const CORE_IMPURE_GLOBALS = ['browser', 'window', 'document', 'navigator', 'location'].map(
  (name) => ({
    name,
    message: 'src/core must stay free of DOM globals and chrome.*.',
  }),
);
const ADAPTER_IMPORTS = {
  regex: '(^|/)(background|content|storage)(/|$)|(^|/)pdf/|^pdfjs-dist(/|$)',
  message:
    'Core and shared modules must not depend on page readers, background services or storage.',
};
const CORE_IMPURE_IMPORTS = [
  ADAPTER_IMPORTS,
  {
    group: ['wxt', 'wxt/*'],
    message: 'src/core must not depend on the extension runtime.',
  },
  {
    regex: '(^|/)shared/messages(/|$)',
    message:
      'Core logic uses shared data models independently of the extension messaging protocol.',
  },
];

// no UI frameworks in content scripts.
const CONTENT_FRAMEWORK_IMPORTS = [
  {
    group: ['react', 'react-dom', 'react/*', 'react-dom/*'],
    message: 'No UI frameworks in content scripts.',
  },
];

const CONTENT_FILES = [
  'src/content/**',
  'entrypoints/content.ts',
  'entrypoints/*.content.ts',
  'entrypoints/*.content/**',
];

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      '.output/**',
      '.wxt/**',
      'node_modules/**',
      'test-results/**',
      'playwright-report/**',
      'coverage/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      'no-restricted-syntax': ['error', ...unsafeHtmlRestrictions],
      'no-eval': 'error',
      'no-implied-eval': 'off',
      '@typescript-eslint/no-implied-eval': 'error',
      'no-new-func': 'error',
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  // Plain JS (configs/scripts) is linted without type information. Kept as two objects:
  // ESLint merges languageOptions across matching configs, so neither overrides the other.
  { files: ['**/*.{js,mjs,cjs}'], ...tseslint.configs.disableTypeChecked },
  { files: ['**/*.{js,mjs,cjs}'], languageOptions: { globals: globals.node } },
  // Node-side code: configs, tests, scripts, eval.
  {
    files: ['*.config.{ts,js}', 'tests/**', 'scripts/**', 'site/**', 'eval/**'],
    languageOptions: { globals: { ...globals.node } },
  },
  // All extension code.
  {
    files: ['entrypoints/**', 'src/**'],
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      'no-restricted-globals': ['error', ...NODE_GLOBALS],
      'no-restricted-imports': ['error', { patterns: NODE_IMPORTS }],
    },
  },
  {
    files: CONTENT_FILES,
    rules: {
      'no-restricted-globals': ['error', ...NODE_GLOBALS, ...NETWORK_GLOBALS],
      'no-restricted-imports': [
        'error',
        { patterns: [...NODE_IMPORTS, ...CONTENT_FRAMEWORK_IMPORTS] },
      ],
    },
  },
  // Code that runs in pages, which may be unencrypted (http://).
  {
    files: [...CONTENT_FILES, 'src/core/**', 'src/shared/**'],
    rules: {
      'no-restricted-properties': [
        'error',
        {
          object: 'crypto',
          property: 'randomUUID',
          message: 'Missing on http:// pages. Use randomId from src/shared/random-id.ts.',
        },
        {
          object: 'crypto',
          property: 'subtle',
          message: 'Missing on http:// pages. Hash in the background instead.',
        },
      ],
    },
  },
  {
    files: ['src/shared/**'],
    rules: { 'no-restricted-imports': ['error', { patterns: [...NODE_IMPORTS, ADAPTER_IMPORTS] }] },
  },
  {
    files: ['src/core/**'],
    rules: {
      'no-restricted-globals': ['error', ...NODE_GLOBALS, ...CORE_IMPURE_GLOBALS],
      'no-restricted-imports': ['error', { patterns: [...NODE_IMPORTS, ...CORE_IMPURE_IMPORTS] }],
    },
  },
  // React UI.
  {
    files: ['entrypoints/{popup,options,vocabulary}/**', 'src/ui/**'],
    ...reactHooks.configs.flat['recommended-latest'],
  },
  prettier,
);
