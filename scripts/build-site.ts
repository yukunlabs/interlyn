/**
 * Builds the product page into dist/site: the texts in site/, the released version's facts, and
 * pictures of the extension as it is now. Run: pnpm site
 */
import { cp, mkdir, open, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { readRelease, readShortcuts } from '../site/facts';
import { demoCss } from '../site/demo';
import { type Facts, PAGES, renderPage, SITE_SHOTS, STYLES } from '../site/page';
import { E2E_BUILD_DIR } from '../tests/e2e/extension';
import { takeScreenshots } from './take-screenshots';

const ROOT = resolve(import.meta.dirname, '..');
const OUT = resolve(ROOT, 'dist/site');
const read = (path: string) => readFile(resolve(ROOT, path), 'utf8');
const readJson = async <T>(path: string) => JSON.parse(await read(path)) as T;

/** A picture's size in CSS pixels: its PNG header, at two pixels each. */
async function sizeOf(path: string) {
  const file = await open(path);
  try {
    const { buffer } = await file.read(Buffer.alloc(24), 0, 24, 0);
    return { width: buffer.readUInt32BE(16) / 2, height: buffer.readUInt32BE(20) / 2 };
  } finally {
    await file.close();
  }
}

const imagePath = (name: string, colorScheme: string) =>
  resolve(OUT, `images/${name}-${colorScheme}.png`);

await rm(OUT, { recursive: true, force: true });
await mkdir(resolve(OUT, 'images'), { recursive: true });
await Promise.all(
  (['light', 'dark'] as const).map((colorScheme) =>
    takeScreenshots({
      shots: SITE_SHOTS,
      path: (name) => imagePath(name, colorScheme),
      page: { width: 1000, height: 560 },
      colorScheme,
    }),
  ),
);

const { version, repository } = await readJson<{ version: string; repository: { url: string } }>(
  'package.json',
);
const manifest = await readJson<{ commands: Parameters<typeof readShortcuts>[0] }>(
  resolve(E2E_BUILD_DIR, 'manifest.json'),
);
const sizes = await Promise.all(
  SITE_SHOTS.map(async (name) => [name, await sizeOf(imagePath(name, 'light'))] as const),
);
const facts: Facts = {
  repository: repository.url.replace(/^git\+|\.git$/g, ''),
  release: readRelease(await read('CHANGELOG.md'), version),
  shortcuts: readShortcuts(manifest.commands),
  shots: Object.fromEntries(sizes) as Facts['shots'],
};
for (const { lang, path } of PAGES) {
  await mkdir(resolve(OUT, path), { recursive: true });
  await writeFile(resolve(OUT, path, 'index.html'), renderPage(lang, facts));
}
for (const name of STYLES) {
  if (name === 'demo.css') await writeFile(resolve(OUT, name), demoCss());
  else await cp(resolve(ROOT, 'site', name), resolve(OUT, name));
}
await cp(resolve(ROOT, 'assets/brand/icon.svg'), resolve(OUT, 'icon.svg'));
console.log(`dist/site: Interlyn ${version}`);
