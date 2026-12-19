import { defineConfig } from 'wxt';
import { readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

/** This public key gives unpacked builds the same extension ID across installations. */
export const EXTENSION_PUBLIC_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA2NcfLI5Iio+Jd4J9GMieCNSc9+RDDYYrZAyek7RmuM3vDDTHmXJJq9FwFZ/noa1CDzNpnbWonONoV1yDk7HqBIF4b9M6qpYJ73qjGLIE3W8w7p5V5hJRZukbxg64JUVjqXHOs8iUD5zSWTa3i5MNatWmEyQfE1yI26phke35szVYIaEvh5rqzLthJh0pAEdjQ9rvDrqiC/8aABERmh026cl9AkSl7E8T/9rNUt9iQdMW6ZdEu5YKwpTYO5I1ohyWOVlg/XQqlkzN1YsArYwa0E4BRybXyxJtNXkdycAZxPic6v8GlfPIlWNsYCqa2vlBDwHo1d/1jdq9tcEMem5B0wIDAQAB';

const IS_E2E_BUILD = process.env.INTERLYN_E2E === '1';
const ALL_SITES = ['https://*/*', 'http://*/*'];
const E2E_HOST_PERMISSIONS = [
  'http://127.0.0.1/*',
  'http://localhost/*',
  ...(process.env.INTERLYN_E2E_HOSTS?.split(',').filter(Boolean) ?? []),
];

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  // Explicit imports only: keeps module boundaries visible to tsc / eslint / reviewers.
  imports: false,
  hooks: {
    'vite:build:extendConfig'(entries, config) {
      const names = entries
        .map((entry) => entry.name)
        .sort()
        .join('-');
      config.build ??= {};
      config.build.license = { fileName: `licenses/${names}.md` };
    },
    async 'build:publicAssets'(wxt, files) {
      const require = createRequire(import.meta.url);
      const root = dirname(require.resolve('pdfjs-dist/package.json'));
      files.push(
        { absoluteSrc: resolve(wxt.config.root, 'LICENSE'), relativeDest: 'LICENSE' },
        {
          absoluteSrc: join(dirname(require.resolve('dexie/package.json')), 'NOTICE'),
          relativeDest: 'licenses/Dexie-NOTICE',
        },
        {
          absoluteSrc: join(dirname(require.resolve('@anthropic-ai/sdk')), 'LICENSE-MIT'),
          relativeDest: 'licenses/Anthropic-SDK-LICENSE-MIT',
        },
      );
      for (const dir of ['cmaps', 'standard_fonts']) {
        for (const name of await readdir(join(root, dir))) {
          // GPL fonts, used only where a computer has neither Helvetica nor Arial nor a metric
          // equivalent. Chrome's own sans-serif font serves there.
          if (/liberation/i.test(name)) continue;
          files.push({
            absoluteSrc: join(root, dir, name),
            relativeDest: `pdf-assets/${dir}/${name}`,
          });
        }
      }
      const decoders = [
        'jbig2_nowasm_fallback.js',
        'openjpeg_nowasm_fallback.js',
        'LICENSE_JBIG2',
        'LICENSE_OPENJPEG',
        'LICENSE_PDFJS_JBIG2',
        'LICENSE_PDFJS_OPENJPEG',
      ];
      for (const name of decoders)
        files.push({
          absoluteSrc: join(root, 'wasm', name),
          relativeDest: `pdf-assets/decoders/${name}`,
        });
      files.push({ absoluteSrc: join(root, 'LICENSE'), relativeDest: 'pdf-assets/LICENSE' });
    },
  },
  outDir: 'dist',
  outDirTemplate: IS_E2E_BUILD
    ? 'interlyn-{{browser}}-mv{{manifestVersion}}-e2e'
    : 'interlyn-{{browser}}-mv{{manifestVersion}}{{modeSuffix}}',
  manifest: () => ({
    name: 'Interlyn',
    description:
      'Read web pages and text-based PDFs in two languages with inline and side-by-side translations.',
    key: EXTENSION_PUBLIC_KEY,

    permissions: ['activeTab', 'scripting', 'contextMenus', 'storage', 'alarms', 'offscreen'],

    // Site access supports selection translation and saved site rules.
    host_permissions: IS_E2E_BUILD ? [...ALL_SITES, ...E2E_HOST_PERMISSIONS] : ALL_SITES,
    // At an address that changes every session: a website cannot look whether Interlyn is there.
    web_accessible_resources: [
      { resources: ['pdf-source.html'], matches: ALL_SITES, use_dynamic_url: true },
    ],
    // Rendered from assets/brand/icon.svg by `pnpm icons`.
    icons: { 16: '/icon/16.png', 32: '/icon/32.png', 48: '/icon/48.png', 128: '/icon/128.png' },
    action: {
      default_title: 'Interlyn',
      default_icon: { 16: '/icon/16.png', 32: '/icon/32.png' },
    },
    commands: {
      'toggle-translation': {
        suggested_key: { default: 'Alt+T' },
        description: 'Toggle page translation',
      },
      'toggle-split': {
        suggested_key: { default: 'Alt+S' },
        description: 'Toggle side-by-side translation',
      },
      'toggle-learning': {
        suggested_key: { default: 'Alt+L' },
        description: 'Toggle learning mode',
      },
      // No default key (Chrome allows few and most are taken); bind one at chrome://extensions/shortcuts.
      'translate-selection': {
        description: 'Translate selection',
      },
    },
  }),
});
