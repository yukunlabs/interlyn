/**
 * Renders the app icon to the PNG sizes Chrome uses (public/icon/<size>.png), each from its own
 * pixel-grid source in assets/brand (icon-16/32/48.svg, icon.svg for 128) so every edge is crisp.
 * 128 keeps 16 px of transparent margin around 96 px of artwork, as the Chrome Web Store asks.
 * Run: pnpm icons
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { chromium } from '@playwright/test';

const ROOT = resolve(import.meta.dirname, '..');
const load = (name: string) => readFileSync(resolve(ROOT, 'assets/brand', name), 'utf8');
const SOURCES: Record<number, string> = {
  16: load('icon-16.svg'),
  32: load('icon-32.svg'),
  48: load('icon-48.svg'),
  128: load('icon.svg'),
};

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const [key, svg] of Object.entries(SOURCES)) {
  const size = Number(key);
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<html><body style="margin:0;background:transparent">` +
      svg.replace('<svg ', `<svg width="${size}" height="${size}" style="display:block" `) +
      `</body></html>`,
  );
  await page.screenshot({
    path: resolve(ROOT, `public/icon/${size}.png`),
    omitBackground: true,
    clip: { x: 0, y: 0, width: size, height: size },
  });
  console.log(`public/icon/${size}.png`);
}
await browser.close();
