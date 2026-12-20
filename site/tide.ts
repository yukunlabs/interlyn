/** The sea behind the window, named after the article in it: "Reading the tide". */
import { each } from './html';

/** One length of the pattern; a layer holds two and drifts by one, so that it never ends. */
const PERIOD = 1200;
const STEP = 50;

interface Wave {
  /** Height, waves per period (a whole number) and shift of each swell. */
  swells: ReadonlyArray<readonly [height: number, count: number, shift: number]>;
}

const WAVES = {
  far: {
    swells: [
      [16, 1, 0.4],
      [7, 3, 1.9],
    ],
  },
  middle: {
    swells: [
      [24, 1, 2.6],
      [10, 2, 0.7],
      [4, 5, 1.1],
    ],
  },
  near: {
    swells: [
      [30, 1, 4.4],
      [12, 3, 2.2],
    ],
  },
  shore: {
    swells: [
      [22, 1, 5.2],
      [9, 2, 1.4],
    ],
  },
  front: {
    swells: [
      [26, 1, 1.2],
      [14, 2, 3.8],
      [4, 5, 0.3],
    ],
  },
} as const satisfies Record<string, Wave>;
export type WaveName = keyof typeof WAVES;

/** A smooth curve through the swells' real heights and slopes, closed below. */
function outline({ swells }: Wave): string {
  const turn = (2 * Math.PI) / PERIOD;
  const height = (x: number) =>
    swells.reduce((sum, [h, count, shift]) => sum + h * Math.sin(turn * count * x + shift), 60);
  const slope = (x: number) =>
    swells.reduce(
      (sum, [h, count, shift]) => sum + h * turn * count * Math.cos(turn * count * x + shift),
      0,
    );
  const n = (value: number) => value.toFixed(1);
  let path = `M0 ${n(height(0))}`;
  for (let x = 0; x < PERIOD * 2; x += STEP) {
    const end = x + STEP;
    path += `C${n(x + STEP / 3)} ${n(height(x) + (slope(x) * STEP) / 3)} ${n(end - STEP / 3)} ${n(height(end) - (slope(end) * STEP) / 3)} ${end} ${n(height(end))}`;
  }
  return path;
}

/** One layer of water. Its colors and movement are in the style sheets. */
export function wave(name: WaveName): string {
  const line = outline(WAVES[name]);
  const width = PERIOD * 2;
  return `<div class="wave ${name}"><svg viewBox="0 0 ${width} 1000" preserveAspectRatio="none"><path class="body" d="${line}V1000H0Z"/><path class="crest" d="${line}"/></svg></div>`;
}

/** The colors of each layer, from its crest down; used by every sea on the page. */
export const tideColors = () =>
  `<svg class="tide-colors" aria-hidden="true"><defs>${each(
    ['far', 'middle', 'near', 'front'] satisfies WaveName[],
    (name) =>
      `<linearGradient id="${name}" x1="0" y1="0" x2="0" y2="1"><stop class="${name}-top"/><stop class="deep" offset="0.2"/></linearGradient>`,
  )}</defs></svg>`;
