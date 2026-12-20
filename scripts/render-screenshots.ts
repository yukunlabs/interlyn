/** Takes the README's pictures (docs/images) from the real extension. Run: pnpm screenshots */
import { resolve } from 'node:path';

import { takeScreenshots } from './take-screenshots';

await takeScreenshots({
  shots: ['inline', 'side-by-side', 'popup', 'settings'],
  path: (name) => resolve(import.meta.dirname, `../docs/images/${name}.png`),
  page: { width: 760, height: 600 },
  colorScheme: 'light',
});
